/** Review-only n8n route discovery. Walk real helper calls from execute(), never
 * run source, load a module from disk or attach an inferred credential. */
import ts from 'typescript';
import { posix } from 'node:path';
import { createHash } from 'node:crypto';

const own = (o, k) => Object.hasOwn(o, k);
const fileOk = (p) =>
  typeof p === 'string' &&
  p.length <= 384 &&
  /^[\w+@.~/\-]+\.[cm]?[jt]s$/.test(p) &&
  p.split('/').every((s) => s && s !== '.' && s !== '..') &&
  !/\.d\.ts$/i.test(p);
const keyOk = (s) =>
  /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(s) &&
  !/(?:token|auth|credential|secret|password|signature|key|cookie|authorization|^constructor$|^prototype$)/i.test(
    s,
  );
const disallow = /(?:mku_|gh[pousr]_|sk-|eyJ|xoxb-|AKIA)[\w-]{10,}|[A-Fa-f0-9]{28,}|[A-Za-z0-9_-]{52}/;
const verbs = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const requestKeys = new Set(['baseUrl', 'baseURL', 'url', 'uri', 'method']);
const rootName = (n) => (ts.isIdentifier(n) ? n.text : n.kind === ts.SyntaxKind.ThisKeyword ? 'this' : null);
const literal = (n) => (n && ts.isStringLiteralLike(n) ? n.text : undefined);
const ambiguity = Symbol('ambiguous');
const limit = Symbol('bounded');
function need(ok) {
  if (!ok) throw ambiguity;
}
function unwrap(n) {
  while (
    n &&
    (ts.isParenthesizedExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isNonNullExpression(n) ||
      ts.isTypeAssertionExpression(n))
  )
    n = n.expression;
  // TypeScript emits (0, imported.fn)(...) for CommonJS named imports.
  if (
    n &&
    ts.isBinaryExpression(n) &&
    n.operatorToken.kind === ts.SyntaxKind.CommaToken &&
    ts.isNumericLiteral(n.left) &&
    n.left.text === '0'
  )
    return unwrap(n.right);
  return n;
}
const isFunction = (n) => ts.isFunctionLike(n) && !!n.body;
const scope = (n) =>
  ts.isBlock(n) ||
  ts.isSourceFile(n) ||
  isFunction(n) ||
  ts.isCatchClause(n) ||
  ts.isCaseBlock(n) ||
  ts.isIterationStatement(n, false);
function nearest(n, predicate) {
  for (let p = n.parent; p; p = p.parent) if (predicate(p)) return p;
}

