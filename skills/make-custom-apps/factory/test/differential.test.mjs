import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
// Only these three fully reviewed, synthetic modules may execute. The CLI has no code execution mode.
import * as widget from './packages/sdk/index.mjs';
import { Ledger } from './packages/n8n/Ledger.node.mjs';
import { LedgerApi } from './packages/n8n/LedgerApi.credentials.mjs';
import { emit } from '../scripts/emit.mjs';
import { exercise, replay } from '../scripts/replay.mjs';
import { build } from '../scripts/factory.mjs';

const file = (s) => fileURLToPath(new URL('../' + s, import.meta.url));
const options = {
  openapi: file('examples/records.yaml'),
  policy: file('examples/records.policy.json'),
  fixtures: file('examples/records.traces.yaml'),
};
const traces = parse(readFileSync(options.fixtures, 'utf8'));
const records = await build(options);
test('independent API cases verify success and failure for probes, direct requests and delegation', () => {
  assert.equal(records.report.status, 'fixture-matched');
  assert.equal(records.report.sections, 43);
  assert.equal(records.report.releaseAllowed, false);
  assert.equal(records.report.live, false);
  assert.deepEqual(
    records.report.coverage.map((x) => [x.operation, x.success, x.rejection]),
    [
      ['$connection', 1, 1],
      ['getAccount', 1, 1],
      ['getItem', 2, 1],
      ['createItem', 1, 1],
      ['arbitraryCall', 1, 1],
    ],
  );
});
const mutations = [
  ['base', 'baseUrl', (a) => (a.baseUrl += '/v1')],
  ['base', 'credential', (a) => (a.headers.Authorization = 'Bearer wrong')],
  ['base', 'redirects', (a) => (a.followRedirects = true)],
  ['base', 'logs', (a) => (a.log.sanitize = [])],
  ['connections/provider/api', 'validation identity', (a) => (a.url += '/wrong')],
  ['connections/provider/api', 'credential handoff', (a) => (a.response.data.key = '{{parameters.other}}')],
  ['connections/provider/api', 'status bypass', (a) => (a.response.valid.condition = '{{true}}')],
  ['endpoints/getItem/api', 'encoded ID', (a) => (a.url = '/items/{{parameters.itemId}}')],
  ['endpoints/getItem/api', 'query alias', (a) => (a.qs = { details: a.qs.detail })],
  ['endpoints/getItem/api', 'required header', (a) => (a.headers = {})],
  ['endpoints/getItem/api', 'wrong method', (a) => (a.method = 'PUT')],
  ['endpoints/getItem/api', 'unexpected query', (a) => (a.qs.extra = '1')],
  ['endpoints/getItem/api', 'wrong decoder', (a) => (a.response.type = 'text')],
  ['endpoints/getItem/api', 'unknown IML', (a) => (a.url = '/items/{{newFunction(parameters.itemId)}}')],
  ['endpoints/getItem/api', 'wrong response', (a) => (a.response.output = '{{body.id}}')],
  ['endpoints/createItem/api', 'missing body key', (a) => delete a.body.active],
  ['endpoints/createItem/api', 'zero stringification', (a) => (a.body.count = '0')],
  ['endpoints/createItem/api', 'wrong serializer', (a) => (a.type = 'urlencoded')],
  ['modules/createItem/api', 'incorrect delegation', (a) => (a.endpoint = 'getItem')],
  ['modules/createItem/api', 'module output', (a) => (a.response.output = '{{body.data}}')],
  ['modules/createItem/api', 'module input', (a) => (a.input.name = '{{parameters.missing}}')],
  ['modules/getItem/api', 'extra request', (a) => (a.url = '/items')],
  ['endpoints/arbitraryCall/api', 'open guard', (a) => (a.condition = '{{true}}')],
  ['endpoints/arbitraryCall/api', 'removed guard', (a) => delete a.condition],
  ['endpoints/arbitraryCall/api', 'forwarded headers', (a) => (a.headers = '{{parameters.headers}}')],
  ['endpoints/arbitraryCall/api', 'forwarded query', (a) => (a.qs = '{{parameters.qs}}')],
  ['endpoints/arbitraryCall/api', 'forwarded body', (a) => (a.body = '{{parameters.body}}')],
  ['endpoints/arbitraryCall/api', 'all response headers', (a) => (a.response.output.headers = '{{headers}}')],
  ['endpoints/arbitraryCall/api', 'missing safe header', (a) => delete a.response.output.headers['retry-after']],
  ['modules/makeApiCall/api', 'removed module guard', (a) => delete a.condition],
  ['modules/makeApiCall/api', 'delegated custom body', (a) => (a.input.body = '{{parameters.body}}')],
  ['modules/makeApiCall/api', 'discarded generic envelope', (a) => (a.response.output = '{{body.body}}')],
  ['modules/createItem/api', 'synthetic inline status', (a) => {
    a.response.output = { statusCode: '{{statusCode}}', data: '{{body}}' };
  }],
];
for (const [path, name, mutate] of mutations)
  test('mutation rejected • ' + name, () => {
    const files = structuredClone(records.files);
    mutate(files[path + '.imljson']);
    assert.ok(replay(files, records.contract, traces).issues.length > 0);
  });
