/** Navigation aids for the reviewer. Nothing here is an HTTP contract or executable code.
 * The request and selector hints can originate in different source files. Never zip the two
 * arrays together, infer a method from a name, or use these paths as network destinations. */
import ts from 'typescript';

const limits = {
  operations: 80,
  resources: 32,
  requests: 80,
  transforms: 24,
  pagination: 24,
  credentials: 24,
  triggers: 24,
};
const MAX_FILES = 192,
  MAX_BYTES = 12 * 1024 * 1024,
  MAX_NODES = 600000;
const verbs = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const sensitive =
  /^(?:(?:x[-_])?api[-_]?key|token|key|auth(?:orization)?|secret|password|credential|cookie|signature|session|access[-_]?token|client[-_]?secret)$/i;
const suspicious =
  /(?:__proto__|constructor|prototype|mku_|gh[pousr]_|sk[_-]|[a-z]ox[bap]-|akia[A-Z0-9]|eyJ[A-Z_]|do[_-]?not[_-]?share|(?:^|[-_])(?:secret|private|access|hidden|bearer|password|token)[-_]|\d{6}|[a-f0-9]{16,})/i;
const safe = (s) =>
  typeof s === 'string' && /^[a-zA-Z_][\w.-]{0,62}$/.test(s) && !s.includes('..') && !suspicious.test(s);
const field = (s) => safe(s) && !sensitive.test(s);
const literal = (n) => (n && ts.isStringLiteralLike(n) ? n.text : undefined);
const name = (n) =>
  n && (ts.isIdentifier(n) ? n.text : ts.isPropertyAccessExpression(n) ? n.name.text : undefined);
const key = (n) => n?.name?.text;
function prop(node, k) {
  if (!node || !ts.isObjectLiteralExpression(node)) return undefined;
  const p = node.properties.find((p) => ts.isPropertyAssignment(p) && key(p) === k);
  return p?.initializer;
}
const entries = (node) => (node && ts.isArrayLiteralExpression(node) ? node.elements : []);
const verb = (node) => {
  const s = literal(node)?.toUpperCase();
  return verbs.has(s) ? s : undefined;
};
const compact = (word) => word?.replaceAll(/[_-]/g, '').toLowerCase();
const marker = new Map([
  ['postreceive', 'response'],
  ['rootproperty', 'response'],
  ['splitintoitems', 'response'],
  ['splitout', 'response'],
  ['transformresponse', 'response'],
  ['returnjsonarray', 'response'],
  ['jsonparse', 'response'],
  ['unwrap', 'response'],
  ['cursor', 'paging'],
  ['nextcursor', 'paging'],
  ['nextpage', 'paging'],
  ['page', 'paging'],
  ['pagesize', 'paging'],
  ['pagetoken', 'paging'],
  ['nextpagetoken', 'paging'],
  ['returnall', 'paging'],
  ['pagination', 'paging'],
  ['perpage', 'paging'],
  ['offset', 'paging'],
  ['hasmore', 'paging'],
  ['hasnextpage', 'paging'],
  ['startingafter', 'paging'],
  ['continuationtoken', 'paging'],
  ['credentials', 'auth'],
  ['authenticate', 'auth'],
  ['getcredentials', 'auth'],
  ['authorization', 'auth'],
  ['scope', 'auth'],
  ['scopes', 'auth'],
  ['apikey', 'auth'],
  ['xapikey', 'auth'],
  ['oauthtype', 'auth'],
  ['oauth2', 'auth'],
  ['accesstoken', 'auth'],
  ['webhooks', 'event'],
  ['webhookmethods', 'event'],
  ['webhook', 'event'],
  ['webhookid', 'event'],
  ['poll', 'event'],
  ['polling', 'event'],
  ['trigger', 'event'],
  ['getnodewebhookurl', 'event'],
]);

