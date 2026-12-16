/** Read local npm releases as data. Package code, require(), imports and lifecycle scripts never run. */
import ts from 'typescript';
import { inferRequests } from './imperative.mjs';
import { collectEvidence } from './inventory.mjs';
import { parseDocument } from 'yaml';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const js = /\.[cm]?[jt]sx?$/i;
const dynamic = Symbol('expression');
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const reserved = new Set(['__proto__', 'prototype', 'constructor']);
const secret =
  /^(?:(?:x[_-]?)?api[_-]?key|password|credential|authorization|access[_-]?token|secret|token|key|cookie|connectionId|client[_-]?secret|auth[_-]?token|private[_-]?key)$/i;
const identifier = (s) => typeof s === 'string' && /^[a-zA-Z_][\w-]{0,62}$/.test(s) && !reserved.has(s);
const own = (o, k) => Object.hasOwn(o, k);
const only = (o, keys) => plain(o) && Object.keys(o).every((k) => keys.includes(k));
const validPath = (p) =>
  typeof p === 'string' &&
  p.length <= 384 &&
  p.split('/').every((s) => s !== '.' && s !== '..' && /^[\w@.+~-]+$/.test(s)) &&
  !p.includes('\\');
const privateValue =
  /(?:\b(?:Bearer|Basic)\s+[\w+/=_-]{8,}|\b(?:mku_|gh[pousr]_|sk-[A-Za-z]|xoxb-|AKIA|eyJ)[\w.-]{10,}|-----BEGIN [^\n]*PRIVATE KEY|\b[\w.+-]{1,128}@[a-z\d.-]{1,253}\.[a-z]{2,}\b)/i;
const cleanName = (name) => typeof name === 'string' && !privateValue.test(name) && !reserved.has(name);
const pinnedName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const pinnedVersion =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/;
const codeName = (text) =>
  typeof text === 'string' && identifier(text) && !secret.test(text) && cleanName(text);
const max = { file: 8 * 1024 * 1024, total: 64 * 1024 * 1024, count: 4096, depth: 24 };
class Gap extends Error {}
function need(v, msg = 'Dynamic request shape needs review.') {
  if (!v) throw new Gap(msg);
}
function error(issues, code, location, message) {
  if (issues.length < 499) issues.push({ code, location, message });
  else if (issues.length === 499)
    issues.push({
      code: 'NPM_ISSUE_LIMIT',
      location: 'package.json',
      message: 'Additional diagnostics truncated.',
    });
}

// The digest is bound to the exact paths and bytes that were read, including the manifest.
async function tree(root) {
  const files = new Map();
  let bytes = 0,
    entries = 0;
  async function visit(relative, depth) {
    const path = relative ? join(root, relative) : root;
    const stat = await lstat(path);
    need(!stat.isSymbolicLink() && depth <= max.depth);
    if (stat.isDirectory()) {
      for await (const item of await opendir(path)) {
        need(++entries <= max.count * 2 && item.name.length <= 255);
        need(!item.isSymbolicLink());
        if (['.git', 'node_modules'].includes(item.name)) continue;
        const key = relative ? relative + '/' + item.name : item.name;
        if (item.isDirectory()) await visit(key, depth + 1);
        else {
          need(item.isFile());
          if (
            js.test(key) ||
            /\.(?:json|ya?ml)$/i.test(key) ||
            /^(readme|licen[cs]e)(\.(md|txt))?$/i.test(item.name)
          )
            await visit(key, depth + 1);
        }
      }
      return;
    }
    need(
      stat.isFile() &&
        stat.nlink === 1 &&
        stat.size <= max.file &&
        bytes + stat.size <= max.total &&
        files.size < max.count,
    );
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const current = await handle.stat();
      need(
        current.isFile() &&
          current.ino === stat.ino &&
          current.dev === stat.dev &&
          current.size === stat.size,
      );
      const data = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
        need(bytesRead > 0);
        offset += bytesRead;
      }
      need((await handle.stat()).size === stat.size);
      files.set(relative, data);
      bytes += data.length;
    } finally {
      await handle.close();
    }
  }
  await visit('', 0);
  const h = createHash('sha256');
  for (const name of [...files.keys()].sort()) {
    const data = files.get(name);
    h.update(JSON.stringify([name, data.length])).update(data);
  }
  return { files, digest: h.digest('hex') };
}