function index(files) {
  const sources = new Map(),
    locals = new Map(),
    exports = new Map(),
    calls = new Map(),
    writes = new Set(),
    typed = new Map();
  let astBudget = 450000;
  function bind(owner, name, value) {
    if (!owner || !name) return;
    if (!locals.has(owner)) locals.set(owner, new Map());
    const table = locals.get(owner);
    table.set(name, table.has(name) ? null : value);
  }
  function declaration(n) {
    for (let p = n.parent; p; p = p.parent) {
      const table = locals.get(p);
      if (table?.has(n.text)) return table.get(n.text);
    }
  }
  function parse(path) {
    if (sources.has(path)) return sources.get(path);
    need(fileOk(path) && files.has(path) && !disallow.test(path));
    if (sources.size >= 100 || files.get(path).length > 3 * 1024 * 1024) throw limit;
    const sf = ts.createSourceFile(path, files.get(path).toString('utf8'), ts.ScriptTarget.Latest, true);
    need(!sf.parseDiagnostics.length);
    sources.set(path, sf);
    exports.set(sf, new Map());
    const modified = [];
    const fieldTypes = new Map();
    typed.set(sf, fieldTypes);
    // Keep only unambiguous scalar declarations from a node's own properties array.
    // Unknown, repeated or password-backed declarations are never promoted to inputs.
    function collectFields(n) {
      for (const field of n.elements) {
        if (!ts.isObjectLiteralExpression(field)) continue;
        const values = Object.create(null);
        let dynamic = false;
        for (const m of field.properties) {
          if (!ts.isPropertyAssignment(m) || !m.name.text || own(values, m.name.text)) {
            dynamic = true;
            break;
          }
          values[m.name.text] = m.initializer;
        }
        const name = literal(values.name),
          type = literal(values.type);
        if (!name || !keyOk(name)) continue;
        if (
          dynamic ||
          fieldTypes.has(name) ||
          values.typeOptions ||
          (values.required &&
            ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(values.required.kind)) ||
          !['string', 'number', 'boolean'].includes(type)
        )
          fieldTypes.set(name, null);
        else fieldTypes.set(name, { type, required: values.required?.kind === ts.SyntaxKind.TrueKeyword });
      }
    }
    function register(name, value) {
      if (!name) return;
      const table = exports.get(sf);
      table.set(name, table.has(name) ? null : value);
    }
    function visit(n) {
      if (--astBudget < 0) throw limit;
      if (
        ts.isPropertyAssignment(n) &&
        n.name.text === 'properties' &&
        ts.isArrayLiteralExpression(n.initializer)
      ) {
        const owner = n.parent.parent;
        if (
          (ts.isPropertyDeclaration(owner) && owner.name.text === 'description') ||
          (ts.isBinaryExpression(owner) &&
            ts.isPropertyAccessExpression(owner.left) &&
            owner.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
            owner.left.name.text === 'description')
        )
          collectFields(n.initializer);
      }
      if (
        ts.isVariableDeclaration(n) ||
        ts.isParameter(n) ||
        ts.isFunctionDeclaration(n) ||
        ts.isImportSpecifier(n) ||
        ts.isNamespaceImport(n)
      ) {
        const owner = ts.isParameter(n) ? n.parent : nearest(n, scope);
        const names = (b) => {
          if (ts.isIdentifier(b)) bind(owner, b.text, b === n.name ? n : null);
          else if (ts.isBindingPattern(b)) for (const item of b.elements) if (item.name) names(item.name);
        };
        if (n.name) names(n.name);
        const statement = ts.isVariableDeclaration(n) ? n.parent.parent : n;
        if (
          statement.parent === sf &&
          statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
        )
          register(n.name?.text, n);
      }
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ) {
        const left = n.left;
        if (
          ts.isPropertyAccessExpression(left) &&
          rootName(left.expression) === 'exports' &&
          n.parent.parent === sf &&
          n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          !ts.isVoidExpression(n.right) &&
          !ts.isBinaryExpression(n.right)
        )
          register(left.name.text, n.right);
        modified.push(left);
      }
      if (ts.isDeleteExpression(n)) modified.push(n.expression);
      if (ts.isCallExpression(n)) {
        const parent = nearest(n, isFunction);
        if (parent) {
          if (!calls.has(parent)) calls.set(parent, []);
          calls.get(parent).push(n);
        }
        if (
          ts.isPropertyAccessExpression(n.expression) &&
          ['assign', 'defineProperty', 'defineProperties'].includes(n.expression.name.text)
        )
          modified.push(n.arguments[0]);
      }
      ts.forEachChild(n, visit);
    }
    visit(sf);
    function changed(identifier) {
      let d = declaration(identifier);
      while (d && !writes.has(d)) {
        writes.add(d);
        const init = ts.isVariableDeclaration(d) && unwrap(d.initializer);
        d = init && ts.isIdentifier(init) ? declaration(init) : null;
      }
    }
    for (const n of modified) {
      if (!n) continue;
      if (ts.isIdentifier(n)) changed(n);
      else if (
        ts.isElementAccessExpression(n) ||
        (ts.isPropertyAccessExpression(n) && requestKeys.has(n.name.text))
      ) {
        if (ts.isIdentifier(n.expression)) changed(n.expression);
      }
    }
    return sf;
  }

  function imported(node, name, spec) {
    need(typeof spec === 'string' && /^\.\.?\//.test(spec));
    const stem = posix.join(posix.dirname(node.getSourceFile().fileName), spec);
    const paths = [
      stem,
      ...['js', 'ts', 'cjs', 'mjs'].flatMap((e) => [stem + '.' + e, stem + '/index.' + e]),
    ].filter((p) => files.has(p));
    need(paths.length === 1 && fileOk(paths[0]));
    return exports.get(parse(paths[0])).get(name);
  }
  function value(node, env, depth = 0) {
    const n = unwrap(node);
    need(n && depth < 16);
    const next = (v) => value(v, env, depth + 1);
    if (ts.isIdentifier(n)) {
      const d = declaration(n);
      need(d && !writes.has(d));
      return next(d);
    }
    if (ts.isVariableDeclaration(n)) {
      need(!writes.has(n) && n.parent.flags & ts.NodeFlags.Const);
      return next(n.initializer);
    }
    if (ts.isParameter(n)) return next(env.get(n));
    if (ts.isImportSpecifier(n))
      return next(
        imported(n, n.propertyName?.text ?? n.name.text, n.parent.parent.parent.moduleSpecifier.text),
      );
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
      const name = n.name.text,
        d = declaration(n.expression);
      if (n.expression.text === 'exports' && !d) return next(exports.get(n.getSourceFile()).get(name));
      if (d && ts.isNamespaceImport(d)) return next(imported(n, name, d.parent.parent.moduleSpecifier.text));
      if (d && ts.isVariableDeclaration(d) && !writes.has(d) && d.parent.flags & ts.NodeFlags.Const) {
        const init = d.initializer;
        if (
          init &&
          ts.isCallExpression(init) &&
          rootName(init.expression) === 'require' &&
          init.arguments.length === 1
        )
          return next(imported(n, name, literal(init.arguments[0])));
      }
    }
    return n;
  }
  function options(node, env) {
    const n = value(node, env);
    need(ts.isObjectLiteralExpression(n));
    const fields = Object.create(null);
    for (const member of n.properties) {
      if (ts.isSpreadAssignment(member)) {
        // A conditional body cannot change the URL, verb or origin.
        const conditional = unwrap(member.expression);
        need(
          ts.isConditionalExpression(conditional) &&
            [conditional.whenTrue, conditional.whenFalse].every(
              (b) =>
                ts.isObjectLiteralExpression(b) &&
                b.properties.every(
                  (m) =>
                    (ts.isPropertyAssignment(m) || ts.isShorthandPropertyAssignment(m)) &&
                    ['body', 'qs', 'headers'].includes(m.name.text),
                ),
            ),
        );
        fields.unmodeled = true;
        continue;
      }
      need(ts.isPropertyAssignment(member) || ts.isShorthandPropertyAssignment(member));
      const key = member.name.text;
      need(key && !own(fields, key));
      fields[key] = member.initializer ?? member.name;
    }
    return fields;
  }
  function extraFields(node, env, path) {
    const definition = value(node, env);
    need(ts.isObjectLiteralExpression(definition));
    const included = [];
    for (const entry of definition.properties) {
      need(
        (ts.isPropertyAssignment(entry) || ts.isShorthandPropertyAssignment(entry)) &&
          entry.name.text &&
          keyOk(entry.name.text) &&
          !disallow.test(entry.name.text),
      );
      const key = entry.name.text;
      const ref = value(entry.initializer ?? entry.name, env);
      const name = parameter(ref);
      const spec = name && typed.get(ref.getSourceFile())?.get(name);
      need(spec && !path.includes('{' + key + '}') && !included.some((p) => p.name === key));
      included.push({ name: key, required: spec.required, schema: { type: spec.type } });
    }
    return included;
  }
  return { parse, calls, options, value, extraFields };
}