// Reveal route *structure* only. Strip the authority and entire query, reject traversal,
// redact opaque IDs and secrets and suppress expression text even for a dynamic template.
function routePath(node) {
  if (!node) return;
  const slot = (e) => {
    if (ts.isCallExpression(e) && name(e.expression) === 'encodeURIComponent') e = e.arguments[0];
    const id = name(e);
    return (
      '{' +
      (field(id) &&
      /^(?:id|[a-z]+Id|slug|name|resource|version|project|page|index|channel|type|code)$/i.test(id)
        ? id
        : 'dynamic') +
      '}'
    );
  };
  function assemble(n, depth = 0) {
    if (depth > 10) return '';
    if (ts.isStringLiteralLike(n)) return n.text.length <= 600 ? n.text : '';
    if (ts.isTemplateExpression(n)) {
      if (n.templateSpans.length > 16 || n.head.text.length > 600) return '';
      let v = n.head.text;
      for (const span of n.templateSpans) {
        if (v || !/^(baseUrl|base|apiUrl|host|origin|endpointBase|apiBaseUrl)$/i.test(name(span.expression)))
          v += slot(span.expression);
        v += span.literal.text;
        if (v.length > 600) return '';
      }
      return v;
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken)
      return assemble(n.left, depth + 1) + assemble(n.right, depth + 1);
    if (!(depth > 0)) return '';
    return /^(baseUrl|base|apiUrl|host|origin|endpointBase|apiBaseUrl)$/i.test(name(n)) ? '' : slot(n);
  }
  let raw = assemble(node);
  if (!raw || raw.length > 600) return;
  raw = raw
    .replace(/^=/, '')
    .replace(/\{\{[^{}]{1,160}\}\}/g, '{dynamic}')
    .split(/[?#]/, 1)[0];
  if (/^https:\/\//.test(raw)) {
    const absolute = raw.match(/^https:\/\/[\w.-]+(?::443)?(\/.*)$/);
    if (!absolute) return;
    raw = absolute[1];
  }
  if (!raw.startsWith('/') || raw.includes('//') || raw.includes('..') || /[\\%\s\x00-\x1f]/.test(raw))
    return;
  const pieces = raw.slice(1).replace(/\/$/, '').split('/');
  if (pieces.length > 12 || !pieces[0]) return;
  const result = [];
  let redact = false;
  for (const p of pieces) {
    if (/^\{[a-z_]\w*\}$/i.test(p)) {
      result.push(!redact && field(p.slice(1, -1)) ? p : '{dynamic}');
      redact = false;
    } else if (redact || !field(p) || p.length > 36 || !/^([a-z][a-z0-9]*)([-_.][a-z0-9]+)*$/.test(p)) {
      result.push('{redacted}');
      redact = sensitive.test(p);
    } else result.push(p);
  }
  if (result.every((p) => p.startsWith('{'))) return;
  return '/' + result.join('/');
}

function keys(node) {
  if (!node || !ts.isObjectLiteralExpression(node)) return;
  const list = node.properties.slice(0, 12).map(key).filter(field);
  return list.length ? list : undefined;
}
function scoped(test, ctx) {
  if (!ts.isBinaryExpression(test)) return ctx;
  if (test.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    return scoped(test.right, scoped(test.left, ctx));
  if (
    ![ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken].includes(
      test.operatorToken.kind,
    )
  )
    return ctx;
  return scope(test.left, test.right, ctx);
}
function scope(node, value, ctx) {
  const k = name(node),
    text = literal(value);
  return ['resource', 'operation'].includes(k) && field(text) ? { ...ctx, [k]: text } : ctx;
}
function callee(expr) {
  if (name(expr) === 'call' || name(expr) === 'apply') expr = expr.expression;
  if (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.CommaToken) expr = expr.right;
  return name(expr);
}

export function collectEvidence(files, pkg) {
  const hints = {
    kind: 'source-hints',
    scannedFiles: 0,
    skippedFiles: 0,
    parseErrors: 0,
    truncated: false,
    counts: {},
  };
  for (const key of Object.keys(limits)) {
    hints.counts[key] = 0;
    hints[key] = [];
  }
  // Prefer package entry points, then static declarations and transport helpers. Ignore
  // generated types, examples, tests and vendored trees. All precedence ties use ASCII order.
  const entriesSet = new Set();
  for (const list of [pkg?.n8n?.nodes, pkg?.n8n?.credentials, [pkg?.main, pkg?.module]]) {
    if (Array.isArray(list))
      for (const s of list) if (typeof s === 'string') entriesSet.add(s.replace(/^\.\//, ''));
  }
  const score = (f) =>
    entriesSet.has(f)
      ? 0
      : /\.(node|credentials)\.[mc]?[jt]s$/i.test(f)
        ? 1
        : /(?:api|request|transport|operations|description)/i.test(f)
          ? 2
          : 3;
  const names = [...files.keys()].filter(
    (f) =>
      typeof f === 'string' &&
      /\.[mc]?[jt]sx?$/i.test(f) &&
      !f.endsWith('.d.ts') &&
      !/(^|\/)(?:node_modules|tests?|__tests__|fixtures?|examples?|vendor)\//i.test(f) &&
      !/\.(test|spec)\./i.test(f),
  );
  names.sort((a, b) => score(a) - score(b) || (a < b ? -1 : a > b ? 1 : 0));
  let bytes = 0,
    nodes = 0;
  for (const file of names) {
    const data = files.get(file);
    if (
      !Buffer.isBuffer(data) ||
      data.length > 4 * 1024 * 1024 ||
      bytes + data.length > MAX_BYTES ||
      nodes >= MAX_NODES ||
      hints.scannedFiles >= MAX_FILES ||
      file.length > 190 ||
      !file
        .split('/')
        .every(
          (part) => /^[\w@~-][\w.@~-]{0,79}$/.test(part) && !part.includes('..') && !suspicious.test(part),
        )
    ) {
      hints.skippedFiles++;
      hints.truncated = true;
      continue;
    }
    bytes += data.length;
    hints.scannedFiles++;
    try {
      const sf = ts.createSourceFile(file, data.toString('utf8'), ts.ScriptTarget.Latest, true);
      if (sf.parseDiagnostics.length) {
        hints.parseErrors++;
        continue;
      }
      const line = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const seen = new Set();
      function add(category, node, src) {
        // Credential checks can embed unique IDs, e-mail addresses or query credentials.
        // Retain a location and verb only, including for SDK-style helpers in credential files.
        const metadata =
          category === 'requests' && credential
            ? { via: 'validation', ...(src.method ? { method: src.method } : {}) }
            : src;
        const hint = { at: file + ':' + line(node), ...metadata };
        const ref = category + JSON.stringify(hint);
        if (seen.has(ref)) return;
        if (seen.size > 10000) {
          hints.truncated = true;
          return;
        }
        seen.add(ref);
        hints.counts[category]++;
        if (hints[category].length < limits[category]) hints[category].push(hint);
        else hints.truncated = true;
      }
      const credential =
        /(?:^|[/.])credentials[/.]/i.test(file) ||
        (Array.isArray(pkg?.n8n?.credentials) &&
          pkg.n8n.credentials.some((v) => typeof v === 'string' && v.replace(/^\.\//, '') === file));
      if (/Trigger\.node\./i.test(file)) add('triggers', sf, { kind: 'trigger-entry' });
      if (credential) add('credentials', sf, { kind: 'credential-entry' });
      function mark(node, k, ctx) {
        const m = compact(k),
          type = marker.get(m);
        if (type === 'response') add('transforms', node, { kind: m, ...ctx });
        if (type === 'paging') add('pagination', node, { kind: m, ...ctx });
        if (type === 'auth') add('credentials', node, { kind: m });
        if (type === 'event') add('triggers', node, { kind: m });
        if (credential && m === 'test') add('credentials', node, { kind: 'validation' });
      }
      function inspect(node, ctx = {}, depth = 0) {
        if (++nodes > MAX_NODES || depth > 128) {
          hints.truncated = true;
          return;
        }
        const walk = (n, context = ctx) => inspect(n, context, depth + 1);
        if (ts.isIfStatement(node)) {
          walk(node.expression);
          walk(node.thenStatement, scoped(node.expression, ctx));
          if (node.elseStatement) walk(node.elseStatement);
          return;
        }
        if (ts.isCaseClause(node)) {
          const exp = node.parent?.parent?.expression;
          const local = scope(exp, node.expression, ctx);
          for (const s of node.statements) walk(s, local);
          return;
        }
        if (ts.isObjectLiteralExpression(node)) {
          const label = literal(prop(node, 'name'));
          if (['resource', 'operation'].includes(label)) {
            const resources = entries(prop(prop(prop(node, 'displayOptions'), 'show'), 'resource'))
              .map(literal)
              .filter(field);
            for (const opt of entries(prop(node, 'options'))) {
              const value = literal(prop(opt, 'value'));
              if (!field(value)) continue;
              const info = { value };
              if (label === 'operation' && resources.length === 1) info.resource = resources[0];
              if (label === 'operation' && resources.length > 1) info.resources = resources.slice(0, 8);
              add(label + 's', opt, info);
            }
          }
          if (label) mark(node, label, ctx);
          if (literal(prop(node, 'type')) === 'rootProperty') mark(node, 'rootProperty', ctx);
          const op = literal(prop(node, 'value'));
          if (field(op) && prop(node, 'routing')) {
            const selector = node.parent?.parent?.parent;
            const resources = entries(prop(prop(prop(selector, 'displayOptions'), 'show'), 'resource'))
              .map(literal)
              .filter(field);
            ctx = { ...ctx, operation: op, ...(resources.length === 1 ? { resource: resources[0] } : {}) };
          }
          const url = prop(node, 'url') ?? prop(node, 'uri') ?? prop(node, 'path') ?? prop(node, 'endpoint');
          const method = verb(prop(node, 'method') ?? prop(node, 'verb'));
          const path = routePath(url);
          if (method || path) {
            const table = ts.isPropertyAssignment(node.parent) && key(node.parent);
            const operation =
              ctx.operation ??
              (field(table) &&
              !['request', 'routing', 'options', 'defaults', 'config', 'test'].includes(table)
                ? table
                : undefined);
            const query = keys(prop(node, 'qs') ?? prop(node, 'params')),
              body = keys(prop(node, 'body') ?? prop(node, 'data'));
            add('requests', node, {
              via: credential
                ? 'validation'
                : operation && !ctx.operation
                  ? 'operation-table'
                  : 'request-config',
              ...ctx,
              ...(operation ? { operation } : {}),
              ...(method ? { method } : {}),
              ...(path ? { path } : {}),
              ...(query ? { query } : {}),
              ...(body ? { body } : {}),
            });
          }
        }
        if (ts.isCallExpression(node)) {
          const fn = callee(node.expression),
            lower = fn?.toLowerCase() ?? '';
          mark(node, fn, ctx);
          if (/^.*(?:requestallitems|requestallpages|paginate|pagination)$/.test(lower))
            add('pagination', node, { kind: 'paging-helper', ...ctx });
          if (fn === 'parse' && name(node.expression.expression) === 'JSON')
            add('transforms', node, { kind: 'json-parse', ...ctx });
          if (
            (fn === 'json' || fn === 'text' || fn === 'map') &&
            /^(?:result|response|body|data|res|items|results|responseData)$/i.test(
              name(node.expression.expression),
            )
          )
            add('transforms', node, { kind: fn, ...ctx });
          const verbFn =
            verbs.has(fn?.toUpperCase()) &&
            ts.isPropertyAccessExpression(node.expression) &&
            /^(api|client|http|axios|request|transport|httpClient)$/i.test(name(node.expression.expression));
          if (
            verbFn ||
            fn === 'fetch' ||
            /^(?:axios|.*request(?:withauthentication|allitems|allpages)?)$/.test(lower)
          ) {
            const args = node.arguments.slice(0, 10);
            const method = verbFn
              ? fn.toUpperCase()
              : (args.map(verb).find(Boolean) ?? verb(prop(args[1], 'method')));
            const index = args.findIndex((a) => verb(a));
            const path = routePath(args[verbFn || fn === 'fetch' ? 0 : index + 1]);
            if (method || path || !args.some((a) => ts.isObjectLiteralExpression(a)))
              add('requests', node, {
                via: verbFn ? 'http-method' : fn === 'fetch' ? 'fetch' : 'http-helper',
                ...ctx,
                ...(method ? { method } : {}),
                ...(path ? { path } : {}),
              });
          }
        }
        if (
          ts.isPropertyAccessExpression(node) ||
          ts.isPropertyAssignment(node) ||
          ts.isVariableDeclaration(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isPropertyDeclaration(node)
        )
          mark(node, key(node), ctx);
        ts.forEachChild(node, (child) => {
          if (nodes < MAX_NODES) walk(child);
          else hints.truncated = true;
        });
      }
      inspect(sf);
    } catch {
      hints.parseErrors++;
    }
  }
  return hints;
}