function parseFile(filename, files) {
  need(validPath(filename) && js.test(filename) && files.has(filename));
  const sf = ts.createSourceFile(
    filename,
    files.get(filename).toString('utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  need(sf.parseDiagnostics.length === 0, 'Unsupported syntax in the package entry.');
  return sf;
}

function unwrap(e) {
  while (
    e &&
    (ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isSatisfiesExpression(e) ||
      ts.isTypeAssertionExpression(e))
  )
    e = e.expression;
  return e;
}

function properties(node) {
  node = unwrap(node);
  need(node && ts.isObjectLiteralExpression(node));
  const out = Object.create(null);
  for (const p of node.properties) {
    need(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p));
    const key = p.name.text;
    need(typeof key === 'string' && !own(out, key) && !reserved.has(key));
    out[key] = p.initializer || p.name;
  }
  return out;
}

// Partially decode only literal syntax. An unresolved sibling such as n8n's
// NodeConnectionTypes.Main must not conceal a statically visible HTTP request.
function declaration(sf) {
  const literals = new Map(),
    declarations = [];
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const)
      for (const d of stmt.declarationList.declarations)
        if (ts.isIdentifier(d.name)) literals.set(d.name.text, d.initializer);
  }
  let remaining = 60000;
  function value(node, depth = 0) {
    need(--remaining > 0 && depth < 48, 'Static declaration is cyclic or too large.');
    node = unwrap(node);
    if (!node) return dynamic;
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isIdentifier(node) && literals.has(node.text)) return value(literals.get(node.text), depth + 1);
    if (ts.isArrayLiteralExpression(node)) {
      const out = [];
      for (const child of node.elements) {
        if (ts.isSpreadElement(child)) {
          const values = value(child.expression, depth + 1);
          if (!Array.isArray(values)) return dynamic;
          out.push(...values);
        } else out.push(value(child, depth + 1));
      }
      return out;
    }
    if (ts.isObjectLiteralExpression(node)) {
      let fields;
      try {
        fields = properties(node);
      } catch {
        return dynamic;
      }
      return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, value(v, depth + 1)]));
    }
    return dynamic;
  }
  for (const stmt of sf.statements) {
    if (!ts.isClassDeclaration(stmt)) continue;
    const out = Object.create(null);
    const set = (name, expr) => {
      if (['description', 'name', 'properties', 'authenticate', 'test'].includes(name)) {
        need(!own(out, name), 'Multiple initializers for a package declaration.');
        out[name] = value(expr);
      }
    };
    for (const member of stmt.members) {
      if (ts.isPropertyDeclaration(member) && member.initializer) set(member.name.text, member.initializer);
      if (
        ts.isMethodDeclaration(member) &&
        ['execute', 'poll', 'webhook', 'trigger'].includes(member.name?.text)
      )
        out[member.name.text] = true;
      if (ts.isConstructorDeclaration(member))
        for (const statement of member.body?.statements ?? []) {
          const expr = statement.expression;
          if (
            expr &&
            ts.isBinaryExpression(expr) &&
            expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isPropertyAccessExpression(expr.left) &&
            expr.left.expression.kind === ts.SyntaxKind.ThisKeyword
          )
            set(expr.left.name.text, expr.right);
        }
    }
    if (own(out, 'description') || own(out, 'authenticate') || own(out, 'properties')) declarations.push(out);
  }
  need(declarations.length === 1, 'Expected a single static n8n class declaration.');
  return declarations[0];
}

