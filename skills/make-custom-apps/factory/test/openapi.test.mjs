import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from '../scripts/openapi.mjs';

const ref = (name) => ({ $ref: '#/components/' + name });
const json = (schema) => ({ 'application/json': { schema } });
const text = { type: 'string' };
const account = { name: 'accountId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } };
function fixture() {
  return {
    openapi: '3.1.0',
    info: { title: 'Ledger', version: '2.0.0' },
    servers: [{ url: 'https://ledger.example.test/v2/' }],
    security: [{ service: [] }],
    components: {
      securitySchemes: { service: { type: 'http', scheme: 'bearer' } },
      parameters: { account },
      schemas: {
        Item: {
          type: 'object',
          properties: { id: text, amount: { type: 'number' }, paid: { type: 'boolean' } },
          required: ['id', 'amount'],
        },
        Payload: {
          type: 'object',
          properties: { items: { type: 'array', items: ref('schemas/Item') } },
          required: ['items'],
        },
        Note: {
          type: 'object',
          properties: { note: text, labels: { type: 'array', items: text } },
          required: ['note'],
        },
      },
      responses: { items: { description: 'Visible entries', content: json(ref('schemas/Payload')) } },
      requestBodies: { note: { required: true, content: json(ref('schemas/Note')) } },
    },
    paths: {
      '/accounts/{accountId}/items': {
        parameters: [
          ref('parameters/account'),
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1 } },
        ],
        get: {
          operationId: 'listItems',
          summary: 'List account items',
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 20 } },
            { name: 'X-Locale', in: 'header', schema: text },
          ],
          responses: { 200: ref('responses/items') },
        },
        post: {
          operationId: 'postNote',
          requestBody: ref('requestBodies/note'),
          responses: { 201: { description: 'Note attached', content: json(ref('schemas/Item')) } },
        },
      },
    },
  };
}

function minimal() {
  return {
    openapi: '3.0.3',
    info: { title: 'Test service', version: '1' },
    servers: [{ url: 'https://widgets.example.test' }],
    paths: {
      '/widgets': {
        get: { responses: { 200: { description: 'List', content: json({ type: 'array', items: text }) } } },
      },
    },
  };
}
const get = (spec) => spec.paths['/widgets'].get;
function reject(code, edit, create = minimal) {
  const doc = create();
  edit(doc, get(doc));
  const result = normalize(doc);
  assert(
    result.issues.some((f) => f.code === code),
    JSON.stringify(result.issues),
  );
  assert.equal(result.contract.operations.length, 0);
}

test('OpenAPI 3.1 resolves refs and variable overrides, JSON body types, nested arrays and header names', () => {
  const doc = fixture();
  const before = structuredClone(doc);
  const { contract, issues } = normalize(doc);
  assert.deepEqual(doc, before);
  assert.deepEqual(issues, []);
  assert.equal(contract.baseUrl, 'https://ledger.example.test/v2');
  assert.deepEqual(contract.auth, { type: 'bearer' });
  assert.equal(contract.operations.length, 2);
  const [list, post] = contract.operations;
  assert.equal(list.label, 'List account items');
  assert.deepEqual(list.parameters, [
    account,
    { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 20 } },
    { name: 'X-Locale', in: 'header', required: false, schema: text },
  ]);
  assert.deepEqual(list.response.properties.items.items, doc.components.schemas.Item);
  assert.deepEqual(post.response, doc.components.schemas.Item);
  assert.equal(post.status, 201);
  assert.equal(post.method, 'POST');
  assert.deepEqual(post.parameters.slice(2), [
    { name: 'note', in: 'body', required: true, schema: text },
    { name: 'labels', in: 'body', required: false, schema: { type: 'array', items: text } },
  ]);
});

test('public 3.0 operations have deterministic names and numeric exclusive bounds', () => {
  const doc = minimal();
  get(doc).parameters = [
    {
      name: 'size',
      in: 'query',
      schema: { type: 'integer', minimum: 0, exclusiveMinimum: true, default: 1 },
    },
  ];
  const { contract, issues } = normalize(doc);
  assert.deepEqual(issues, []);
  assert.deepEqual(contract.auth, { type: 'none' });
  assert.deepEqual(contract.operations[0].parameters[0].schema, { type: 'integer', exclusiveMinimum: 0 });
  assert.equal(contract.operations[0].id, 'getWidgets');
  assert.deepEqual(normalize(doc).contract, contract);
  for (const status of [undefined, {}]) {
    const missing = minimal();
    if (status) get(missing).responses[200].content = json(status);
    else delete get(missing).responses[200].content;
    const r = normalize(missing);
    assert.deepEqual(r.contract.operations[0].response, {});
    assert.equal(r.issues[0].code, 'RESPONSE_UNKNOWN');
  }
});