test('generic and named paths reject unauthorized URLs, invalid identifiers and headers', () => {
  for (const url of [
    '/items',
    '/account?key=x',
    '//host.test',
    'https://host.test/',
    '/../account',
    '/publish',
    '/account#suffix',
  ]) {
    const f = structuredClone(traces.find((t) => t.operation === 'arbitraryCall'));
    f.input.url = url;
    for (const viaModule of [false, true])
      assert.throws(() => exercise(records.files, f, viaModule), /INPUT_SCHEMA|DISALLOWED_PATH/);
  }
  for (const bad of [
    { itemId: '..' },
    { itemId: '%2e' },
    { X_Locale: 'x\r\ny' },
    { detail: 0 },
    { key: 'unexpected' },
  ]) {
    const f = structuredClone(traces.find((t) => t.operation === 'getItem'));
    Object.assign(f.input, bad);
    assert.throws(() => exercise(records.files, f, true), /INPUT_SCHEMA|UNKNOWN_INPUT/);
  }
});
test('direct and inline generic calls reject overrides, including falsy bodies and nonempty maps', () => {
  const trace = traces.find((t) => t.operation === 'arbitraryCall');
  for (const viaModule of [false, true]) {
    const invoke = (extra, files = records.files) =>
      exercise(files, { ...trace, input: { ...trace.input, ...extra } }, viaModule);
    assert.equal(invoke({ headers: {}, qs: {} }), 'accepted');
    for (const bad of [
      { method: 'POST' },
      { method: 'get' },
      { headers: { Authorization: 'other' } },
      { headers: { 'X-Other': '' } },
      { qs: { api_key: 'other' } },
      { qs: { page: 1 } },
      { qs: [] },
      { headers: null },
    ])
      assert.throws(() => invoke(bad), /INPUT_SCHEMA|DISALLOWED_PATH/);
    for (const body of [false, 0, '', null, {}, [], { id: 'other' }])
      assert.throws(() => invoke({ body }), /GENERIC_INPUT/);
    // Verify the guard independently of the schema on the caller's entry point.
    const weakened = structuredClone(records.files);
    const key = viaModule
      ? 'modules/makeApiCall/expect.imljson'
      : 'endpoints/arbitraryCall/inputParameters.imljson';
    for (const f of weakened[key]) if (['headers', 'qs'].includes(f.name)) delete f.schema;
    for (const bad of [{ headers: { accept: 'other' } }, { qs: { key: 'other' } }])
      assert.throws(() => invoke(bad, weakened), /GENERIC_INPUT/);
  }
});
test('a provider status mismatch and a leaked response header cannot pass output verification', () => {
  const created = structuredClone(traces.find((t) => t.operation === 'createItem'));
  created.expect.statusCode = 200;
  const leak = structuredClone(traces.find((t) => t.operation === 'arbitraryCall'));
  leak.expect.headers['set-cookie'] = 'omitted';
  for (const viaModule of [false, true])
    for (const fixture of [created, leak])
      assert.throws(() => exercise(records.files, fixture, viaModule), /OUTPUT_MISMATCH/);
});
test('only reviewed static paths are accepted, with independent coverage for each one', () => {
  const contract = structuredClone(records.contract);
  const account = contract.operations.find((o) => o.id === 'getAccount');
  contract.operations.push({ ...account, id: 'getProfile', path: '/profile' });
  const policy = JSON.parse(readFileSync(options.policy, 'utf8'));
  policy.effects.getProfile = 'read';
  policy.generic.push('getProfile');
  const { files } = emit(contract, policy);
  const cases = structuredClone(traces);
  for (const trace of traces.filter((f) => f.operation === 'getAccount' || f.operation === 'arbitraryCall')) {
    const profile = structuredClone(trace);
    profile.request.url = 'https://records.example.test/v1/profile';
    if (profile.operation === 'getAccount') profile.operation = 'getProfile';
    else profile.input.url = '/profile';
    cases.push(profile);
  }
  assert.deepEqual(replay(files, contract, cases).issues, []);
  cases.pop();
  assert.deepEqual(replay(files, contract, cases).issues.map((i) => i.location), ['arbitraryCall /profile']);
  const api = files['endpoints/arbitraryCall/api.imljson'];
  api.condition = api.condition.replace("'/profile'", "'/other'");
  assert.throws(() => exercise(files, traces.find((f) => f.operation === 'arbitraryCall')), /GUARD_MISMATCH/);
});
test('negative examples cannot count as successes or manufacture coverage', () => {
  const s = replay(records.files, records.contract, []);
  assert.equal(s.issues.length, 5);
  const x = structuredClone(traces);
  x[1].response = { status: 200, body: { id: 'present' } };
  assert(replay(records.files, records.contract, x).issues.some((i) => i.code === 'EXPECTED_REJECTION'));
  const y = structuredClone(traces);
  y[5].response.body.count = '1';
  y[5].expect.data.count = '1';
  assert(replay(records.files, records.contract, y).issues.some((i) => i.code === 'RESPONSE_SCHEMA'));
});

