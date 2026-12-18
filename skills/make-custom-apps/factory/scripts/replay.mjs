// Interpreter for the small IML subset emitted here. No eval, provider I/O or package code.
// A fixture is an independently authored HTTP expectation, never built from the emitted API.
import { isDeepStrictEqual as same } from 'node:util';
import { Ajv } from 'ajv';

const inputAjv = new Ajv({ strict: false, validateFormats: false, addUsedSchema: false });
const dummy = { key: 'TEST_KEY', user: 'TEST_USER' };
const check = (v, code) => {
  if (!v) throw Error(code);
};
const box = (x) => x && typeof x === 'object' && !Array.isArray(x);
const stringValues = (obj) => Object.fromEntries(Object.entries(obj ?? {}).map(([k, v]) => [k, String(v)]));
function headers(h) {
  const values = Object.entries(stringValues(h));
  const map = Object.fromEntries(values.map(([k, v]) => [k.toLowerCase(), v]));
  check(values.length === Object.keys(map).length, 'HEADER_COLLISION');
  return map;
}

function resolve(value, ctx) {
  if (typeof value === 'string') {
    function lookup(expr) {
      if (expr === 'undefined') return undefined;
      const base = /^base64\((parameters|connection)\.(user) \+ ':' \+ \1\.key\)$/.exec(expr);
      if (base) return Buffer.from(ctx[base[1]].user + ':' + ctx[base[1]].key).toString('base64');
      const encode = /^encodeURL\((parameters\.\w+)\)$/.exec(expr);
      if (encode) return encodeURIComponent(lookup(encode[1]));
      const header = /^headers\.`(content-type|retry-after)`$/.exec(expr);
      if (header) return ctx.headers[header[1]];
      const found = /^(body|parameters|statusCode|connection|item)(?:\.(\w+))?$/.exec(expr);
      check(found, 'UNKNOWN_IML');
      const raw = ctx[found[1]];
      if (found[2]) return raw && Object.hasOwn(raw, found[2]) ? raw[found[2]] : undefined;
      return raw;
    }
    const literal = /^\{\{([^{}]+)\}\}$/.exec(value);
    if (literal) return lookup(literal[1]);
    return value.replace(/\{\{([^{}]+)\}\}/g, (_, e) => {
      const v = lookup(e);
      check(v !== undefined, 'MISSING_MAPPING');
      return String(v);
    });
  }
  if (Array.isArray(value)) return value.map((v) => resolve(v, ctx));
  if (box(value))
    return Object.fromEntries(
      Object.entries(value)
        .map(([k, v]) => [k, resolve(v, ctx)])
        .filter(([, v]) => v !== undefined),
    );
  return value;
}
// A 204 rule checks only the status. The caller rejects any payload on such a response.
const emptySuccess = (api) => api.response.valid?.condition === '{{statusCode === 204}}';
function validates(api, statusCode, body) {
  if (emptySuccess(api)) return statusCode === 204;
  const rule = api.response.valid?.condition;
  const found =
    /^\{\{statusCode === (\d{3}) && (?:body\.(\w+) != null && )?body != null && !body\.error && body\.success !== false && body\.ok !== false\}\}$/.exec(
      rule,
    );
  check(found, 'UNKNOWN_VALIDATION');
  return (
    statusCode === Number(found[1]) &&
    body != null &&
    (!found[2] || body[found[2]] != null) &&
    !body.error &&
    body.success !== false &&
    body.ok !== false
  );
}
function genericGuard(condition, parameters, paths) {
  const suffix =
    ' && (parameters.headers === undefined || length(keys(parameters.headers)) === 0)' +
    ' && (parameters.qs === undefined || length(keys(parameters.qs)) === 0)' +
    ' && parameters.body === undefined}}';
  check(typeof condition === 'string' && condition.endsWith(suffix), 'MISSING_GENERIC_GUARD');
  const allowed =
    /^\{\{parameters\.method === 'GET' && \((parameters\.url === '\/[a-zA-Z0-9._~/-]*'(?: \|\| parameters\.url === '\/[a-zA-Z0-9._~/-]*')*)\)$/.exec(
      condition.slice(0, -suffix.length),
    );
  check(
    allowed && same([...allowed[1].matchAll(/'([^']+)'/g)].map((m) => m[1]), paths),
    'GENERIC_GUARD_MISMATCH',
  );
  check(parameters.method === 'GET' && paths.includes(parameters.url), 'DISALLOWED_PATH');
  const empty = (obj) => obj === undefined || (box(obj) && Object.keys(obj).length === 0);
  check(empty(parameters.headers) && empty(parameters.qs) && parameters.body === undefined, 'GENERIC_INPUT');
}
function request(base, api, ctx) {
  const h = { ...resolve(base.headers ?? {}, ctx), ...resolve(api.headers ?? {}, ctx) };
  const payload = resolve(api.body, ctx);
  if (api.type === 'json' && payload !== undefined) h['Content-Type'] = 'application/json';
  const url = (base.baseUrl ?? '') + resolve(api.url, ctx);
  check(url.startsWith('https://') && !/[\r\n?#\\]/.test(url), 'URL');
  const actual = {
    url,
    method: resolve(api.method, ctx),
    query: stringValues(resolve(api.qs ?? {}, ctx)),
    headers: headers(h),
  };
  if (payload !== undefined) actual.body = payload;
  return actual;
}
function compare(actual, expected) {
  check(box(expected), 'NO_TRACE');
  check(
    Object.keys(expected).every((k) => ['method', 'url', 'query', 'headers', 'body'].includes(k)),
    'TRACE_KEY',
  );
  for (const key of ['method', 'url', 'query', 'headers', 'body']) {
    const want =
      key === 'headers'
        ? headers(expected.headers)
        : key === 'query'
          ? stringValues(expected.query)
          : expected[key];
    check(same(actual[key], want), 'WIRE_' + key.toUpperCase());
  }
}
function inspectTransport(source) {
  check(source && source.followRedirects === false && source.followAllRedirects === false, 'REDIRECT_POLICY');
  for (const x of [
    'request.headers',
    'request.url',
    'request.body',
    'request.qs',
    'response.body',
    'response.headers',
  ])
    check(source.log?.sanitize?.includes(x), 'LOG_POLICY');
}
function validateInputs(fields, values) {
  check(box(values) && Object.keys(values).every((k) => fields.some((f) => f.name === k)), 'UNKNOWN_INPUT');
  for (const f of fields) {
    const supplied = Object.hasOwn(values, f.name);
    check(!f.required || supplied, 'REQUIRED_INPUT');
    if (supplied && f.schema) check(inputAjv.validate(f.schema, values[f.name]), 'INPUT_SCHEMA');
  }
}
function decode(api, response) {
  check(api.response?.type === 'json', 'RESPONSE_DECODER');
  check(
    Number.isInteger(response?.status) && response.status >= 100 && response.status <= 599,
    'FIXTURE_STATUS',
  );
  let body = response.body;
  if (Object.hasOwn(response, 'raw')) {
    check(!Object.hasOwn(response, 'body') && typeof response.raw === 'string', 'RAW_FIXTURE');
    body = JSON.parse(response.raw);
  }
  return { body, statusCode: response.status, headers: headers(response.headers) };
}

// Receives independent requests and responses with synthetic credentials only.
export function exercise(files, fixture, viaModule = false) {
  const manifest = files['app.json'];
  const probe = fixture.operation === '$connection';
  const op = manifest.operations.find((item) => item.name === fixture.operation);
  check(probe || op, 'UNKNOWN_OPERATION');
  const base = probe ? {} : files['base.imljson'];
  if (!probe) inspectTransport(base);
  const cred = files['connections/provider/api.imljson'];
  const ctx = { connection: {}, parameters: probe ? dummy : (fixture.input ?? {}) };
  if (manifest.connections.length && !probe) {
    check(op.connection === 'provider', 'CONNECTION_BINDING');
    // Without a reviewed probe the pair can be simulated, but keeps a blocking issue.
    ctx.connection = cred ? resolve(cred.response.data, { parameters: dummy }) : dummy;
  }
  const ep = probe ? 'connections/provider/' : 'endpoints/' + op.name + '/';
  const api = files[ep + 'api.imljson'];
  check(api, probe ? 'PROBE_REQUIRED' : 'MISSING_API');
  inspectTransport(api);
  check(api.condition !== false, 'DISABLED');
  const generic = op?.typeId === 12;
  const fields = files[ep + 'inputParameters.imljson'];
  const paths = generic && fields.find((f) => f.name === 'url')?.schema?.enum;
  let mod;
  if (viaModule && !probe) {
    const root = 'modules/' + (op.moduleName ?? op.name) + '/';
    mod = files[root + 'api.imljson'];
    check(
      mod?.endpoint === op.name && !mod.url && !mod.headers && !mod.qs && !mod.body && !mod.method,
      'DELEGATION',
    );
    validateInputs(files[root + 'expect.imljson'], ctx.parameters);
    if (generic) {
      genericGuard(mod.condition, ctx.parameters, paths);
      check(same(mod.input, { url: '{{parameters.url}}', method: '{{parameters.method}}' }), 'DELEGATION');
    } else check(mod.condition === undefined, 'UNKNOWN_IML');
    ctx.parameters = resolve(mod.input, ctx);
  }
  if (!probe) validateInputs(fields, ctx.parameters);
  if (generic) {
    genericGuard(api.condition, ctx.parameters, paths);
    check(
      api.method === 'GET' &&
        api.url === '{{parameters.url}}' &&
        !Object.hasOwn(api, 'body') &&
        !Object.hasOwn(api, 'headers') &&
        box(api.qs) &&
        Object.values(api.qs).every((v) => v === '{{connection.key}}'),
      'GENERIC_TRANSPORT',
    );
  } else check(api.condition === undefined, 'UNKNOWN_IML');
  const sent = request(base, api, ctx);
  compare(sent, fixture.request);
  const res = decode(api, fixture.response);
  const valid = validates(api, res.statusCode, res.body);
  if (!valid) {
    check(same(fixture.expect, { error: true }), 'UNEXPECTED_REJECTION');
    return 'rejected';
  }
  check(!fixture.expect?.error, 'EXPECTED_REJECTION');
  if (probe) {
    const data = resolve(api.response.data, { ...ctx, ...res });
    check(
      same(data, Object.fromEntries(files[ep + 'parameters.imljson'].map((x) => [x.name, dummy[x.name]]))),
      'PERSISTENCE',
    );
    check(same(fixture.expect, { authorized: true }), 'EXPECTED_AUTH');
    return 'accepted';
  }
  if (emptySuccess(api)) {
    check(!probe && !generic && res.body === undefined, 'UNEXPECTED_PAYLOAD');
    check(same(fixture.expect, { statusCode: 204 }) && same(api.response.output, {}), 'OUTPUT_MISMATCH');
    if (viaModule) {
      check(!mod.response.iterate && fixture.expectBundles === undefined, 'LIST_NOT_MAPPED');
      check(
        mod.response.output === '{{body}}' && same(files[ep + 'outputParameters.imljson'], []),
        'OUTPUT_MISMATCH',
      );
    }
    return 'accepted';
  }
  const direct = resolve(api.response.output, { ...ctx, ...res });
  // Named fixtures assert the real HTTP status and the unchanged resource.
  // Inline execution exposes only the resource and a synthetic success status.
  const expected = generic ? fixture.expect : fixture.expect?.data;
  if (generic) {
    const selected = Object.fromEntries(
      Object.entries(res.headers).filter(([key]) => ['content-type', 'retry-after'].includes(key)),
    );
    check(same(direct, { statusCode: res.statusCode, headers: selected, body: res.body }), 'OUTPUT_MISMATCH');
  } else {
    check(same(fixture.expect, { statusCode: res.statusCode, data: res.body }), 'OUTPUT_MISMATCH');
    check(api.response.output === '{{body}}', 'OUTPUT_MISMATCH');
  }
  check(same(direct, expected), 'OUTPUT_MISMATCH');
  const payload = res.body;
  check(
    payload !== undefined &&
      !/^(?:\s*<)(?:html|!doctype|script|form)/i.test(typeof payload === 'string' ? payload : ''),
    'UNEXPECTED_PAYLOAD',
  );
  if (viaModule && op.typeId === 9) {
    const select = /^\{\{body\.([A-Za-z]\w*)\}\}$/.exec(mod.response.iterate);
    check(
      select && Object.hasOwn(direct, select[1]) && Array.isArray(direct[select[1]]),
      'LIST_FIELD',
    );
    const bundles = direct[select[1]].map((item) =>
      resolve(mod.response.output, { body: direct, item }),
    );
    check(Array.isArray(fixture.expectBundles) && same(fixture.expectBundles, bundles), 'BUNDLE_MISMATCH');
    return 'accepted';
  }
  if (viaModule) {
    check(!mod.response.iterate && fixture.expectBundles === undefined, 'LIST_NOT_MAPPED');
    const result = resolve(mod.response.output, {
      body: direct,
      statusCode: 200,
      parameters: fixture.input ?? {},
    });
    const namedFields = files[ep + 'outputParameters.imljson'].some((f) => f.name);
    check(same(result, namedFields ? expected : { data: expected }), 'OUTPUT_MISMATCH');
  }
  return 'accepted';
}
export function replay(files, contract, fixtures) {
  check(Array.isArray(fixtures) && fixtures.length <= 5000, 'FIXTURE_LIST');
  const known = files['app.json'].operations.map((op) => op.name);
  if (files['app.json'].connections.length) known.unshift('$connection');
  const stats = new Map(known.map((id) => [id, { operation: id, success: 0, rejection: 0 }]));
  const issues = [];
  const allowed =
    files['endpoints/arbitraryCall/inputParameters.imljson']?.find((p) => p.name === 'url')?.schema.enum ??
    [];
  const pathCoverage = new Map(allowed.map((path) => [path, new Set()]));
  for (const [index, fixture] of fixtures.entries()) {
    try {
      const row = stats.get(fixture?.operation);
      check(row, 'UNKNOWN_OPERATION');
      const generic = row.operation === 'arbitraryCall';
      const probe = row.operation === '$connection';
      const op = contract.operations.find((o) =>
        generic
          ? o.path === fixture.input?.url && o.method === fixture.input?.method
          : probe
            ? contract.baseUrl + o.path === fixture.request?.url && o.method === 'GET'
            : o.id === row.operation,
      );
      check(op, 'UNRECOGNIZED_CONTRACT');
      const body = Object.hasOwn(fixture.response, 'raw')
        ? JSON.parse(fixture.response.raw)
        : fixture.response.body;
      const outcome = exercise(files, fixture);
      if (row.operation !== '$connection')
        check(exercise(files, fixture, true) === outcome, 'MODULE_DIVERGENCE');
      if (outcome === 'accepted') {
        check(op.status === 204 ? body === undefined : inputAjv.validate(op.response, body), 'RESPONSE_SCHEMA');
        row.success++;
      } else {
        check(
          fixture.response.status >= 400 ||
            body?.error ||
            body?.success === false ||
            body?.ok === false ||
            body === null,
          'INVALID_ERROR_FIXTURE',
        );
        row.rejection++;
      }
      if (generic) pathCoverage.get(op.path).add(outcome);
    } catch (e) {
      const code = /^[A-Z_]{2,40}$/.test(e.message) ? e.message : 'INVALID_FIXTURE';
      issues.push({
        code,
        location: 'fixture ' + (index + 1),
        message: 'Independent replay failed. Inspect the indicated case locally.',
      });
    }
  }
  for (const row of stats.values())
    if (!row.success || !row.rejection)
      issues.push({
        code: 'MISSING_TRACES',
        location: row.operation,
        message: 'Supply both a successful exchange and an independent error case.',
      });
  for (const [path, observed] of pathCoverage)
    if (observed.size < 2 && pathCoverage.size > 1)
      issues.push({
        code: 'MISSING_TRACES',
        location: 'arbitraryCall ' + path,
        message: 'Check success and rejection separately for each allowed path.',
      });
  return { coverage: [...stats.values()], issues };
}
