import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const root = new URL('../skills/make-custom-apps/examples/app-examples/ohmyhost/', import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file + '.imljson', root), 'utf8'));
const api = read('endpoints/arbitraryCall/api');
const inputs = read('endpoints/arbitraryCall/inputParameters');
const call = read('modules/makeApiCall/api');
const form = read('modules/makeApiCall/expect');
const field = (name) => inputs.find((p) => p.name === name);

// Run only the example's expressions with stand-ins for the built-ins they use.
// This checks the data flow offline. Make's IML parser and HTTP client need a live test.
function evaluate(expression, parameters) {
  const values = (obj, names, include) => Object.fromEntries(
    Object.entries(obj ?? {}).filter(([name]) => names.includes(name) === include));
  const shims = {
    parameters, pick: (obj, ...names) => values(obj, names, true),
    omit: (obj, ...names) => values(obj, names, false), length: (s) => s?.length ?? 0,
    keys: Object.keys, contains: (s, part) => s.includes(part), encodeURL: encodeURIComponent,
    substring: (s, start, end) => s.substring(start, end), get: (o, name) => o?.[name],
    toCollection: (rows, key, value) => Object.fromEntries((rows ?? []).map((r) => [r[key], r[value]])),
    choose: (test, whenTrue, whenFalse) => test ? whenTrue : whenFalse,
  };
  assert.match(expression, /^\{\{.+\}\}$/);
  return runInNewContext(expression.slice(2, -2).replaceAll('if(', 'choose('), shims, { timeout: 500 });
}

const request = { url: '/v1/projects', method: 'GET' };
test('ohmyho.st universal module reuses the endpoint and preserves the provider response', () => {
  assert.equal(call.endpoint, 'arbitraryCall');
  assert.equal(call.input.url, '{{parameters.url}}');
  assert.equal(call.response.output, '{{body}}');
  assert.equal(api.response.output.statusCode, '{{statusCode}}');
  assert.equal(api.response.output.body, '{{body}}');
  assert.deepEqual(Object.keys(api.response.output.headers).sort(), ['content-type', 'retry-after']);
  assert.deepEqual(read('endpoints/arbitraryCall/outputParameters'), read('modules/makeApiCall/interface'));
  assert.equal(api.followRedirects, false);
  assert.equal(api.followAllRedirects, false);
  for (const name of ['request.url', 'request.headers', 'request.qs', 'request.body', 'response.headers', 'response.body']) {
    assert(api.log.sanitize.includes(name), name);
  }
  assert.equal(read('base').headers.Authorization, 'Bearer {{connection.apiKey}}');
  assert.equal(api.url, '{{parameters.url}}');
});

test('URL and method constraints apply to both the scenario form and the endpoint guard', () => {
  const url = field('url').schema;
  const pattern = new RegExp(url.pattern);
  assert.equal(form.find((p) => p.name === 'url').validate.pattern, url.pattern);
  const methods = form.find((p) => p.name === 'method').options.map((o) => o.value);
  assert.deepEqual(methods, field('method').schema.enum);
  for (const method of methods) assert(evaluate(api.condition, { ...request, method }));
  assert(!evaluate(api.condition, { ...request, method: 'TRACE' }));
  for (const path of ['/v1/me', '/v1/projects', '/v1/projects/abc-123/database/tables']) {
    assert(pattern.test(path));
    assert(evaluate(api.condition, { ...request, url: path }));
  }
  for (const path of ['https://example.com/v1/me', '//example.com/v1/me', '/v1/', '/v1//me', '/v1/../me',
    '/v1/%2e%2e/me', '/v1/a%252fb', '/v1/a\\b', '/v1/a:b', '/v1/me?token=test', '/v1/me#fragment', '/v1/a\nb']) {
    assert(!pattern.test(path), path);
    assert(!evaluate(api.condition, { ...request, url: path }), path);
  }
});