// Record what the *fixture SDK* actually sends. No import of CLI-supplied source.
test('reviewed fetch SDK is invoked with an in-memory transport, and matches both Make paths', async (t) => {
  const { contract } = await build({ npm: file('test/packages/sdk') });
  const { files } = emit(contract, { effects: { getWidget: 'read', createWidget: 'create' } });
  let captured;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const u = new URL(url);
    assert.equal(u.origin, 'https://widgets.example.test');
    captured = {
      url: u.origin + u.pathname,
      query: Object.fromEntries(u.searchParams),
      method: options.method ?? 'GET',
      headers: options.headers ?? {},
      ...(options.body ? { body: JSON.parse(options.body) } : {}),
    };
    return new Response('{"ok":true}', { status: 200 });
  });
  for (const [operation, input] of [
    ['getWidget', { id: 'A & B', limit: 0 }],
    ['createWidget', { name: '', active: false, count: 0 }],
  ]) {
    const original = await widget[operation](...Object.values(input));
    const data = await original.json();
    const f = {
      operation,
      input,
      request: captured,
      response: { status: original.status, body: data },
      expect: { statusCode: 200, data },
    };
    for (const mode of [false, true]) assert.equal(exercise(files, f, mode), 'accepted');
  }
  assert.equal(globalThis.fetch.mock.callCount(), 2);
});

// This is an independent reader for the explicit options in our known test node.
// It does not import the AST extractor or claim to implement n8n Core.
test('reviewed n8n declarative fixture independently resolves path, credentials and wire names', async () => {
  const d = new Ledger().description;
  const auth = new LedgerApi().authenticate.properties.headers.Authorization;
  const { contract } = await build({ npm: file('test/packages/n8n') });
  const { files } = emit(contract, { effects: { getRecord: 'read', createRecord: 'create' } });
  for (const option of d.properties[0].options) {
    const operation = option.value;
    const input =
      operation === 'getRecord' ? { id: 'one two', detail: false } : { name: '', active: false, count: 0 };
    const request = option.routing.request;
    const url =
      d.requestDefaults.baseURL +
      request.url
        .replace(/^=/, '')
        .replace('{{encodeURIComponent($parameter.id)}}', encodeURIComponent(input.id));
    const headers = { Authorization: auth.slice(1).replace('{{$credentials.apiKey}}', 'TEST_KEY') };
    const expected = { url, headers, method: request.method };
    for (const p of d.properties.slice(1)) {
      if (!p.routing?.send || !p.displayOptions.show.operation.includes(operation)) continue;
      const send = p.routing.send;
      (expected[send.type] ??= {})[send.property] = input[p.name];
    }
    if (expected.body) headers['Content-Type'] = 'application/json';
    const f = {
      operation,
      input,
      request: expected,
      response: { status: 200, body: { id: 'fixture' } },
      expect: { statusCode: 200, data: { id: 'fixture' } },
    };
    for (const mode of [false, true]) assert.equal(exercise(files, f, mode), 'accepted');
  }
});