test('server and path mutations fail closed', () => {
  for (const url of [
    'http://example.test',
    'https://u@public.example.test',
    'https://svc.example.test/path#x',
    'https://127.0.0.1',
    'https://0x7f000001',
    'https://[::1]',
    'https://localhost',
    'https://service.internal',
    'https://test.local',
    'https://svc.example.test:444',
    'https://api.example.test/a/../b',
    'https://api.example.test/?a=x',
    'https://api.example.test/%2e/',
    'https://{region}.example.test',
    'https://api.example.test\\/foo',
  ])
    reject('SERVER_UNSUPPORTED', (d) => (d.servers[0].url = url));
  reject('SERVER_UNSUPPORTED', (d) => delete d.servers);
  reject('SERVER_UNSUPPORTED', (d) => d.servers.push({ url: 'https://other.example.test' }));
  reject('SERVER_UNSUPPORTED', (d, o) => (o.servers = [{ url: 'https://other.example.test' }]));
  for (const path of [
    '//elsewhere.test/',
    '/a?key=private-value',
    '/a#x',
    '/prefix/{unclosed',
    '/x/%2e',
    '/x/..',
    '/{{1}}',
    '/members/{id}:do',
  ])
    reject('PATH_UNSUPPORTED', (d) => (d.paths = { [path]: d.paths['/widgets'] }));
});

test('public and protected operations cannot silently inherit another authentication policy', () => {
  const auth = { type: 'apiKey', in: 'header', name: 'X-API-Key' };
  function configure(d, o, scheme = auth) {
    d.components = { securitySchemes: { provider: scheme } };
    o.security = [{ provider: [] }];
  }
  for (const scheme of [
    auth,
    { ...auth, in: 'query', name: 'access_token' },
    { type: 'http', scheme: 'Basic' },
  ]) {
    const d = minimal();
    configure(d, get(d), scheme);
    const r = normalize(d);
    assert.deepEqual(r.issues, []);
    assert.deepEqual(r.contract.auth, scheme.type === 'http' ? { type: 'basic' } : scheme);
  }
  reject('AUTH_UNKNOWN', (d, o) => {
    configure(d, o);
    delete o.security;
  });
  reject('AUTH_UNKNOWN', (d, o) => (o.security = [{ missing: [] }]));
  for (const scheme of [
    { type: 'oauth2' },
    { type: 'apiKey', in: 'cookie', name: 'sid' },
    { ...auth, name: 'Host' },
    { type: 'http', scheme: 'digest' },
  ])
    reject('AUTH_UNSUPPORTED', (d, o) => configure(d, o, scheme));
  for (const selection of [[{ provider: ['read'] }], [{ provider: [] }, {}], [{ provider: [], other: [] }]]) {
    reject('AUTH_UNSUPPORTED', (d, o) => {
      configure(d, o);
      o.security = selection;
    });
  }
  reject('AUTH_CONFLICT', (d, o) => {
    configure(d, o);
    d.security = o.security;
    o.security = [];
  });
  reject('AUTH_CONFLICT', (d, o) => {
    configure(d, o);
    d.paths['/public'] = { get: { ...o, security: [] } };
  });
});

test('unsafe field, scope, path and wire serialization mutations do not leak into inputs', () => {
  for (const name of [
    'Authorization',
    'Auth',
    'password',
    'secret_key',
    'x-api-key',
    'token',
    'host',
    'content-length',
    'cookie',
    'X-Forwarded-Host',
    '__proto__',
    'constructor',
    'prototype',
    'evil{{value}}',
  ])
    reject('PARAMETER_UNSUPPORTED', (d, o) => (o.parameters = [{ name, in: 'header', schema: text }]));
  reject('PARAMETER_UNSUPPORTED', (d, o) => (o.parameters = [account]));
  reject(
    'PARAMETER_UNSUPPORTED',
    (d, o) => (o.parameters = [{ name: 'region', in: 'query', schema: { type: 'array', items: text } }]),
  );
  reject(
    'PARAMETER_UNSUPPORTED',
    (d, o) => (o.parameters = [{ name: 'region', in: 'query', style: 'deepObject', schema: text }]),
  );
  reject(
    'PARAMETER_UNSUPPORTED',
    (d, o) =>
      (o.parameters = [
        { name: 'lang', in: 'query', schema: text },
        { name: 'Lang', in: 'header', schema: text },
      ]),
  );
  reject('PARAMETER_UNSUPPORTED', (d, o) => (d.paths = { '/items/{itemId}': { get: o } }));
  reject('BODY_UNSUPPORTED', (d, o) => (o.requestBody = { content: json({ type: 'object' }) }));
  reject(
    'SCHEMA_UNSUPPORTED',
    (d, o) => (o.responses[200].content = json({ type: 'object', properties: { api_key: text } })),
  );
  reject(
    'SCHEMA_UNSUPPORTED',
    (d, o) => (o.responses[200].content = json({ type: 'string', pattern: '(x+)+$' })),
  );
});

