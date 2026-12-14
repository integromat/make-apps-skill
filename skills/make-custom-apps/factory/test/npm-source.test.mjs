import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile, cp, truncate, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPackage } from '../scripts/npm-source.mjs';
import { normalize } from '../scripts/openapi.mjs';

const fixture = fileURLToPath(new URL('./packages', import.meta.url));
async function sandbox(t, dir) {
  const temp = await mkdtemp(join(tmpdir(), 'make-package-'));
  t.after(() => rm(temp, { force: true, recursive: true }));
  if (dir) await cp(join(fixture, dir), temp, { recursive: true });
  else await writeFile(join(temp, 'package.json'), JSON.stringify({ name: 'sample', version: '1.0.0' }));
  return temp;
}
const file = async (dir, name, contents) => {
  const path = join(dir, name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
};
const has = (result, code) => result.issues.some((entry) => entry.code === code);

test('n8n declarative operations, auth and types survive normalization', async () => {
  const result = await readPackage(join(fixture, 'n8n'));
  assert.equal(result.inventory.kind, 'n8n');
  assert.equal(result.inventory.nodes, 1);
  assert.equal(result.inventory.credentials, 1);
  assert.equal(result.inventory.operations, 2);
  assert(has(result, 'NPM_RESPONSE_UNKNOWN'));
  assert(!has(result, 'NPM_AUTH_UNKNOWN'));
  const { contract } = normalize(result.document);
  assert.deepEqual(contract.auth, { type: 'bearer' });
  assert.equal(contract.baseUrl, 'https://ledger.example.test/v1');
  const [get, post] = contract.operations;
  assert.equal(get.id, 'getRecord');
  assert.equal(get.path, '/records/{id}');
  assert.deepEqual(
    get.parameters.map((p) => [p.name, p.in, p.required, p.schema.type]),
    [
      ['detail', 'query', true, 'boolean'],
      ['id', 'path', true, 'string'],
    ],
  );
  assert.equal(post.method, 'POST');
  assert.deepEqual(
    post.parameters.map((p) => [p.name, p.in, p.required, p.schema.type]),
    [
      ['name', 'body', true, 'string'],
      ['active', 'body', true, 'boolean'],
      ['count', 'body', true, 'number'],
    ],
  );
  assert(!JSON.stringify(result).includes('$credentials'));
});
test('SDK reads direct fetch templates, JSDoc and JSON bodies with an explicit auth gap', async () => {
  const pkg = await readPackage(join(fixture, 'sdk'));
  assert.equal(pkg.inventory.name, '@fixture/widgets');
  assert.equal(pkg.inventory.kind, 'sdk');
  assert(has(pkg, 'NPM_AUTH_UNKNOWN'));
  assert(has(pkg, 'NPM_RESPONSE_UNKNOWN'));
  assert.equal(pkg.document.security, undefined);
  const { contract } = normalize(pkg.document);
  assert.equal(contract.baseUrl, 'https://widgets.example.test');
  assert.deepEqual(
    contract.operations.map((o) => [o.id, o.method, o.path]),
    [
      ['getWidget', 'GET', '/v1/widgets/{id}'],
      ['createWidget', 'POST', '/v1/widgets'],
    ],
  );
  assert.deepEqual(
    contract.operations[0].parameters.map((p) => [p.name, p.in, p.schema.type]),
    [
      ['limit', 'query', 'number'],
      ['id', 'path', 'string'],
    ],
  );
  assert.deepEqual(
    contract.operations[1].parameters.map((p) => p.schema.type),
    ['string', 'boolean', 'number'],
  );
});
test('a pinned source digest covers js changes, and importing or installing the package would fail', async (t) => {
  const dir = await sandbox(t, 'sdk');
  const marker = join(dir, 'ran');
  const manifest = JSON.parse(await readFile(join(dir, 'package.json')));
  manifest.scripts = { postinstall: 'exit 92' };
  await file(dir, 'package.json', JSON.stringify(manifest));
  const src = await readFile(join(dir, 'index.mjs'), 'utf8');
  await file(
    dir,
    'index.mjs',
    "import fs from 'node:fs'; fs.writeFileSync(" +
      JSON.stringify(marker) +
      ",'ran');throw new Error('never run');\n" +
      src,
  );
  const result = await readPackage(dir);
  await assert.rejects(access(marker), { code: 'ENOENT' });
  assert.equal(result.inventory.operations, 2);
  assert.match(result.digest, /^[0-9a-f]{64}$/);
  assert.equal((await readPackage(dir)).digest, result.digest);
  await file(dir, 'index.mjs', src);
  assert.notEqual((await readPackage(dir)).digest, result.digest);
});

test('exported TypeScript arrow function uses a bearer argument but does not expose it as an input', async (t) => {
  const dir = await sandbox(t);
  await file(
    dir,
    'index.ts',
    'export const getItem = (token: string, id: string) => fetch(`https://api.example.test/items/${encodeURIComponent(id)}`, {headers:{Authorization:`Bearer ${token}`}})',
  );
  const r = await readPackage(dir);
  assert(!has(r, 'NPM_AUTH_UNKNOWN'));
  const { contract } = normalize(r.document);
  assert.deepEqual(contract.auth, { type: 'bearer' });
  assert.deepEqual(
    contract.operations[0].parameters.map((p) => p.name),
    ['id'],
  );
});
test('generic SDK gaps are visible. Dynamic hosts, extra methods, raw credentials and secrets never become routes', async (t) => {
  const dir = await sandbox(t);
  for (const src of [
    'export function read(url){return fetch(url)}',
    'export function read(host){return fetch(`https://${host}/items`)}',
    'export function read(){return fetch("https://api.example.test/users?key=DO_NOT_SHARE")}',
    'export function read(){return fetch("https://api.example.test/users",{headers:{authorization:"Bearer DO_NOT_SHARE"}})}',
    'export function read(){return fetch("https://api.example.test/users",{method:"TRACE"})}',
    'export function read(){return fetch("https://api.example.test/users",{method:"POST",body:JSON.stringify({token:"DO_NOT_SHARE"})})}',
    'exports.fetchAll = async function(){await fetch("https://api.example.test/start");return fetch("https://api.example.test/results")}',
    'export function read(){return fetch("http://api.example.test/users")}',
    'export function read(){return fetch("https://api.example.test/../users")}',
  ]) {
    await file(dir, 'index.js', src);
    const r = await readPackage(dir);
    assert.equal(r.document, null);
    assert(has(r, 'NPM_SDK_DYNAMIC'));
    assert(!JSON.stringify(r).includes('DO_NOT_SHARE'));
  }
});
test('ESM/CJS choices, duplicate paths and origins are never merged silently', async (t) => {
  const dir = await sandbox(t);
  await file(
    dir,
    'index.js',
    [
      'exports.first = function(){return fetch("https://api.example.test/users")}',
      'exports.second = function(){return fetch("https://other.example.test/users")}',
      'exports.third = function(){return fetch("https://api.example.test/users")}',
    ].join('\n'),
  );
  const r = await readPackage(dir);
  assert.equal(r.inventory.operations, 1);
  assert.equal(r.issues.filter((i) => i.code === 'NPM_SDK_DYNAMIC').length, 2);
  assert.equal(r.document.paths['/users'].get.operationId, 'first');
});
test('compiled n8n constructor with credential host default and output transformation keeps the latter blocked', async (t) => {
  const dir = await sandbox(t, 'n8n');
  await file(
    dir,
    'LedgerApi.credentials.mjs',
    `class LedgerApi {
    constructor(){
      this.name='ledgerApi';
      this.properties=[{name:'baseUrl',default:'https://ledger.example.test'}, {name:'apiKey',default:''}];
      this.authenticate={type:'generic',properties:{headers:{Authorization:'={{"Bearer " + $credentials.apiKey}}'}}};
      this.test={request:{url:'/potentially-expensive-probe'}};
    }
  }`,
  );
  await file(
    dir,
    'Ledger.node.mjs',
    `class Ledger {
    constructor(){
      this.description={
        credentials:[{name:'ledgerApi',required:true}],
        requestDefaults:{baseURL:'={{$credentials.baseUrl}}'},
        properties:[
          {name:'operation',type:'options',displayOptions:{show:{resource:['company']}},options:[
            {value:'companyDetails',routing:{request:{method:'GET', url:'={{"/v1/company/" + encodeURIComponent($parameter["companyId"])}}'}}},
            {value:'search',routing:{request:{method:'GET',url:'/v1/search'},output:{postReceive:[{type:'rootProperty'}]}}}
          ]},
          {name:'companyId',type:'string',required:true,displayOptions:{show:{operation:['companyDetails'],resource:['company']}}},
        ]
      };
    }
  }`,
  );
  const result = await readPackage(dir);
  assert.equal(result.inventory.operations, 1);
  assert.equal(result.document.servers[0].url, 'https://ledger.example.test');
  assert.equal(result.document.paths['/v1/company/{companyId}'].get.operationId, 'companyDetails');
  assert.equal(result.document.components.securitySchemes.provider.scheme, 'bearer');
  assert(has(result, 'NPM_DYNAMIC_ORIGIN'));
  assert(has(result, 'NPM_DYNAMIC_ROUTING'));
  assert(!JSON.stringify(result).includes('potentially-expensive'));
});
test('credential metadata and per-operation query/body expressions map to matching wire fields', async (t) => {
  const dir = await sandbox(t, 'n8n');
  await file(
    dir,
    'LedgerApi.credentials.mjs',
    `export class LedgerApi {
    name='ledgerApi';
    properties=[{name:'apiKey',default:''}];
    authenticate={type:'generic',properties:{headers:{'X-API-Key':'={{$credentials.apiKey}}'}}};
  }`,
  );
  await file(
    dir,
    'Ledger.node.mjs',
    `const props=[{name:'pageSize',type:'number',typeOptions:{numberPrecision:0}},{name:'enabled',type:'boolean',required:true}];
    export class Ledger {description={
      credentials:[{name:'ledgerApi',required:true}],
      requestDefaults:{baseURL:'https://ledger.example.test'},
      properties:[{name:'operation',type:'options',options:[{value:'search',routing:{request:{
        method:'POST',url:'/search',qs:{limit:'={{$parameter.pageSize}}'},body:{active:'={{$parameter["enabled"]}}'}
      }}}]}, ...props]
    }}`,
  );
  const r = await readPackage(dir);
  const { contract } = normalize(r.document);
  assert.deepEqual(contract.auth, { type: 'apiKey', in: 'header', name: 'X-API-Key' });
  assert.deepEqual(
    contract.operations[0].parameters.map((p) => [p.name, p.in, p.required, p.schema.type]),
    [
      ['limit', 'query', false, 'integer'],
      ['active', 'body', true, 'boolean'],
    ],
  );
});
test('ambiguous auth, imperative code and event nodes cannot qualify silently', async (t) => {
  const dir = await sandbox(t, 'n8n');
  await file(
    dir,
    'LedgerApi.credentials.mjs',
    'export class LedgerApi {name="ledgerApi";authenticate=dynamic();}',
  );
  const partial = await readPackage(dir);
  assert(has(partial, 'NPM_AUTH_UNKNOWN'));
  assert(has(partial, 'NPM_CREDENTIAL_DYNAMIC'));
  await file(
    dir,
    'Ledger.node.mjs',
    'export class Ledger {description={group:["trigger"]};async webhook(){}}',
  );
  const trigger = await readPackage(dir);
  assert.equal(trigger.document, null);
  assert(has(trigger, 'NPM_TRIGGER'));
  await file(dir, 'Ledger.node.mjs', 'export class Ledger {description=makeDescription();async execute(){}}');
  const imperative = await readPackage(dir);
  assert.equal(imperative.document, null);
  assert(has(imperative, 'NPM_DYNAMIC_NODE'));
});
test('bundled OpenAPI JSON and YAML are preferred over SDK source, with ambiguous or unsafe specs rejected', async (t) => {
  const dir = await sandbox(t, 'sdk');
  const doc = {
    openapi: '3.0.3',
    info: { title: 'An API', version: '1.0.0' },
    servers: [{ url: 'https://example.test' }],
    paths: { '/ping': { get: { responses: { 200: { description: 'OK' } } } } },
  };
  await file(dir, 'docs/openapi.json', JSON.stringify(doc));
  const result = await readPackage(dir);
  assert.deepEqual(result.document, doc);
  assert.equal(result.inventory.kind, 'openapi');
  await file(dir, 'openapi.yaml', 'openapi: 3.1.0\ninfo: { title: Demo, version: 1.0.0 }\npaths: {}');
  assert.equal((await readPackage(dir)).document, null);
  await rm(join(dir, 'docs/openapi.json'));
  assert.equal((await readPackage(dir)).document.openapi, '3.1.0');
  for (const malformed of [
    'openapi: 3.1.0\npaths: &x {}\ncopy: *x',
    'openapi: 3.1.0\npaths: {}\nsecret: DO_NOT_SHARE',
    'openapi: 3.1.0\npaths: {"/test": {$ref: "https://api.example.test/path"}}',
    'openapi: 3.1.0\npaths: {}\n__proto__: {}',
  ]) {
    await file(dir, 'openapi.yaml', malformed);
    const r = await readPackage(dir);
    assert.equal(r.document, null);
    assert(!JSON.stringify(r).includes('DO_NOT_SHARE'));
  }
});

test('unpacked sources reject traversal, symlinks, oversized files and failed discovery', async (t) => {
  const dir = await sandbox(t);
  const none = await readPackage(dir);
  assert.equal(none.document, null);
  assert(none.issues.length);
  await file(
    dir,
    'package.json',
    JSON.stringify({ name: 'sample', version: '1.0.0', main: '../outside.js' }),
  );
  assert.equal((await readPackage(dir)).document, null);
  await symlink('package.json', join(dir, 'alias.js'));
  assert.equal((await readPackage(dir)).digest, null);
  await rm(join(dir, 'alias.js'));
  await file(dir, 'big.js', '');
  await truncate(join(dir, 'big.js'), 8 * 1024 * 1024 + 1);
  assert.equal((await readPackage(dir)).digest, null);
});

test('ambiguous package and document keys block parsing', async (t) => {
  const dir = await sandbox(t);
  await file(dir, 'openapi.json', '{"openapi":"3.1.0","paths":{},"paths":{}}');
  assert.equal((await readPackage(dir)).document, null);
  await file(dir, 'package.json', '{"name":"sample","name":"other","version":"1.0.0"}');
  const result = await readPackage(dir);
  assert.equal(result.inventory.name, '');
  assert(has(result, 'NPM_UNSUPPORTED'));
});
test('a custom transport or a credential reused in the path is not a plain SDK request', async (t) => {
  const dir = await sandbox(t);
  await file(
    dir,
    'index.js',
    'const fetch = makeClient(); export function getItem(){return fetch("https://example.test/items")}',
  );
  assert.equal((await readPackage(dir)).document, null);
  await file(
    dir,
    'index.js',
    'export function read(auth){return fetch(`https://example.test/items/${auth}`,{headers:{"X-API-Key":auth}})}',
  );
  assert.equal((await readPackage(dir)).document, null);
});