function parameter(n) {
  if (
    !ts.isCallExpression(n) ||
    !ts.isPropertyAccessExpression(n.expression) ||
    n.expression.name.text !== 'getNodeParameter' ||
    !['this', 'ctx', 'context', 'executeFunctions', 'executionContext'].includes(
      rootName(n.expression.expression),
    )
  )
    return;
  const name = literal(n.arguments[0]);
  need(name && keyOk(name) && !disallow.test(name));
  return name;
}
function urlText(node, env, value, depth = 0) {
  need(depth < 12);
  const n = value(node, env);
  const join = (x) => urlText(x, env, value, depth + 1);
  function clean(s) {
    need(s.length <= 1024 && !/[{}\s%?#\\]/.test(s));
    return s;
  }
  if (ts.isStringLiteralLike(n)) return clean(n.text);
  if (ts.isTemplateExpression(n)) {
    let result = clean(n.head.text);
    for (const part of n.templateSpans) {
      result += join(part.expression) + clean(part.literal.text);
      need(result.length <= 1024);
    }
    return result;
  }
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const s = join(n.left) + join(n.right);
    need(s.length <= 1024);
    return s;
  }
  if (
    ts.isCallExpression(n) &&
    ['encodeURIComponent', 'String'].includes(rootName(n.expression)) &&
    n.arguments.length === 1
  )
    return join(n.arguments[0]);
  const name = parameter(n);
  need(
    name &&
      !/^(?:operation|method|path|host|url|uri|endpoint|resource|route|region|environment|baseurl|server)$/i.test(
        name,
      ),
  );
  return '{' + name + '}';
}

function split(raw) {
  const found = /^(https:\/\/[a-zA-Z0-9.-]+)(\/.*)$/.exec(raw);
  need(found && raw.length <= 1024 && !disallow.test(raw) && URL.canParse(raw));
  const url = new URL(raw);
  need(
    found[1] === url.origin &&
      url.hostname.includes('.') &&
      url.hostname.split('.').every((p) => /^[a-z0-9][a-z0-9-]*$/.test(p) && !p.endsWith('-')) &&
      !/(?:^|\.)localhost\.|\.(?:[0-9]+|local|localhost|internal|localdomain|corp|lan|home|onion|arpa)$/.test(
        url.hostname,
      ),
  );
  const path = found[2];
  need(
    !/\/(?:oauth[12]?|tokens?|credentials?|login|logout|secrets?|passwords?|api[-_]?keys?)(?:\/|$)/i.test(
      path,
    ),
  );
  need(
    !path.includes('..') &&
      !path.includes('//') &&
      path
        .split('/')
        .every((part) => part !== '.' && /^(?:[A-Za-z0-9_~-][A-Za-z0-9_~.-]*|\{[a-zA-Z]\w*\})?$/.test(part)),
  );
  return { base: url.origin, path };
}
function operationId(method, path) {
  const id =
    method.toLowerCase() +
    path
      .split('/')
      .filter(Boolean)
      .map((s) =>
        s.startsWith('{')
          ? 'By' + s.slice(1, -1)
          : s[0].toUpperCase() + s.slice(1).replace(/[^a-zA-Z0-9]/g, '_'),
      )
      .join('');
  return (
    id.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 49) +
    '_' +
    createHash('sha256')
      .update(method + ' ' + path)
      .digest('hex')
      .slice(0, 10)
  );
}
function helper(n) {
  if (
    !ts.isPropertyAccessExpression(n) ||
    !['httpRequest', 'request', 'httpRequestWithAuthentication', 'requestWithAuthentication'].includes(
      n.name.text,
    )
  )
    return false;
  const object = n.expression;
  return (
    rootName(object) === 'helpers' ||
    (ts.isPropertyAccessExpression(object) &&
      object.name.text === 'helpers' &&
      ['this', 'context', 'ctx', 'executeFunctions', 'executionContext'].includes(
        rootName(object.expression),
      ))
  );
}

