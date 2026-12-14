import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferRequests } from '../scripts/imperative.mjs';
import { normalize } from '../scripts/openapi.mjs';

const pkg = { name: 'n8n-nodes-synthetic', version: '1.2.3', n8n: { nodes: ['./dist/Item.node.js'] } };
const infer = (source, other = {}, manifest = pkg) =>
  inferRequests(
    new Map(
      Object.entries({
        'dist/Item.node.js': source,
        ...other,
      }).map(([k, v]) => [k, Buffer.from(v)]),
    ),
    manifest,
  );
const entry = (body) => 'class Item { async execute(){' + body + '}}';
const call = (opts) => 'await this.helpers.httpRequestWithAuthentication.call(this, "sample", ' + opts + ');';
const rejected = (source, other) => {
  const r = infer(source, other);
  assert.equal(r.document, null);
  assert(r.issues.some((f) => f.code === 'IMPERATIVE_REVIEW'));
  return r.issues;
};

test('draws disabled candidates from the declared execute method, not comments, selectors, credentials or samples', () => {
  const source = `
 throw Error('Package must never run');
 class Item {
   description = {properties:[
     {name:'includeDraft',type:'boolean',required:false},
     {name:'label',type:'string',required:true}
   ]};
   async loadOptions(){return this.helpers.httpRequest({url:'https://other.example.test/ignored',method:'GET'});}
   async execute(){
     const base='https://ledger.example.test/v2';
     const itemId=this.getNodeParameter('itemId',i);
     // this.helpers.request({method:'GET',url:'https://elsewhere.example.test/no'})
     const include=this.getNodeParameter('includeDraft',i);
     const label=this.getNodeParameter('label',i);
     await this.helpers.httpRequestWithAuthentication.call(this,'provider',{
       method:'GET',url:\`\${base}/items/\${encodeURIComponent(itemId)}\`,qs:{include_draft:include}
     });
     await this.helpers.request({method:'POST',uri:base+'/items',body:{label}});
   }
 }`;
  const r = infer(source, {
    'dist/unrelated.js': entry(call("{method:'POST',url:'https://unrelated.example.test/'}")),
  });
  assert.deepEqual(r.document.servers, [{ url: 'https://ledger.example.test' }]);
  assert.equal(r.document.security, undefined);
  assert.equal(r.document.components, undefined);
  assert.deepEqual(Object.keys(r.document.paths), ['/v2/items/{itemId}', '/v2/items']);
  const op = r.document.paths['/v2/items/{itemId}'].get;
  assert.equal(op.parameters[0].in, 'path');
  assert.equal(op.parameters[0].required, true);
  assert.deepEqual(op.parameters[1], {
    name: 'include_draft',
    in: 'query',
    required: false,
    schema: { type: 'boolean' },
  });
  assert.match(op['x-request-source'], /^dist\/Item\.node\.js:\d+$/);
  assert.equal(
    r.document.paths['/v2/items'].post.requestBody.content['application/json'].schema.properties.label.type,
    'string',
  );
  for (const code of [
    'IMPERATIVE_REVIEW',
    'NPM_AUTH_UNKNOWN',
    'NPM_RESPONSE_UNKNOWN',
    'IMPERATIVE_PAYLOAD_REVIEW',
  ])
    assert(r.issues.some((i) => i.code === code));
  assert.equal(normalize(r.document).contract.operations.length, 2);
  assert.deepEqual(infer(source).document, r.document);
});

test('resolves local CommonJS helper parameters and constant origins with a separate caller location', () => {
  const source = `const api_1=require('./helpers');
 class Item {
   async execute(){
     const id=this.getNodeParameter('recordId',i);
     const fetchRecord=async (method,path)=>api_1.doRequest.call(this,method,path);
     await fetchRecord('GET',\`/records/\${id}\`);
     await (0,api_1.doRequest)('POST','/records');
   }
 }`;
  const f = {
    'dist/helpers.js': `exports.doRequest=doRequest;
   const settings=require('../settings');
   async function doRequest(method,path){
     const opts={method,url:settings.API+path};
     return this.helpers.httpRequestWithAuthentication.call(this,'provider',opts);
   }`,
    'settings.js': `exports.API = void 0; exports.API = 'https://records.example.test/v3';`,
  };
  const r = infer(source, f);
  assert.deepEqual(Object.keys(r.document.paths), ['/v3/records/{recordId}', '/v3/records']);
  const op = r.document.paths['/v3/records/{recordId}'].get;
  assert.match(op['x-caller-source'], /^dist\/Item\.node\.js:/);
  assert.match(op['x-request-source'], /^dist\/helpers\.js:/);
  rejected(source, { ...f, 'settings.js': 'exports.API = process.env.BASE;' });
  rejected(source.replace('./helpers', '../../helpers'), f);
});