test('only reviewed headers and query parameters are forwarded, even with mapped inputs', () => {
  const headers = { 'idempotency-key': 'example', 'if-match': '"abc"' };
  const qs = { limit: 1, cursor: '01ARZ3NDEKTSV4RRFFQ69G5FAV', environment: 'dev', search: '' };
  assert(evaluate(api.condition, { ...request, headers, qs }));
  for (const [name, valid, invalid] of [
    ['headers', headers, ['authorization', 'Authorization', 'cookie', 'Host', 'x-confirmation-token']],
    ['qs', qs, ['token', 'api_key', 'authorization', 'organization_id', 'constructor']],
  ]) {
    const schema = field(name).schema;
    const keys = form.find((p) => p.name === name).spec.spec.find((p) => p.name === 'key').options;
    assert.deepEqual(keys.map((option) => option.value).sort(), Object.keys(valid).sort());
    const rows = Object.entries(valid).map(([key, value]) => ({ key, value }));
    assert.deepEqual(evaluate(call.input[name], { [name]: rows }), valid);
    assert.equal(evaluate(call.input[name], { [name]: [] }), undefined);
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(valid).sort());
    for (const key of invalid) {
      const parameters = { ...request, [name]: { ...valid, [key]: 'not-forwarded' } };
      assert(!evaluate(api.condition, parameters), key);
      assert.deepEqual(evaluate(api[name]['{{...}}'], parameters), valid);
    }
  }
  for (const value of ['line\rbreak', 'line\nbreak', 'zero\0byte']) {
    for (const key of Object.keys(headers)) {
      assert(!new RegExp(field('headers').schema.properties[key].pattern).test(value));
      assert(!evaluate(api.condition, { ...request, headers: { [key]: value } }));
    }
  }
});

test('GET has no request body and non-GET mappings preserve typed JSON values', () => {
  assert.equal(field('body').type, 'any');
  assert.equal(form.find((p) => p.name === 'body').type, 'any');
  assert.equal(api.type, 'json');
  assert.equal(evaluate(call.input.body, { ...request, body: { ignored: true } }), undefined);
  for (const body of [false, 0, '', null, [], {}, { active: false, count: 0 }, undefined]) {
    const input = { ...request, method: 'POST', body };
    const mapped = evaluate(call.input.body, input);
    assert.deepEqual(mapped, body);
    assert.deepEqual(evaluate(api.body, { ...input, body: mapped }), body);
    assert.equal(evaluate(api.body, { ...request, body }), undefined);
  }
});

test('listProjects keeps the page envelope while the search module iterates items', () => {
  const endpoint = read('endpoints/listProjects/api');
  const search = read('modules/listProjects/api');
  assert.equal(endpoint.response.output, '{{body}}');
  const readme = readFileSync(new URL('README.md', root), 'utf8');
  const snippet = readme.match(/```json\n([\s\S]*?)\n```/);
  assert(snippet, 'README needs a runnable module Communication snippet');
  assert.deepEqual(JSON.parse(snippet[1]), search);
  assert.equal(search.endpoint, 'listProjects');
  assert.equal(search.input.limit, 50);
  assert.equal(search.pagination.mergeWithParent, true);
  assert.equal(search.pagination.input.cursor, '{{body.next_cursor}}');
  assert.equal(search.response.iterate, '{{body.items}}');
  assert.equal(search.response.limit, '{{parameters.limit}}');
  const fields = read('endpoints/listProjects/inputParameters');
  const cursor = new RegExp(fields.find((p) => p.name === 'cursor').schema.pattern);
  assert(cursor.test('01ARZ3NDEKTSV4RRFFQ69G5FAV'));
  assert(!cursor.test('not-a-cursor'));
  assert(!cursor.test('U'.repeat(26)));
});

test('setup and Base protect credentials and SQL preserves an explicit false', () => {
  for (const path of ['base', 'connections/ohmyhost/api', 'connections/ohmyhostExport/api']) {
    const source = read(path);
    assert.equal(source.followRedirects, false);
    assert.equal(source.followAllRedirects, false);
    assert(source.log.sanitize.includes('request.headers.authorization'));
  }
  for (const group of ['endpoints', 'modules']) {
    const sql = read(group + '/executeSql/api');
    assert(sql.log.sanitize.includes('request.body'));
    assert(sql.log.sanitize.includes('response.body'));
    const hook = read(group + '/createDatabaseWebhook/api');
    assert(hook.log.sanitize.includes('request.body.headers'));
    assert(hook.log.sanitize.includes('response.body.secret'));
  }
  const value = read('endpoints/executeSql/api').body.transaction;
  assert.equal(evaluate(value, { transaction: false }), false);
  assert.equal(evaluate(value, { transaction: true }), true);
  assert.equal(evaluate(value, {}), true);
});