test('external, cyclic, missing and overriding refs are explicit gaps, no URI in diagnostic', () => {
  for (const $ref of [
    'https://remote.example.test/private-value',
    '#/components/schemas/missing',
    '#/constructor',
    '#/components/schemas/Loop',
  ]) {
    const doc = minimal();
    doc.components = { schemas: { Loop: { type: 'array', items: ref('schemas/Loop') } } };
    get(doc).responses[200].content = json({ $ref });
    const result = normalize(doc);
    assert.equal(result.issues[0].code, 'REF_UNSUPPORTED');
    assert.equal(result.contract.operations.length, 0);
    assert(!JSON.stringify(result).includes('private-value'));
  }
  reject('REF_UNSUPPORTED', (d, o) => {
    d.components = { schemas: { Text: text } };
    o.responses[200].content = json({ ...ref('schemas/Text'), type: 'number' });
  });
});

test('gaps remain attached to failed operations and prevent ambiguous routes', () => {
  for (const id of ['makeApiCall', 'arbitraryCall', 'constructor', 'bad-id'])
    reject('OPERATION_COLLISION', (d, o) => (o.operationId = id));
  reject('OPERATION_COLLISION', (d, o) => {
    o.operationId = 'getItem';
    d.paths['/other'] = { get: { ...o, operationId: 'GetItem' } };
  });
  reject('OPERATION_COLLISION', (d, o) => {
    d.paths = {
      '/a/{id}': { get: { ...o, parameters: [{ name: 'id', in: 'path', required: true, schema: text }] } },
      '/a/{name}': {
        get: { ...o, parameters: [{ name: 'name', in: 'path', required: true, schema: text }] },
      },
    };
  });
  reject('METHOD_UNSUPPORTED', (d, o) => (d.paths['/widgets'] = { trace: o }));
  reject('CALLBACK_UNSUPPORTED', (d, o) => (o.callbacks = {}));
  for (const responses of [
    { 204: {} },
    { '2XX': {} },
    { 200: { content: { 'text/html': {} } } },
    { 200: {}, 201: {} },
  ])
    reject('RESPONSE_UNSUPPORTED', (d, o) => (o.responses = responses));
  const doc = minimal();
  doc.webhooks = { example: {} };
  doc.paths['/manual'] = { post: { requestBody: { content: { 'multipart/form-data': {} } } } };
  const result = normalize(doc);
  assert.equal(result.contract.operations.length, 1);
  assert.deepEqual(
    result.issues.map((i) => i.code),
    ['CALLBACK_UNSUPPORTED', 'BODY_UNSUPPORTED'],
  );
});

test('unsafe documents, constrained schemas and unavailable external evidence return diagnostics', () => {
  for (const doc of [
    null,
    {},
    false,
    { openapi: '2.0' },
    { ...minimal(), paths: null },
    { ...minimal(), paths: {} },
  ]) {
    const r = normalize(doc);
    assert.equal(r.contract.operations.length, 0);
    assert.equal(r.issues[0].code, 'DOCUMENT_INVALID');
  }
  for (const s of [
    { type: 'object', properties: null },
    { type: 'array' },
    { type: 'integer', enum: ['1'] },
    { type: 'string', minLength: 5, maxLength: 2 },
    { oneOf: [text] },
  ])
    reject('SCHEMA_UNSUPPORTED', (d, o) => (o.responses[200].content = json(s)));
  const d = minimal();
  get(d).responses[200].content = json({ type: 'object' });
  assert.equal(normalize(d).issues[0].code, 'RESPONSE_UNKNOWN');
  reject('AUTH_UNKNOWN', (d) => (d.components = { securitySchemes: {} }));
});

test('Do not silently forward credentials in bodies, use unsupported optional body semantics or map multipart content', () => {
  for (const [code, body] of [
    [
      'SCHEMA_UNSUPPORTED',
      { required: true, content: json({ type: 'object', properties: { apiKey: text } }) },
    ],
    [
      'BODY_UNSUPPORTED',
      { content: json({ type: 'object', properties: { note: text }, required: ['note'] }) },
    ],
    ['BODY_UNSUPPORTED', { content: { 'multipart/form-data': { schema: { type: 'object' } } } }],
    ['BODY_UNSUPPORTED', { required: true, content: json({ type: 'object', additionalProperties: true }) }],
  ]) {
    reject(code, (d, o) => (d.paths['/widgets'] = { post: { ...o, requestBody: body } }));
  }
});

