import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectEvidence } from '../scripts/inventory.mjs';

const file = 'dist/nodes/Lists/Lists.node.js';
function inventory(source, extras = []) {
  return collectEvidence(new Map([[file, Buffer.from(source)], ...extras]), { n8n: { nodes: [file] } });
}
test('imperative n8n nodes yield navigation hints for the reviewer, including branches and page handling', () => {
  const src = `class Lists {
    description = {
      credentials: [{name:'listsApi'}],
      properties: [
        {name:'resource',type:'options',options:[{value:'inbox'}]},
        {name:'operation',type:'options',displayOptions:{show:{resource:['inbox']}},options:[{value:'list'},{value:'get'}]}
      ],
    };
    async execute() {
      const resource = this.getNodeParameter("resource", 0);
      const operation = this.getNodeParameter("operation", 0);
      if (resource === 'inbox') {
        if (operation === 'list') {
          const result = await this.helpers.httpRequestWithAuthentication.call(this, 'listsApi', {
            method:'GET', url:\`\${baseUrl}/inboxes/\${inboxId}/messages\`, qs:{limit:100,token:auth},
          });
          pageToken=result.next_page_token;
          return this.helpers.returnJsonArray(result.items);
        } else if (operation === 'get') {
          return await apiRequest.call(this, 'GET', \`/inboxes/\${id}\`);
        }
      }
    }
  }`;
  const r = inventory(src);
  assert.equal(r.kind, 'source-hints');
  assert.equal(r.counts.operations, 2);
  assert.deepEqual(r.resources, [{ at: file + ':5', value: 'inbox' }]);
  assert.deepEqual(
    r.operations.map((o) => [o.value, o.resource]),
    [
      ['list', 'inbox'],
      ['get', 'inbox'],
    ],
  );
  assert(
    r.requests.some(
      (req) =>
        req.at === file + ':14' &&
        req.operation === 'list' &&
        req.resource === 'inbox' &&
        req.method === 'GET' &&
        req.path === '/inboxes/{inboxId}/messages' &&
        req.query.join(',') === 'limit',
    ),
  );
  assert(
    r.requests.some((req) => req.operation === 'get' && req.path === '/inboxes/{id}' && req.method === 'GET'),
  );
  assert(r.pagination.some((p) => p.kind === 'nextpagetoken' && p.operation === 'list'));
  assert(r.transforms.some((p) => p.kind === 'returnjsonarray' && p.resource === 'inbox'));
  assert(r.credentials.some((p) => p.kind === 'credentials'));
  for (const key of ['contract', 'paths', 'authorized', 'verified', 'document'])
    assert(!Object.hasOwn(r, key));
});
test('switch case, generated route table, SDK requests and transforms are located without guessing auth', () => {
  const r = inventory(`switch(operation){
   case 'getTag': return client.get(\`https://api.example.test/tags/\${encodeURIComponent(id)}?secret=DO_NOT_SHARE\`);
   case 'findTag': return fetch('https://api.example.test/search', {method:'POST', body:JSON.stringify(input)});
  }
  const ops={'mail.find':{path:'/api/v1/mail/find',params:{limit:'limit'}}};
  function convert(response){return JSON.parse(response.text())}`);
  assert(r.requests.some((q) => q.operation === 'getTag' && q.method === 'GET' && q.path === '/tags/{id}'));
  assert(r.requests.some((q) => q.operation === 'findTag' && q.method === 'POST' && q.path === '/search'));
  assert(r.requests.some((q) => q.operation === 'mail.find' && q.path === '/api/v1/mail/find' && !q.method));
  assert(r.transforms.some((h) => h.kind === 'json-parse'));
  assert(!JSON.stringify(r).includes('DO_NOT_SHARE'));
});
test('n8n credential, OAuth scope, test and trigger locations never include raw values', () => {
  const r = inventory(`class X{async webhook(){} poll(){} }`, [
    [
      'Api.credentials.js',
      Buffer.from(`class Cred{
      authenticate={type:'generic',properties:{headers:{Authorization:'Bearer DO_NOT_SHARE'}}};
      scope='DO_NOT_SHARE';
      test={request:{url:'/checks',method:'GET',qs:{secret:'DO_NOT_SHARE'}}};
    }`),
    ],
    ['ListsTrigger.node.js', Buffer.from('class ListsTrigger{webhookMethods={}}')],
  ]);
  assert(r.credentials.some((h) => h.kind === 'authorization'));
  assert(r.credentials.some((h) => h.kind === 'scope'));
  assert(r.credentials.some((h) => h.kind === 'validation'));
  assert(r.requests.some((h) => h.via === 'validation' && h.method === 'GET' && !h.path && !h.query));
  assert(r.triggers.some((h) => h.kind === 'poll'));
  assert(r.triggers.some((h) => h.kind === 'trigger-entry'));
  assert(!JSON.stringify(r).includes('DO_NOT_SHARE'));
});
test('untrusted URLs, expressions, literal personal identifiers and file paths are filtered', () => {
  const unsafe = inventory(
    `
    fetch('https://user:DO_NOT_SHARE@api.example.test/path');
    fetch('/items/../DO_NOT_SHARE');
    fetch('/items/123456789');
    fetch('/items/DO_NOT_SHARE');
    fetch('/items/?api_key=DO_NOT_SHARE');
    fetch(\`https://api.example.test/items/\${lookup("DO_NOT_SHARE")}\`);
    fetch('/items/token/lowercasesecret');
    fetch('https://example.test/items/employee@example.test');
    const config={method:'POST',body:{password:'DO_NOT_SHARE',name:'employee@example.test'}};
  `,
    [['../DO_NOT_SHARE.js', Buffer.from('fetch("/unsafe")')]],
  );
  const out = JSON.stringify(unsafe);
  assert.doesNotMatch(
    out,
    /DO_NOT_SHARE|lowercasesecret|123456789|employee|example\.test|lookup|unsafe|@|password/,
  );
  assert.equal(unsafe.skippedFiles, 1);
});
test('scan order is deterministic, bounded and transparent about parse errors and truncated examples', () => {
  const fileA = ['a.js', Buffer.from('const broken={;')];
  const fileB = [
    'b.js',
    Buffer.from(Array.from({ length: 300 }, (_, i) => 'fetch("/items/x' + i + '")').join(';\n')),
  ];
  const e = collectEvidence(new Map([fileA, fileB]), {});
  assert.deepEqual(e, collectEvidence(new Map([fileB, fileA]), {}));
  assert.equal(e.parseErrors, 1);
  assert.equal(e.counts.requests, 300);
  assert(e.truncated && e.requests.length > 0 && e.requests.length < 300);
  assert(e.requests.every((x) => !Object.hasOwn(x, 'method')));
});