export function inferRequests(files, pkg) {
  const issues = [],
    routes = new Map(),
    bases = new Set(),
    rejected = new Set();
  const issue = (code, location, message) => {
    if (issues.length < 100) issues.push({ code, location, message });
    else if (issues.length === 100)
      issues.push({
        code: 'IMPERATIVE_LIMIT',
        location: 'package.json',
        message: 'Additional diagnostics truncated.',
      });
  };
  const source = (node) =>
    node.getSourceFile().fileName +
    ':' +
    (node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1);
  issue(
    'IMPERATIVE_REVIEW',
    'package.json',
    'Static imperative route candidates only. Confirm reachability, effects, full inputs, transformation, paging and error handling independently.',
  );
  const { parse, calls, options, value, extraFields } = index(files);
  let work = 0;
  function render(call, args, target, env, site) {
    need(args.length === (target.name.text.endsWith('WithAuthentication') ? 2 : 1));
    const fields = options(args.at(-1), env);
    const method = literal(value(fields.method, env))?.toUpperCase();
    need(verbs.has(method) && !!fields.url !== !!fields.uri && !(fields.baseURL && fields.baseUrl));
    const endpoint = urlText(fields.url ?? fields.uri, env, value);
    const base = fields.baseURL ?? fields.baseUrl;
    let raw = endpoint;
    if (base) {
      const text = urlText(base, env, value);
      need(endpoint.startsWith('/') && !/[{}]/.test(text));
      raw = text.replace(/\/$/, '') + endpoint;
    }
    const { base: server, path } = split(raw);
    bases.add(server);
    const key = method + ' ' + path.replace(/\{\w+\}/g, '{}');
    if (rejected.has(key)) return;
    if (routes.has(key)) {
      if (routes.get(key).path !== path) {
        routes.delete(key);
        rejected.add(key);
        issue('IMPERATIVE_CONFLICT', source(site), 'Equivalent routes use inconsistent path parameters.');
      } else {
        const previous = routes.get(key).operation;
        previous.parameters = previous.parameters.filter((f) => f.in === 'path');
        delete previous.requestBody;
        issue(
          'IMPERATIVE_DUPLICATE',
          source(site),
          'Multiple branches call this route. Review each payload separately.',
        );
      }
      return;
    }
    const parameters = [...new Set(Array.from(path.matchAll(/\{(\w+)\}/g), (m) => m[1]))].map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string' },
    }));
    const operation = {
      operationId: operationId(method, path),
      parameters,
      responses: {
        200: { description: 'Unverified provider response', content: { 'application/json': { schema: {} } } },
      },
      'x-request-source': source(call),
      'x-caller-source': source(site),
    };
    // Static inline field bindings only. A custom transformation, extra option or a
    // mutable collection stays a manual review even if the verb and URL are known.
    for (const kind of ['qs', 'body']) {
      if (!fields[kind] || (kind === 'body' && method === 'GET')) continue;
      try {
        const known = extraFields(fields[kind], env, path);
        if (kind === 'qs') parameters.push(...known.map((p) => ({ ...p, in: 'query' })));
        else if (known.length && !known.some((f) => parameters.some((p) => p.name === f.name))) {
          const required = known.filter((p) => p.required).map((p) => p.name);
          const properties = Object.fromEntries(known.map((p) => [p.name, p.schema]));
          operation.requestBody = {
            required: required.length > 0,
            content: { 'application/json': { schema: { type: 'object', properties, required } } },
          };
        }
      } catch (e) {
        if (e !== ambiguity) throw e;
      }
    }
    if (Object.keys(fields).some((k) => !requestKeys.has(k) && k !== 'json'))
      issue(
        'IMPERATIVE_PAYLOAD_REVIEW',
        source(site),
        'Inspect omitted options and confirm any provisional scalar bindings against the node.',
      );
    routes.set(key, { path, method: method.toLowerCase(), operation });
  }
  function trace(fn, env, chain, caller) {
    if (chain.length > 4 || chain.includes(fn)) {
      issue(
        'IMPERATIVE_DYNAMIC',
        source(caller ?? fn),
        'Helper recursion or call depth requires manual review.',
      );
      return;
    }
    for (const call of calls.get(fn) ?? []) {
      if (++work > 50000 || routes.size >= 500) throw limit;
      let target = unwrap(call.expression),
        args = [...call.arguments];
      const bound = ts.isPropertyAccessExpression(target) && target.name.text === 'call';
      if (bound) {
        target = unwrap(target.expression);
        args.shift();
      }
      const direct = helper(target);
      const name = ts.isPropertyAccessExpression(target) ? target.name.text : rootName(target);
      const noteworthy =
        bound || /request|apiCall|apiFetch|fetchList|fetchPage|getMany|loadPage/i.test(name ?? '');
      if (!direct && !noteworthy && !ts.isIdentifier(target)) continue;
      try {
        if (direct) render(call, args, target, env, caller ?? call);
        else {
          const wrapper = value(target, env);
          need(isFunction(wrapper));
          const next = new Map(env);
          let i = 0;
          for (const p of wrapper.parameters) {
            if (p.name.text === 'this') continue;
            need(!p.dotDotDotToken && ts.isIdentifier(p.name));
            next.set(p, args[i++]);
          }
          trace(wrapper, next, [...chain, fn], caller ?? call);
        }
      } catch (e) {
        if (e !== ambiguity) throw e;
        if (direct || noteworthy)
          issue(
            'IMPERATIVE_DYNAMIC',
            source(caller ?? call),
            'Unresolved method, URL, helper binding or request options. Inspect the source call.',
          );
      }
    }
  }
  try {
    need(Array.isArray(pkg?.n8n?.nodes) && pkg.n8n.nodes.length > 0 && pkg.n8n.nodes.length <= 100);
    for (const raw of pkg.n8n.nodes) {
      const entry = typeof raw === 'string' ? raw.replace(/^\.\//, '') : null;
      if (!fileOk(entry) || disallow.test(entry) || /trigger\.node\./i.test(entry)) {
        issue('IMPERATIVE_ENTRY', 'package.json', 'Skipped unsupported node or trigger entry.');
        continue;
      }
      try {
        const sf = parse(entry);
        let count = 0;
        for (const fn of calls.keys()) {
          if (fn.getSourceFile() !== sf || fn.name?.text !== 'execute') continue;
          count++;
          trace(fn, new Map(), []);
        }
        if (!count) issue('IMPERATIVE_ENTRY', entry, 'No statically visible execute method.');
      } catch (e) {
        if (e !== ambiguity) throw e;
        issue('IMPERATIVE_ENTRY', entry, 'Could not parse the declared node.');
      }
    }
  } catch (e) {
    issue('IMPERATIVE_LIMIT', 'package.json', 'Unsupported source or analysis budget exceeded.');
    return { document: null, issues };
  }
  if (!routes.size || bases.size !== 1) {
    if (bases.size > 1)
      issue('IMPERATIVE_CONFLICT', 'package.json', 'Separate the distinct provider origins before drafting.');
    return { document: null, issues };
  }
  issues.unshift(
    {
      code: 'NPM_AUTH_UNKNOWN',
      location: 'package.json',
      message: 'An imperative helper call does not prove a reusable authentication contract.',
    },
    {
      code: 'NPM_RESPONSE_UNKNOWN',
      location: 'package.json',
      message: 'The response status and schema are placeholders pending provider review.',
    },
  );
  const document = {
    openapi: '3.0.3',
    info: { title: pkg.name, version: pkg.version },
    servers: [{ url: [...bases][0] }],
    paths: {},
  };
  for (const { path, method, operation } of routes.values())
    (document.paths[path] ??= {})[method] = operation;
  return { document, issues };
}