test('supports the request-object helper form and honors block shadows', () => {
  const r = infer(
    entry(`
 const issueRequest=async (request)=>this.helpers.httpRequest.call(this,request);
 const base='https://one.example.test/api';
 { const base='https://one.example.test/v2'; await issueRequest({method:'GET',baseURL:base,url:'/a'}); }
 await issueRequest({method:'PATCH',url:base+'/a',body:this.getNodeParameter('payload',i)});
 `),
  );
  assert.deepEqual(Object.keys(r.document.paths), ['/v2/a', '/api/a']);
  assert.equal(r.document.paths['/api/a'].patch.requestBody, undefined);
});

test('refuses guessed authorities, dynamic methods, path escapes, ambiguous option reassignment and hidden credentials', () => {
  const base = "const root='https://sample.example.test/v1';";
  for (const options of [
    "{ method:'POST',url:this.getNodeParameter('url', i) }",
    "{ method:'POST',url:root+'/oauth/token' }",
    "{ method:'GET',url:root+'/foo?api_key=never-emit' }",
    "{ method:'GET',url:root+'/x/'+this.getNodeParameter('token',i) }",
    "{ method:'GET',url:root+'/x/'+this.getNodeParameter('endpoint',i) }",
    "{ method:'GET',url:root+'/x/'+credentials.secret }",
    "{ method:'GET',url:root+'/x/'+compute() }",
    "{ method:'GET',url:root+'/../x' }",
    "{ method:'GET',url:'http://example.test/no' }",
    "{ method:'GET',url:'https://127.0.0.1/priv' }",
    "{ method:'GET',url:'https://service.internal/priv' }",
    "{ method:'GET',url:'https://tenant.'+this.getNodeParameter('host',i)+'/foo' }",
    "{ method:'GET',url:'/relative' }",
    "{ method:'GET',url:root+'/items',...opts }",
    "{ method:'GET',url:root+'/items',method:'POST' }",
    "{ method:enabled?'POST':'GET',url:root+'/items' }",
    "{ method:'PATCH',[name]:root+'/items' }",
    "{url:root+'/items' }",
  ]) {
    const issues = rejected(entry(base + call(options)));
    assert(!JSON.stringify(issues).includes('never-emit'));
    assert(issues.some((i) => i.code === 'IMPERATIVE_DYNAMIC'));
  }
  for (const change of [
    'opts.method = compute();',
    "opts.url += '/mutated';",
    "opts[part] = 'later';",
    'Object.assign(opts,data);',
    'delete opts.url;',
    'const second=opts;second.url=other;',
  ])
    rejected(entry(base + "const opts={method:'GET',url:root+'/items'};" + change + call('opts')));
});

test('conflicting origins and templated routes do not coalesce into an arbitrary transport', () => {
  const x = call("{method:'GET',url:'https://a.example.test/items'}");
  const y = call("{method:'GET',url:'https://b.example.test/items'}");
  const result = rejected(entry(x + y));
  assert(result.some((i) => i.code === 'IMPERATIVE_CONFLICT'));
  const route = (name) =>
    call("{method:'GET',url:'https://a.example.test/items/'+this.getNodeParameter('" + name + "',i)}");
  assert(rejected(entry(route('kindId') + route('otherId'))).some((i) => i.code === 'IMPERATIVE_CONFLICT'));
  const r = infer(entry(x + x));
  assert.equal(normalize(r.document).contract.operations.length, 1);
});

test('trigger-only entry points, unknown helpers and unreferenced request-shaped objects cannot invent an operation', () => {
  rejected("const sample={method:'GET',url:'https://api.example.test/items'};");
  rejected(entry("await maybeRequest('GET','https://api.example.test/not-a-proof');"));
  const src = entry(call("{method:'GET',url:'https://example.test/inboxes'}"));
  assert.equal(
    infer(
      src,
      { 'dist/InboxTrigger.node.js': src },
      { ...pkg, n8n: { nodes: ['dist/InboxTrigger.node.js'] } },
    ).document,
    null,
  );
});