function safeBase(value) {
  need(
    typeof value === 'string' &&
      /^https:\/\/[a-zA-Z0-9.-]+(?:\/[a-zA-Z0-9._~-]+)*\/?$/.test(value) &&
      !/(?:^|\/)\.{1,2}(?:\/|$)/.test(value) &&
      !privateValue.test(value),
    'Expected one literal HTTPS API base.',
  );
  const url = new URL(value);
  need(url.hostname === value.split('/')[2].toLowerCase() && url.hostname.includes('.'));
  return value.replace(/\/$/, '');
}
function security(type, name) {
  need(['header', 'query'].includes(type) && identifier(name));
  return { type: 'apiKey', in: type, name };
}
const bearer = { type: 'http', scheme: 'bearer' };
function credential(d, files) {
  if (Array.isArray(d.credentials) && !d.credentials.length) return { scheme: null };
  need(Array.isArray(d.credentials) && d.credentials.length === 1 && d.credentials[0]?.required === true);
  const c = files.get(d.credentials[0].name);
  need(c && c.authenticate?.type === 'generic');
  const spec = c.authenticate.properties;
  need(only(spec, ['headers', 'qs']) && Object.keys(spec).length === 1);
  const entries = Object.entries(spec.headers ?? spec.qs);
  need(entries.length === 1);
  const [name, template] = entries[0];
  need(typeof template === 'string');
  const val = template.replace(/\s+/g, '').replace(/\[['"](\w+)['"]\]/g, '.$1');
  const key = val.match(/\$credentials\.(\w+)/)?.[1];
  need(
    key && Array.isArray(c.properties) && c.properties.filter((p) => p?.name === key).length === 1,
    'Authentication references an undeclared credential parameter.',
  );
  const m = val.match(/^=?\{\{\$credentials\.(\w+)\}\}$/);
  if (m) return { scheme: security(spec.headers ? 'header' : 'query', name), c };
  need(
    spec.headers &&
      /^authorization$/i.test(name) &&
      /Bearer\s+/i.test(template) &&
      (/^=?Bearer\{\{\$credentials\.\w+\}\}$/.test(val) ||
        /^=?\{\{['"]Bearer['"]\+\$credentials\.\w+\}\}$/.test(val)),
  );
  return { scheme: bearer, c };
}

function paramRef(s) {
  need(typeof s === 'string');
  const expr = s
    .trim()
    .replace(/^=?\{\{(.*)\}\}$/, '$1')
    .trim();
  const raw = expr.replace(/^encodeURIComponent\(([^()]*)\)$/, '$1').trim();
  const matched = raw.match(/^\$parameter(?:\.(\w+)|\[['"](\w+)['"]\])$/);
  need(
    matched && codeName(matched[1] ?? matched[2]),
    'Parameter expression is dynamic or credential-bearing.',
  );
  return matched[1] ?? matched[2];
}
function n8nUrl(url) {
  need(typeof url === 'string');
  const raw = url.replace(/^=/, '');
  need(
    !/[{}]/.test(raw.replace(/\{\{[^{}]*\}\}/g, '')),
    'Ambiguous path placeholder. Use a static n8n parameter reference.',
  );
  if (raw.startsWith('{{') && raw.endsWith('}}')) {
    const parts = raw
      .slice(2, -2)
      .split('+')
      .map((p) => p.trim());
    return parts
      .map((part) =>
        /^(['"])[a-zA-Z0-9_~./-]+\1$/.test(part) ? part.slice(1, -1) : '{' + paramRef(part) + '}',
      )
      .join('');
  }
  return raw.replace(/\{\{([^{}]*)\}\}/g, (_, expr) => '{' + paramRef(expr) + '}');
}
function wireSchema(p) {
  const basic = {
    string: 'string',
    boolean: 'boolean',
    number: p.typeOptions?.numberPrecision === 0 ? 'integer' : 'number',
    dateTime: 'string',
  };
  need(
    p.required === undefined || typeof p.required === 'boolean',
    'Dynamic field requirements need review.',
  );
  if (own(basic, p.type)) return { type: basic[p.type] };
  if (
    p.type === 'options' &&
    Array.isArray(p.options) &&
    p.options.length &&
    p.options.every((o) => codeName(o.value))
  )
    return { type: 'string', enum: p.options.map((o) => o.value) };
  throw new Gap('An input type needs a reviewed schema.');
}
function route({ id, method, path, fields, bindings }) {
  need(codeName(id) && typeof method === 'string' && /^(GET|POST|PUT|PATCH|DELETE)$/i.test(method));
  need(
    typeof path === 'string' &&
      /^\/(?:[A-Za-z0-9._~-]+|\{\w+\})(?:\/(?:[A-Za-z0-9._~-]+|\{\w+\}))*\/?$/.test(path) &&
      !/(?:^|\/)\.{1,2}(?:\/|$)/.test(path) &&
      !privateValue.test(path) &&
      path.length <= 512,
    'Unsafe or computed operation path.',
  );
  const parameters = [],
    body = Object.create(null),
    required = [],
    used = new Set();
  for (const [, key] of path.matchAll(/\{(\w+)\}/g)) bindings.push(['path', key, key]);
  for (const [where, key, ref] of bindings) {
    need(
      codeName(key) && codeName(ref) && fields.has(ref) && !used.has(key),
      'Missing, sensitive, or conflicting wire parameter.',
    );
    used.add(key);
    const field = fields.get(ref);
    const schema = wireSchema(field);
    if (where === 'body') {
      need(!/^(get|delete)$/i.test(method));
      body[key] = schema;
      if (field.required === true) required.push(key);
    } else {
      need(where === 'query' || where === 'path');
      parameters.push({
        name: key,
        in: where,
        required: where === 'path' || field.required === true,
        schema,
      });
    }
  }
  const op = {
    operationId: id,
    parameters,
    responses: {
      200: {
        description: 'Response shape requires independent verification.',
        content: { 'application/json': { schema: {} } },
      },
    },
  };
  if (Object.keys(body).length)
    op.requestBody = {
      required: required.length > 0,
      content: { 'application/json': { schema: { type: 'object', properties: { ...body }, required } } },
    };
  return { method: method.toLowerCase(), path, op };
}
function n8nRoute(d, option, resource) {
  const r = option.routing;
  need(only(r, ['request', 'output']), 'Custom response, pagination or send behavior needs review.');
  let root;
  if (r.output !== undefined) {
    const list = r.output?.postReceive;
    need(
      only(r.output, ['postReceive']) &&
        Array.isArray(list) &&
        list.length === 1 &&
        only(list[0], ['type', 'properties']) &&
        list[0].type === 'rootProperty' &&
        only(list[0].properties, ['property']),
      'Custom response processing needs review.',
    );
    root = list[0].properties.property;
    need(codeName(root) && /^[a-zA-Z]\w*$/.test(root), 'Only a safe literal list field can be projected.');
  }
  const request = r.request;
  need(only(request, ['method', 'url', 'qs', 'body']), 'Custom request options need review.');
  const path = n8nUrl(request.url);
  const fields = new Map(),
    bindings = [];
  for (const p of d.properties) {
    need(plain(p));
    if (['operation', 'resource'].includes(p.name) || p.type === 'notice') {
      need(p.routing === undefined, 'Selector-level routing needs review.');
      continue;
    }
    const visible = p.displayOptions;
    if (visible !== undefined) {
      need(only(visible, ['show']) && only(visible.show, ['operation', 'resource']));
      if (
        Object.entries(visible.show).some(([k, v]) => {
          need(Array.isArray(v));
          return !v.includes(k === 'operation' ? option.value : resource);
        })
      )
        continue;
    }
    need(
      codeName(p.name) && !fields.has(p.name) && !p.typeOptions?.password,
      'Unsupported or sensitive input field.',
    );
    need(
      p.typeOptions === undefined || only(p.typeOptions, ['numberPrecision']),
      'Runtime field options need review.',
    );
    fields.set(p.name, p);
    if (p.routing !== undefined) {
      need(only(p.routing, ['send']) && only(p.routing.send, ['type', 'property', 'value']));
      const send = p.routing.send;
      need(
        send.value === undefined || /^=?\{\{\s*\$value\s*\}\}$/.test(send.value),
        'A send transformation needs review.',
      );
      bindings.push([send.type, send.property ?? p.name, p.name]);
    }
  }
  for (const [k, dest] of [
    ['qs', 'query'],
    ['body', 'body'],
  ]) {
    if (request[k] === undefined) continue;
    need(plain(request[k]));
    for (const [wire, value] of Object.entries(request[k])) bindings.push([dest, wire, paramRef(value)]);
  }
  const id =
    resource && !option.value.startsWith(resource)
      ? resource + option.value[0].toUpperCase() + option.value.slice(1)
      : option.value;
  const current = route({ id, method: request.method, path, fields, bindings });
  if (root) current.op['x-n8n-list-field'] = root;
  return current;
}

function ref(expr) {
  expr = unwrap(expr);
  need(expr && ts.isIdentifier(expr) && identifier(expr.text));
  return expr.text;
}

function sdkUrl(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  need(ts.isTemplateExpression(node));
  let out = node.head.text;
  for (const span of node.templateSpans) {
    const e = span.expression;
    const id =
      ts.isCallExpression(e) &&
      ts.isIdentifier(e.expression) &&
      e.expression.text === 'encodeURIComponent' &&
      e.arguments.length === 1
        ? ref(e.arguments[0])
        : ref(e);
    out += '{' + id + '}' + span.literal.text;
  }
  return out;
}

function sdkFunction(name, fn) {
  const shape = fn.body;
  let call = shape;
  if (shape && ts.isBlock(shape)) {
    need(
      shape.statements.length === 1 && ts.isReturnStatement(shape.statements[0]),
      'Only direct single-request exports are supported.',
    );
    call = shape.statements[0].expression;
  }
  call = unwrap(call);
  if (call && ts.isAwaitExpression(call)) call = unwrap(call.expression);
  need(
    call &&
      ts.isCallExpression(call) &&
      ts.isIdentifier(call.expression) &&
      call.expression.text === 'fetch' &&
      [1, 2].includes(call.arguments.length),
    'Expected one direct fetch call.',
  );
  const fields = new Map();
  for (const p of fn.parameters) {
    const key = ref(p.name);
    need(
      !p.dotDotDotToken &&
        !p.initializer &&
        !fields.has(key) &&
        !['fetch', 'encodeURIComponent', 'JSON'].includes(key),
    );
    const type = p.type ?? ts.getJSDocType(p);
    fields.set(key, {
      name: key,
      type: type?.getText() ?? 'string',
      required: !p.questionToken,
      unknown: !type,
    });
  }
  const opts = call.arguments[1] ? properties(call.arguments[1]) : {};
  need(only(opts, ['headers', 'method', 'body']));
  const method = opts.method ? ts.isStringLiteralLike(opts.method) && opts.method.text : 'GET';
  const url = sdkUrl(call.arguments[0]);
  const m = url.match(/^(https:\/\/[a-zA-Z0-9.-]+)(\/[^?#]*)(?:\?([^#]*))?$/);
  need(m, 'A literal host and statically named path variables are required.');
  const base = safeBase(m[1]),
    path = m[2];
  const bindings = [];
  if (m[3])
    for (const entry of m[3].split('&')) {
      const parts = entry.match(/^([\w-]+)=\{(\w+)\}$/);
      need(parts, 'Only direct query arguments can be inferred.');
      bindings.push(['query', parts[1], parts[2]]);
    }
  let scheme,
    hasJson = false,
    authField;
  for (const [key, expr] of Object.entries(opts.headers ? properties(opts.headers) : {})) {
    if (/^content-type$/i.test(key) && ts.isStringLiteralLike(expr) && expr.text === 'application/json') {
      hasJson = true;
      continue;
    }
    if (/^accept$/i.test(key) && ts.isStringLiteralLike(expr) && expr.text === 'application/json') continue;
    need(!scheme);
    if (
      /^authorization$/i.test(key) &&
      ts.isTemplateExpression(expr) &&
      expr.head.text === 'Bearer ' &&
      expr.templateSpans.length === 1 &&
      expr.templateSpans[0].literal.text === '' &&
      fields.has(ref(expr.templateSpans[0].expression))
    ) {
      scheme = bearer;
      authField = ref(expr.templateSpans[0].expression);
    } else if (/^(x[-_])?api[-_]key$/i.test(key) && fields.has(ref(expr))) {
      scheme = security('header', key);
      authField = ref(expr);
    } else throw new Gap('Custom header or credential expression needs review.');
  }
  if (opts.body) {
    const body = opts.body;
    need(
      hasJson &&
        ts.isCallExpression(body) &&
        body.expression.getText() === 'JSON.stringify' &&
        body.arguments.length === 1,
    );
    for (const [wire, arg] of Object.entries(properties(body.arguments[0])))
      bindings.push(['body', wire, ref(arg)]);
  }
  if (authField) fields.delete(authField);
  const result = route({ id: name, method, path, fields, bindings });
  need(
    [...fields.keys()].every((k) => bindings.some(([, , field]) => field === k)),
    'One or more SDK arguments have no simple wire mapping.',
  );
  return { base, scheme, ...result, unknownType: bindings.some(([, , key]) => fields.get(key)?.unknown) };
}

function sdkFunctions(sf) {
  const result = [];
  const add = (name, fn) => {
    if (fn && ts.isFunctionLike(fn)) result.push([name, fn]);
  };
  for (const stmt of sf.statements) {
    if (stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.isFunctionDeclaration(stmt)) add(stmt.name?.text, stmt);
      if (ts.isVariableStatement(stmt))
        for (const d of stmt.declarationList.declarations) add(d.name.text, d.initializer);
    }
    if (ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression)) {
      const expression = stmt.expression;
      if (expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
      if (
        ts.isPropertyAccessExpression(expression.left) &&
        ['module.exports', 'exports'].includes(expression.left.expression.getText())
      )
        add(expression.left.name.text, expression.right);
    }
  }
  return result;
}

function sourcePath(path) {
  need(typeof path === 'string');
  const p = path.replace(/^\.\//, '');
  need(validPath(p) && cleanName(p));
  return p;
}
function sdkEntry(manifest, files) {
  const exported = manifest.exports?.['.'] ?? manifest.exports;
  const main =
    manifest.module ??
    manifest.main ??
    (typeof exported === 'string' ? exported : (exported?.import ?? exported?.default ?? exported?.require));
  if (main !== undefined) {
    const file = sourcePath(main);
    return [file, file + '.js', file + '/index.js'].find((f) => files.has(f));
  }
  return ['index.mjs', 'index.js', 'index.cjs', 'index.ts', 'src/index.ts'].find((f) => files.has(f));
}
function inspectSdk(pkg, files, store) {
  const filename = sdkEntry(pkg, files);
  need(filename, 'No supported SDK entry point or bundled OpenAPI document found.');
  const sf = parseFile(filename, files);
  // A local transport replacement can change the origin, headers or response.
  for (const s of sf.statements) {
    const names = [];
    if (ts.isFunctionDeclaration(s)) names.push(s.name?.text);
    if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) names.push(d.name.text);
    if (ts.isImportDeclaration(s)) {
      names.push(s.importClause?.name?.text);
      const imports = s.importClause?.namedBindings;
      if (imports && ts.isNamedImports(imports))
        for (const item of imports.elements) names.push(item.name.text);
      else if (imports) names.push(imports.name?.text);
    }
    need(
      !names.some((n) => ['fetch', 'JSON', 'encodeURIComponent'].includes(n)),
      'Review the custom transport or encoder first.',
    );
  }
  const functions = sdkFunctions(sf);
  need(functions.length, 'No directly exported request functions found.');
  store.inventory.exports = functions.length;
  for (const [name, fn] of functions) {
    const loc = filename + '#' + (codeName(name) ? name : 'export');
    try {
      const candidate = sdkFunction(name, fn);
      store.insert(loc, candidate);
      if (candidate.unknownType)
        store.issue('NPM_INPUT_UNKNOWN', loc, 'Untyped function parameters use provisional strings.');
    } catch (e) {
      store.issue('NPM_SDK_DYNAMIC', loc, reason(e));
    }
  }
}
function inspectN8n(pkg, files, store) {
  const creds = new Map();
  const declared = pkg.n8n.credentials ?? [];
  need(Array.isArray(declared) && declared.length <= 128);
  for (const path of declared) {
    const file = sourcePath(path);
    try {
      const c = declaration(parseFile(file, files));
      need(identifier(c.name));
      if (creds.has(c.name)) {
        creds.set(c.name, null);
        throw new Gap('Ambiguous credential identity.');
      }
      creds.set(c.name, c);
    } catch (e) {
      store.issue('NPM_CREDENTIAL_DYNAMIC', file, reason(e));
    }
  }
  const nodes = pkg.n8n.nodes;
  need(
    Array.isArray(nodes) && nodes.length && nodes.length <= 128,
    'Expected n8n.nodes with a bounded list of node entry files.',
  );
  store.inventory.nodes = nodes.length;
  store.inventory.credentials = declared.length;
  for (const entry of nodes) {
    const file = sourcePath(entry);
    try {
      const n = declaration(parseFile(file, files));
      const d = n.description;
      if (
        n.poll ||
        n.webhook ||
        n.trigger ||
        /Trigger\.node\./i.test(file) ||
        d?.group?.includes?.('trigger') ||
        d?.webhooks
      ) {
        store.issue(
          'NPM_TRIGGER',
          file,
          'Trigger lifecycle needs an explicit subscription or polling contract.',
        );
        continue;
      }
      need(
        !n.execute && plain(d) && Array.isArray(d.properties),
        'Imperative or computed node needs a reviewed transport contract.',
      );
      let scheme, c;
      try {
        ({ scheme, c } = credential(d, creds));
      } catch {
        store.issue(
          'NPM_CREDENTIAL_DYNAMIC',
          file,
          'Credential shape could not be matched to a single generic request.',
        );
      }
      if (c?.test)
        store.issue(
          'NPM_VALIDATION_REVIEW',
          file,
          'Review the provider validation call, permissions and costs separately.',
        );
      const defaults = d.requestDefaults;
      need(
        only(defaults, ['baseURL', 'baseUrl', 'headers']) &&
          (!own(defaults, 'headers') ||
            (only(defaults.headers, ['Accept']) && defaults.headers.Accept === 'application/json')),
        'Missing or unsupported n8n request defaults.',
      );
      let base = defaults.baseURL ?? defaults.baseUrl;
      const ref = typeof base === 'string' && base.match(/^=?\{\{\s*\$credentials\.(\w+)\s*\}\}$/);
      if (ref) {
        base = c?.properties?.find((p) => p.name === ref[1])?.default;
        store.issue(
          'NPM_DYNAMIC_ORIGIN',
          file,
          'Confirm the default host of the selectable credential origin.',
        );
      }
      base = safeBase(base);
      const operations = d.properties.filter((p) => p?.name === 'operation');
      need(operations.length, 'No declarative operation selector found.');
      for (const selector of operations) {
        const show = selector.displayOptions?.show;
        if (
          !Array.isArray(selector.options) ||
          (selector.displayOptions !== undefined &&
            (!only(selector.displayOptions, ['show']) ||
              !only(show, ['resource']) ||
              !Array.isArray(show.resource) ||
              show.resource.length !== 1 ||
              !codeName(show.resource[0])))
        ) {
          store.issue(
            'NPM_DYNAMIC_SELECTOR',
            file,
            'Computed or conditional operation selector needs review.',
          );
          continue;
        }
        for (const option of selector.options) {
          const loc = file + '#' + (codeName(option?.value) ? option.value : 'operation');
          try {
            need(codeName(option?.value));
            store.insert(loc, { ...n8nRoute(d, option, show?.resource?.[0]), base, scheme });
          } catch (e) {
            store.issue('NPM_DYNAMIC_ROUTING', loc, reason(e));
          }
        }
      }
    } catch (e) {
      store.issue('NPM_DYNAMIC_NODE', file, reason(e));
    }
  }
}
const reason = (e) => (e instanceof Gap ? e.message : 'Could not resolve static request metadata.');
function storeFor(inventory, issues) {
  const document = {
    openapi: '3.0.3',
    info: { title: inventory.name, version: inventory.version },
    servers: [],
    paths: {},
  };
  const ids = new Set();
  const issue = (...args) => error(issues, ...args);
  let authentication;
  function insert(location, { base, scheme, path, method, op }) {
    if (document.servers.length)
      need(document.servers[0].url === base, 'Multiple API origins require a reviewed split.');
    need(
      !ids.has(op.operationId) && !document.paths[path]?.[method],
      'Conflicting source operations for this ID or route.',
    );
    if (ids.size)
      need(
        JSON.stringify(scheme) === authentication,
        'Mixed credentials require separate reviewed operations.',
      );
    if (!ids.size) {
      document.servers.push({ url: base });
      authentication = JSON.stringify(scheme);
      if (scheme === null) document.security = [];
      else if (scheme) {
        document.components = { securitySchemes: { provider: scheme } };
        document.security = [{ provider: [] }];
      } else
        issue(
          'NPM_AUTH_UNKNOWN',
          location,
          'No verified authentication contract. Confirm public access or supply an explicit scheme.',
        );
      issue(
        'NPM_RESPONSE_UNKNOWN',
        location,
        'Confirm status codes, media types, error handling and response schemas independently.',
      );
    }
    ids.add(op.operationId);
    (document.paths[path] ??= {})[method] = op;
    inventory.operations = ids.size;
  }
  return { inventory, issue, insert, document };
}

function readData(data, json) {
  need(data && data.length <= max.file);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  // A JSON.parse call alone ignores duplicate keys. Require agreement with
  // a duplicate-aware parser and disallow YAML anchors and custom tags.
  const parsed = json ? JSON.parse(text) : null;
  const doc = parseDocument(text, {
    schema: 'core',
    uniqueKeys: true,
    stringKeys: true,
    strict: true,
    prettyErrors: false,
  });
  need(!doc.errors.length && !doc.warnings.length, 'Ambiguous or unsupported document.');
  const value = doc.toJS({ maxAliasCount: 0 });
  return json ? parsed : value;
}
function bundled(file, data) {
  const obj = readData(data, file.endsWith('.json'));
  need(plain(obj) && /^3\.[01]\.\d+$/.test(obj.openapi) && plain(obj.paths), 'Expected OpenAPI 3.0 or 3.1.');
  const check = (v, depth = 0) => {
    need(depth < 90);
    if (typeof v === 'string') {
      need(!privateValue.test(v), 'Embedded credential-like data must be removed.');
      return;
    }
    if (v && typeof v === 'object')
      for (const [k, item] of Object.entries(v)) {
        need(!reserved.has(k) && !privateValue.test(k));
        if (k === '$ref')
          need(
            typeof item === 'string' && item.startsWith('#/'),
            'External references must be resolved separately.',
          );
        if (secret.test(k) && typeof item === 'string')
          throw new Gap('Embedded credential-like data must be removed.');
        if (secret.test(k) && plain(item))
          need(
            !['example', 'examples', 'default', 'const', 'enum'].some((key) => own(item, key)),
            'Remove credential examples before ingestion.',
          );
        if (
          ['example', 'examples', 'default'].includes(k) &&
          typeof v.name === 'string' &&
          secret.test(v.name)
        )
          throw new Gap('Remove credential examples before ingestion.');
        check(item, depth + 1);
      }
  };
  check(obj);
  return obj;
}

export async function readPackage(directory) {
  const issues = [],
    inventory = { name: '', version: '', kind: 'unknown', files: 0, operations: 0 };
  const result = { document: null, issues, inventory, digest: null };
  try {
    need(typeof directory === 'string' && directory.length);
    const { files, digest } = await tree(resolve(directory));
    result.digest = digest;
    inventory.files = files.size;
    need(files.get('package.json')?.length <= 1024 * 1024, 'A bounded package manifest is required.');
    const pkg = readData(files.get('package.json'), true);
    need(
      plain(pkg) &&
        cleanName(pkg.name) &&
        pinnedName.test(pkg.name) &&
        pkg.name.length <= 214 &&
        !pkg.name.includes('..') &&
        cleanName(pkg.version) &&
        pinnedVersion.test(pkg.version) &&
        pkg.version.length <= 256,
      'Expected a named, versioned package manifest.',
    );
    result.evidence = collectEvidence(files, pkg);
    inventory.name = pkg.name;
    inventory.version = pkg.version;
    const docs = [...files.keys()].filter((f) => /^(?:(?:docs|dist)\/)?openapi\.(?:json|ya?ml)$/.test(f));
    if (docs.length) {
      inventory.kind = 'openapi';
      need(docs.length === 1, 'Select one bundled OpenAPI document explicitly.');
      result.document = bundled(docs[0], files.get(docs[0]));
      inventory.operations = Object.values(result.document.paths).reduce(
        (sum, path) =>
          sum +
          Object.keys(path ?? {}).filter((m) => /^(get|post|patch|put|delete|options|head|trace)$/i.test(m))
            .length,
        0,
      );
      if (pkg.n8n)
        error(
          issues,
          'NPM_BUNDLED_SPEC',
          docs[0],
          'The shipped specification does not establish n8n operation or trigger coverage.',
        );
      return result;
    }
    const store = storeFor(inventory, issues);
    inventory.kind = pkg.n8n ? 'n8n' : 'sdk';
    if (pkg.n8n) inspectN8n(pkg, files, store);
    else inspectSdk(pkg, files, store);
    if (inventory.operations) result.document = store.document;
    else {
      if (pkg.n8n && issues.some((i) => i.code === 'NPM_DYNAMIC_NODE')) {
        const inferred = inferRequests(files, pkg);
        if (inferred.document) {
          result.document = inferred.document;
          inventory.kind = 'n8n-imperative';
          inventory.operations = Object.values(inferred.document.paths).reduce(
            (n, p) => n + Object.keys(p).length,
            0,
          );
        }
        issues.push(...inferred.issues);
      }
      if (!result.document)
        store.issue('NPM_NO_OPERATIONS', 'package.json', 'No supported static HTTP operations were found.');
    }
  } catch (e) {
    error(issues, 'NPM_UNSUPPORTED', 'package.json', reason(e));
    result.document = null;
  }
  return result;
}