test('generic, probe and named paths enforce the same provider response schema', () => {
  for (const name of ['$connection', 'getAccount', 'arbitraryCall']) {
    const cases = structuredClone(traces);
    const f = cases.find((t) => t.operation === name);
    f.response.body = { id: 123 };
    if (name === 'arbitraryCall') f.expect.body = { id: 123 };
    if (name === 'getAccount') f.expect.data = { id: 123 };
    assert(replay(records.files, records.contract, cases).issues.some((i) => i.code === 'RESPONSE_SCHEMA'));
  }
});
test('raw business errors and parsed business errors receive the same verdict', () => {
  for (const bad of [{ error: 'unhealthy' }, { success: false }, { ok: false }, null]) {
    const cases = structuredClone(traces);
    const f = cases.find((t) => t.operation === 'getAccount' && t.expect.error);
    f.response = { status: 200, raw: JSON.stringify(bad) };
    assert.deepEqual(replay(records.files, records.contract, cases).issues, []);
  }
});

// Synthetic library API with array creates, 204 writes and a provider field called `key`.
function library() {
  const text = { type: 'string' };
  const json = (schema) => ({ 'application/json': { schema } });
  const itemKey = { name: 'itemKey', in: 'path', required: true, schema: text };
  const version = { name: 'If-Unmodified-Since-Version', in: 'header', required: true, schema: text };
  const item = {
    type: 'object',
    properties: { itemType: text, title: text, tags: { type: 'array', items: text } },
    required: ['itemType'],
  };
  const map = { type: 'object', additionalProperties: true };
  const report = { type: 'object', properties: { successful: map, failed: map } };
  return {
    openapi: '3.1.0',
    info: { title: 'Library', version: '3' },
    servers: [{ url: 'https://library.example.test' }],
    security: [{ libraryKey: [] }],
    components: { securitySchemes: { libraryKey: { type: 'apiKey', in: 'header', name: 'Library-API-Key' } } },
    paths: {
      '/keys/current': {
        get: {
          operationId: 'getCurrentKey',
          responses: { 200: { description: 'Key', content: json({ type: 'object', properties: { userID: { type: 'integer' } } }) } },
        },
      },
      '/items': {
        post: {
          operationId: 'createItems',
          requestBody: { required: true, content: json({ type: 'array', items: item, minItems: 1, maxItems: 50 }) },
          responses: { 200: { description: 'Write report', content: json(report) } },
        },
      },
      '/items/{itemKey}': {
        parameters: [itemKey],
        get: {
          operationId: 'getItem',
          responses: {
            200: {
              description: 'Item',
              content: json({ type: 'object', properties: { key: text, version: { type: 'integer' } }, additionalProperties: true }),
            },
          },
        },
        patch: {
          operationId: 'updateItem',
          parameters: [version],
          requestBody: { required: true, content: json({ type: 'object', properties: { key: text, title: text } }) },
          responses: { 204: { description: 'Updated' } },
        },
        delete: { operationId: 'deleteItem', parameters: [version], responses: { 204: { description: 'Deleted' } } },
      },
    },
  };
}
const libraryPolicy = {
  name: 'library',
  effects: { getCurrentKey: 'read', createItems: 'create', getItem: 'read', updateItem: 'update', deleteItem: 'delete' },
  probe: { operation: 'getCurrentKey', field: 'userID' },
  generic: ['getCurrentKey'],
  fields: ['key'],
};
const at = 'https://library.example.test';
const auth = { 'Library-API-Key': 'TEST_KEY' };
const written = { 'Library-API-Key': 'TEST_KEY', 'Content-Type': 'application/json' };
const guard = { 'If-Unmodified-Since-Version': '7' };
const libraryTraces = [
  { operation: '$connection', request: { method: 'GET', url: at + '/keys/current', headers: auth },
    response: { status: 200, body: { userID: 1 } }, expect: { authorized: true } },
  { operation: '$connection', request: { method: 'GET', url: at + '/keys/current', headers: auth },
    response: { status: 403, raw: '"Invalid key"' }, expect: { error: true } },
  { operation: 'getCurrentKey', request: { method: 'GET', url: at + '/keys/current', headers: auth },
    response: { status: 200, body: { userID: 1 } }, expect: { statusCode: 200, data: { userID: 1 } } },
  { operation: 'getCurrentKey', request: { method: 'GET', url: at + '/keys/current', headers: auth },
    response: { status: 429, body: { error: 'slow down' } }, expect: { error: true } },
  { operation: 'arbitraryCall', input: { url: '/keys/current', method: 'GET' },
    request: { method: 'GET', url: at + '/keys/current', headers: auth },
    response: { status: 200, body: { userID: 1 } }, expect: { statusCode: 200, headers: {}, body: { userID: 1 } } },
  { operation: 'arbitraryCall', input: { url: '/keys/current', method: 'GET' },
    request: { method: 'GET', url: at + '/keys/current', headers: auth },
    response: { status: 403, raw: '"Forbidden"' }, expect: { error: true } },
  { operation: 'createItems', input: { body: [{ itemType: 'book', title: 'A', tags: [] }] },
    request: { method: 'POST', url: at + '/items', headers: written, body: [{ itemType: 'book', title: 'A', tags: [] }] },
    response: { status: 200, body: { successful: { 0: { key: 'ABCD2345' } }, failed: {} } },
    expect: { statusCode: 200, data: { successful: { 0: { key: 'ABCD2345' } }, failed: {} } } },
  { operation: 'createItems', input: { body: [{ itemType: 'note' }, { itemType: 'book' }] },
    request: { method: 'POST', url: at + '/items', headers: written, body: [{ itemType: 'note' }, { itemType: 'book' }] },
    response: { status: 413, raw: '"Too many items"' }, expect: { error: true } },
  { operation: 'getItem', input: { itemKey: 'ABCD2345' },
    request: { method: 'GET', url: at + '/items/ABCD2345', headers: auth },
    response: { status: 200, body: { key: 'ABCD2345', version: 7, data: { title: '' } } },
    expect: { statusCode: 200, data: { key: 'ABCD2345', version: 7, data: { title: '' } } } },
  { operation: 'getItem', input: { itemKey: 'ZZZZ9999' },
    request: { method: 'GET', url: at + '/items/ZZZZ9999', headers: auth },
    response: { status: 404, raw: '"Not found"' }, expect: { error: true } },
  { operation: 'updateItem', input: { itemKey: 'ABCD2345', If_Unmodified_Since_Version: '7', key: 'ABCD2345', title: 'B' },
    request: { method: 'PATCH', url: at + '/items/ABCD2345', headers: { ...written, ...guard }, body: { key: 'ABCD2345', title: 'B' } },
    response: { status: 204 }, expect: { statusCode: 204 } },
  { operation: 'updateItem', input: { itemKey: 'ABCD2345', If_Unmodified_Since_Version: '7', title: 'B' },
    request: { method: 'PATCH', url: at + '/items/ABCD2345', headers: { ...written, ...guard }, body: { title: 'B' } },
    response: { status: 412, raw: '"Item has been modified"' }, expect: { error: true } },
  { operation: 'deleteItem', input: { itemKey: 'ABCD2345', If_Unmodified_Since_Version: '7' },
    request: { method: 'DELETE', url: at + '/items/ABCD2345', headers: { ...auth, ...guard } },
    response: { status: 204 }, expect: { statusCode: 204 } },
  { operation: 'deleteItem', input: { itemKey: 'ABCD2345', If_Unmodified_Since_Version: '7' },
    request: { method: 'DELETE', url: at + '/items/ABCD2345', headers: { ...auth, ...guard } },
    response: { status: 412, raw: '"Item has been modified"' }, expect: { error: true } },
];
async function buildLibrary(t, spec = library(), policy = libraryPolicy) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-library-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name, value) => {
    writeFileSync(join(dir, name), JSON.stringify(value));
    return join(dir, name);
  };
  return build({
    openapi: put('library.json', spec),
    policy: put('policy.json', policy),
    fixtures: put('traces.json', libraryTraces),
  });
}
test('array bodies, 204 writes and a reviewed `key` field compile and match independent cases', async (t) => {
  const lib = await buildLibrary(t);
  assert.deepEqual(lib.report.issues, []);
  assert.equal(lib.report.status, 'fixture-matched');
  assert.deepEqual(
    lib.report.coverage.map((x) => [x.operation, x.success, x.rejection]),
    [
      ['$connection', 1, 1],
      ['getCurrentKey', 1, 1],
      ['createItems', 1, 1],
      ['getItem', 1, 1],
      ['updateItem', 1, 1],
      ['deleteItem', 1, 1],
      ['arbitraryCall', 1, 1],
    ],
  );
  const { files } = lib;
  assert.equal(files['endpoints/createItems/api.imljson'].body, '{{parameters.body}}');
  assert.deepEqual(files['modules/createItems/api.imljson'].input, { body: '{{parameters.body}}' });
  const [field] = files['modules/createItems/expect.imljson'];
  assert.equal(field.type, 'array');
  assert.deepEqual(field.spec.spec.map((f) => f.name), ['itemType', 'title', 'tags']);
  for (const id of ['updateItem', 'deleteItem']) {
    const api = files['endpoints/' + id + '/api.imljson'];
    assert.equal(api.response.valid.condition, '{{statusCode === 204}}');
    assert.deepEqual(api.response.output, {});
    assert.deepEqual(files['endpoints/' + id + '/outputParameters.imljson'], []);
    assert.deepEqual(files['modules/' + id + '/interface.imljson'], []);
    assert.equal(files['modules/' + id + '/api.imljson'].response.output, '{{body}}');
  }
  assert.deepEqual(files['endpoints/updateItem/api.imljson'].body, {
    key: '{{parameters.key}}',
    title: '{{parameters.title}}',
  });
  assert.deepEqual(
    files['endpoints/getItem/outputParameters.imljson'].map((f) => f.name),
    ['key', 'version'],
  );
  // Without the reviewed field list, both `key` operations stay visible gaps.
  const { fields, ...unreviewed } = libraryPolicy;
  const blocked = await buildLibrary(t, library(), unreviewed);
  assert.deepEqual(blocked.report.operations, ['getCurrentKey', 'createItems', 'deleteItem']);
  assert.deepEqual(
    blocked.report.issues.filter((i) => i.code === 'SCHEMA_UNSUPPORTED').map((i) => i.location),
    ['#/paths/~1items~1{itemKey}/get', '#/paths/~1items~1{itemKey}/patch'],
  );
});
test('array, 204 and `key` mappings reject wrapped bodies, body-reading checks and payloads on 204', async (t) => {
  const lib = await buildLibrary(t);
  const mutations = [
    ['endpoints/createItems/api', (a) => (a.body = ['{{parameters.body}}'])],
    ['endpoints/createItems/api', (a) => (a.body = { body: '{{parameters.body}}' })],
    ['modules/createItems/api', (a) => (a.input = { items: '{{parameters.body}}' })],
    ['endpoints/deleteItem/api', (a) => (a.response.valid.condition = '{{statusCode === 200}}')],
    ['endpoints/deleteItem/api', (a) => (a.response.valid.condition = '{{true}}')],
    ['endpoints/deleteItem/api', (a) => (a.response.output = '{{body}}')],
    ['endpoints/updateItem/api', (a) => delete a.body.key],
    ['endpoints/getItem/api', (a) => (a.response.valid.condition = '{{statusCode === 204}}')],
  ];
  for (const [path, mutate] of mutations) {
    const files = structuredClone(lib.files);
    mutate(files[path + '.imljson']);
    assert.ok(replay(files, lib.contract, libraryTraces).issues.length > 0, path);
  }
  for (const edit of [
    (f) => (f.response.body = { deleted: true }),
    (f) => (f.response.raw = '""'),
    (f) => (f.expect = { statusCode: 204, data: {} }),
    (f) => (f.expect = { statusCode: 200 }),
  ]) {
    const cases = structuredClone(libraryTraces);
    edit(cases.find((f) => f.operation === 'deleteItem' && !f.expect.error));
    assert.ok(replay(lib.files, lib.contract, cases).issues.length > 0);
  }
  for (const body of [[], [{ title: 'no type' }], {}, Array(51).fill({ itemType: 'note' })]) {
    const f = structuredClone(libraryTraces.find((x) => x.operation === 'createItems'));
    f.input.body = body;
    for (const viaModule of [false, true])
      assert.throws(() => exercise(lib.files, f, viaModule), /INPUT_SCHEMA/);
  }
});