function writes() {
  const doc = minimal();
  const itemKey = { name: 'itemKey', in: 'path', required: true, schema: text };
  const item = {
    type: 'object',
    properties: { itemType: text, title: text, tags: { type: 'array', items: text } },
    required: ['itemType'],
  };
  const map = { type: 'object', additionalProperties: true };
  const report = { type: 'object', properties: { successful: map, failed: map } };
  doc.paths['/items'] = {
    post: {
      operationId: 'createItems',
      requestBody: {
        required: true,
        content: json({ type: 'array', items: item, minItems: 1, maxItems: 50 }),
      },
      responses: { 200: { description: 'Write report', content: json(report) } },
    },
  };
  doc.paths['/items/{itemKey}'] = {
    parameters: [itemKey],
    get: {
      operationId: 'getItem',
      responses: {
        200: {
          description: 'One item',
          content: json({ type: 'object', properties: { key: text, version: { type: 'integer' } } }),
        },
      },
    },
    patch: {
      operationId: 'updateItem',
      requestBody: { required: true, content: json({ type: 'object', properties: { key: text, title: text } }) },
      responses: { 204: { description: 'Updated' } },
    },
    delete: { operationId: 'deleteItem', responses: { 204: { description: 'Deleted' } } },
  };
  return doc;
}
const byId = (contract, id) => contract.operations.find((o) => o.id === id);

test('a required JSON array body becomes one whole-body input; optional or untyped arrays stay gaps', () => {
  const doc = writes();
  const { contract, issues } = normalize(doc, { fields: ['key'] });
  assert.deepEqual(issues, []);
  assert.deepEqual(byId(contract, 'createItems').parameters, [
    {
      name: 'body',
      in: 'body',
      required: true,
      root: true,
      schema: doc.paths['/items'].post.requestBody.content['application/json'].schema,
    },
  ]);
  const item = { type: 'object', properties: { title: text } };
  for (const body of [
    { content: json({ type: 'array', items: item }) },
    { required: true, content: json({ type: 'array', items: { type: 'object', additionalProperties: true } }) },
    { required: true, content: json({ type: 'array', items: { type: 'object', properties: {} } }) },
    { required: true, content: json({ type: 'array', items: { type: 'array', items: text } }) },
  ])
    reject('BODY_UNSUPPORTED', (d, o) => (d.paths['/widgets'] = { post: { ...o, requestBody: body } }));
  // A whole-body input cannot shadow, or be shadowed by, a parameter of the same name.
  reject('PARAMETER_UNSUPPORTED', (d, o) => {
    d.paths['/widgets'] = {
      post: {
        ...o,
        parameters: [{ name: 'body', in: 'query', schema: text }],
        requestBody: { required: true, content: json({ type: 'array', items: item }) },
      },
    };
  });
});

test('a documented 204 without content is an empty success; 205 or a 204 with content stay gaps', () => {
  const { contract, issues } = normalize(writes(), { fields: ['key'] });
  assert.deepEqual(issues, []);
  for (const id of ['updateItem', 'deleteItem']) {
    assert.equal(byId(contract, id).status, 204);
    assert.deepEqual(byId(contract, id).response, {});
  }
  for (const responses of [
    { 205: { description: 'Reset' } },
    { 204: { description: 'Deleted', content: json(text) } },
    { 204: { description: 'Deleted' }, 200: { description: 'Other', content: json(text) } },
  ])
    reject('RESPONSE_UNSUPPORTED', (d, o) => (d.paths['/widgets'] = { delete: { ...o, responses } }));
});

test('a reviewed `key` JSON field is accepted in bodies and responses, never as a query, header or path name', () => {
  const blocked = normalize(writes());
  assert.deepEqual(
    blocked.issues.map((i) => [i.code, i.location]),
    [
      ['SCHEMA_UNSUPPORTED', '#/paths/~1items~1{itemKey}/get'],
      ['SCHEMA_UNSUPPORTED', '#/paths/~1items~1{itemKey}/patch'],
    ],
  );
  const { contract } = normalize(writes(), { fields: ['key'] });
  assert.deepEqual(Object.keys(byId(contract, 'getItem').response.properties), ['key', 'version']);
  assert.deepEqual(
    byId(contract, 'updateItem').parameters.map((p) => [p.name, p.in]),
    [['itemKey', 'path'], ['key', 'body'], ['title', 'body']],
  );
  for (const where of ['query', 'header']) {
    const doc = minimal();
    get(doc).parameters = [{ name: 'key', in: where, schema: text }];
    const result = normalize(doc, { fields: ['key'] });
    assert.equal(result.issues[0].code, 'PARAMETER_UNSUPPORTED');
  }
  const doc = minimal();
  get(doc).responses[200].content = json({ type: 'object', properties: { apiKey: text } });
  assert.equal(normalize(doc, { fields: ['key'] }).issues[0].code, 'SCHEMA_UNSUPPORTED');
  for (const fields of [['apiKey'], ['token'], ['password'], 'key', [1]])
    assert.throws(() => normalize(minimal(), { fields }), /POLICY_FIELD/);
});
