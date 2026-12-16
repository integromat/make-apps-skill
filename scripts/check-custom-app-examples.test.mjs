import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkEndpointModule } from './check-custom-app-examples.mjs';

const checker = fileURLToPath(new URL('./check-custom-app-examples.mjs', import.meta.url));
const examples = fileURLToPath(new URL('../skills/make-custom-apps/examples/', import.meta.url));
// Guides link the canonical references (../../../references/...) relative to the examples tree,
// so a faithful copy must carry the references directory next to examples/ instead of skipping link checks.
const references = fileURLToPath(new URL('../skills/make-custom-apps/references/', import.meta.url));

function run(root) {
  return spawnSync(process.execPath, [checker, ...(root ? ['--examples-root', root] : [])], {
    cwd: tmpdir(), encoding: 'utf8', timeout: 30000,
  });
}

function withCopy(fn) {
  const temp = mkdtempSync(join(tmpdir(), 'make-custom-app-examples-'));
  const copy = join(temp, 'copied-plugin', 'skills', 'make-custom-apps', 'examples');
  try {
    cpSync(examples, copy, { recursive: true });
    cpSync(references, join(temp, 'copied-plugin', 'skills', 'make-custom-apps', 'references'), { recursive: true });
    return fn(copy);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function changeJson(root, file, mutate) {
  const path = join(root, file);
  const value = JSON.parse(readFileSync(path, 'utf8'));
  mutate(value);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

test('uses the dedicated repository canonical examples as regression fixtures', () => {
  assert.equal(examples, fileURLToPath(new URL('../skills/make-custom-apps/examples/', import.meta.url)));
});

test('checks shipped JSON and runs the actual helper tests from another working directory', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /JSON files/);
  assert.match(result.stdout, /preserves supported scalar values/);
  assert.match(result.stdout, /Offline static\/unit only/);
  assert.match(result.stdout, /no Make\/provider runtime/);
});

test('rejects page + 1 regressions in either one-based example', () => {
  for (const example of ['github-search', 'github-polling']) {
    withCopy((root) => {
      changeJson(root, `app-examples/${example}/api.imljson`, (value) => {
        value.pagination.qs.page = '{{pagination.page + 1}}';
      });
      const result = run(root);
      assert.equal(result.status, 1, `${example}: ${result.stdout}`);
      assert.match(result.stderr, /pagination.page.*without.*1|one-based page/);
    });
  }
});

test('rejects malformed JSON rather than reporting a parse-only success', () => {
  withCopy((root) => {
    writeFileSync(join(root, 'app-examples/github-search/expect.imljson'), '{ // not JSON\n');
    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid JSON.*expect.imljson/);
  });
});

test('rejects a missing component dependency', () => {
  withCopy((root) => {
    rmSync(join(root, 'app-examples/github-webhook/connection/api.imljson'));
    const result = run(root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /Missing required component.*connection\/api.imljson/);
  });
});

test('requires each focused example under app-examples, not its pre-move location', () => {
  for (const example of ['github-search', 'github-polling', 'github-webhook', 'dropbox-oauth']) {
    withCopy((root) => {
      renameSync(join(root, 'app-examples', example), join(root, example));
      const result = run(root);
      assert.equal(result.status, 1, `${example}: ${result.stdout}`);
      assert.match(result.stderr, new RegExp(`Missing required component app-examples/${example}`));
    });
  }
});

test('requires the app-examples index', () => {
  withCopy((root) => {
    rmSync(join(root, 'app-examples/README.md'));
    const result = run(root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /Missing required component app-examples\/README.md/);
  });
});

test('rejects an invalid README component link', () => {
  withCopy((root) => {
    const path = join(root, 'app-examples/github-webhook/README.md');
    writeFileSync(path, readFileSync(path, 'utf8').replace('(webhook/api.imljson)', '(webhook/missing.imljson)'));
    const result = run(root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /Broken local link.*missing.imljson/);
  });
});

test('a falsy-handling mutation fails the actual copied helper tests', () => {
  withCopy((root) => {
    const path = join(root, 'custom-iml/defaultIfNull.js');
    const original = readFileSync(path, 'utf8');
    const mutated = original.replace('value === null || value === undefined ? fallback : value', 'value || fallback');
    assert.notEqual(mutated, original, 'Mutation must alter the implementation');
    writeFileSync(path, mutated);
    const result = run(root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /Helper unit tests failed/);
    assert.match(result.stderr, /preserve 0/);
  });
});

for (const [label, file, mutate, message] of [
  ['undeclared input', 'app-examples/github-search/api.imljson', (v) => { v.qs.q = '{{parameters.missingQuery}}'; }, /Undeclared input.*missingQuery/],
  ['output schema drift', 'app-examples/github-search/interface.imljson', (v) => { v[0].name = 'wrongId'; }, /Projection\/Interface mismatch/],
  ['mistyped sample', 'app-examples/github-search/samples.imljson', (v) => { v.archived = 'false'; }, /Sample type.*archived/],
  ['missing helper dependency', 'custom-iml/output.imljson', (v) => { v.count = '{{missingHelper(parameters.count, 10)}}'; }, /defaultIfNull.*dependency/],
]) {
  test(`rejects ${label}`, () => withCopy((root) => {
    changeJson(root, file, mutate);
    const result = run(root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, message);
  }));
}

for (const [label, mutate, message] of [
  ['unknown catalog dependency', (m) => { m.entries[0].dependencies = ['absent-component']; }, /Unknown snippet dependency/],
  ['duplicate catalog id', (m) => { m.entries[1].id = m.entries[0].id; }, /Duplicate snippet id/],
  ['missing provenance', (m) => { delete m.entries[0].source; }, /Missing snippet provenance/],
]) {
  test(`rejects ${label}`, () => withCopy((root) => {
    changeJson(root, 'copied-snippets/manifest.json', mutate);
    const result = run(root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, message);
  }));
}

test('rejects an unindexed copied JSON file', () => withCopy((root) => {
  writeFileSync(join(root, 'copied-snippets/orphan.json'), '{}\n');
  const result = run(root);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /Manifest\/file coverage/);
}));

test('rejects an RPC reference that does not match its catalog dependency', () => withCopy((root) => {
  changeJson(root, 'copied-snippets/rpcs/base-select.imljson', (value) => {
    value[0].options = 'rpc://notProvided';
  });
  const result = run(root);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /Unresolved RPC dependency.*notProvided/);
}));

test('rejects duplicate snippet content even with a new id and reordered object keys', () => withCopy((root) => {
  const original = JSON.parse(readFileSync(join(root, 'copied-snippets/base/base-bearer.imljson'), 'utf8'));
  const reordered = Object.fromEntries(Object.entries(original).reverse());
  writeFileSync(join(root, 'copied-snippets/base/duplicate-copy.imljson'), JSON.stringify(reordered));
  changeJson(root, 'copied-snippets/manifest.json', (manifest) => {
    manifest.entries.push({ ...manifest.entries[0], id: 'duplicate-copy', file: 'base/duplicate-copy.imljson' });
  });
  const result = run(root);
  assert.equal(result.status, 1, 'duplicate content wrongly accepted');
  assert.match(result.stderr, /Duplicate snippet content/);
}));

test('validates an intact synchronized-style copy without using repository-relative helper paths', () => {
  withCopy((root) => {
    const result = run(root);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /preserves supported scalar values/);
  });
});

for (const [label, file, mutate, message] of [
  ['polling order drift', 'app-examples/github-polling/api.imljson', (v) => { v.response.trigger.order = 'asc'; }, /Polling trigger contract/],
  ['extra Epoch identity field', 'app-examples/github-polling/epoch.imljson', (v) => { v.response.output.id = '{{item.id}}'; }, /Epoch output/],
  ['erasing the Dropbox refresh token', 'app-examples/dropbox-oauth/api.imljson', (v) => { v.refresh.response.data.refreshToken = '{{body.refresh_token}}'; }, /Dropbox refresh token/],
  ['wrong OAuth expiry location', 'app-examples/dropbox-oauth/api.imljson', (v) => { v.token.response.expires = v.token.response.data.expires; delete v.token.response.data.expires; }, /OAuth token expiry/],
  ['missing credential log mask', 'app-examples/dropbox-oauth/api.imljson', (v) => { v.token.log.sanitize = []; }, /Secret log mask/],
  ['enabled webhook receiver', 'app-examples/github-webhook/webhook/api.imljson', (v) => { v.condition = true; }, /Webhook deployment block/],
  ['broken attach-to-detach identity', 'app-examples/github-webhook/webhook/attach.imljson', (v) => { delete v.response.data.externalHookId; }, /Webhook saved identity/],
  ['regressed parameter validation', 'copied-snippets/parameters/bounded-number.imljson', (v) => { v.minimum = v.validate.min; delete v.validate; }, /Nested SDK validation/],
  ['falsy boolean fallback in a copied request', 'copied-snippets/requests/post-preserving-false.imljson', (v) => { v.body.active = '{{parameters.active || true}}'; }, /Copied boolean mapping/],
  ['wrong repeat context', 'copied-snippets/requests/bounded-async-poll.imljson', (v) => { v[1].repeat.condition = "{{body.status === 'IN_PROGRESS'}}"; }, /Repeat condition must use temp/],
]) {
  test(`rejects ${label}`, () => withCopy((root) => {
    changeJson(root, file, mutate);
    const result = run(root);
    assert.equal(result.status, 1, `${label}: checker wrongly passed`);
    assert.match(result.stderr, message);
  }));
}

const contracts = new Map([
  ['listProjects', [{ name: 'limit' }, { name: 'cursor' }]],
  ['listFiles', [{ name: 'projectId', required: true }, { name: 'cursor' }]],
  ['fetchPage', [{ name: 'cursor', required: true }]],
]);

test('validates a delegated module with optional inputs, object targets and both pagination modes', () => {
  const request = {
    endpoint: { name: 'listFiles', connection: '{{parameters.account}}' },
    input: { projectId: '{{parameters.id}}' },
    pagination: { input: { cursor: '{{body.next_cursor}}' } },
  };
  checkEndpointModule(request, contracts, 'example');
  checkEndpointModule({ endpoint: 'listProjects' }, contracts, 'optional inputs');
  checkEndpointModule([
    { endpoint: 'listProjects', input: { limit: 0 } },
    { ...request, pagination: {
      ...request.pagination, endpoint: { name: 'fetchPage' }, mergeWithParent: false,
    } },
  ], contracts, 'compound');
});

for (const [failure, step, expected] of [
  ['an unknown input', { endpoint: 'listProjects', input: { limti: 10 } }, /Unknown input limti.*listProjects/],
  ['a missing required input in a later step', { endpoint: 'listFiles' }, /step 2.*Missing required input projectId.*listFiles/],
  ['a dynamic target', { endpoint: '{{parameters.route}}' }, /Unknown Endpoint/],
  ['an empty target object', { endpoint: {} }, /Unknown Endpoint/],
  ['an array instead of an input map', { endpoint: 'listProjects', input: [] }, /input must be an object/],
  ['null input', { endpoint: 'listProjects', input: null }, /input must be an object/],
  ['a misspelled cursor', { endpoint: 'listProjects', pagination: { input: { curser: 'x' } } }, /pagination.*Unknown input curser/],
  ['an unknown pagination target', { endpoint: 'listProjects', pagination: { endpoint: 'missing' } }, /pagination.*Unknown Endpoint/],
  ['an invalid pagination override', { endpoint: 'listProjects', pagination: { endpoint: { name: 'listProjects', connection: 'bad' } } }, /pagination.*connection/],
  ['a missing page input after replacement', { endpoint: 'listFiles', input: { projectId: 'p' }, pagination: { mergeWithParent: false, input: { cursor: 'x' } } }, /pagination.*Missing required input projectId/],
  ['an inherited input unsupported by the next Endpoint', { endpoint: 'listFiles', input: { projectId: 'p' }, pagination: { endpoint: 'fetchPage', input: { cursor: 'x' } } }, /pagination.*Unknown input projectId/],
  ['a list of pagination inputs', { endpoint: 'listProjects', pagination: { input: [] } }, /pagination: input must be an object/],
  ['a dynamic condition object', { endpoint: 'listProjects', pagination: { condition: {} } }, /pagination: invalid condition/],
  ['HTTP pagination fields', { endpoint: 'listProjects', pagination: { qs: {} } }, /pagination.*qs/],
  ['a non-boolean merge flag', { endpoint: 'listProjects', pagination: { mergeWithParent: 'false' } }, /mergeWithParent/],
  ['using the schema name as a directive', { endpoint: 'listProjects', endpointPagination: {} }, /endpointPagination/],
  ['trigger delegation', { endpoint: 'listProjects', response: { trigger: {} } }, /trigger/],
]) {
  test(`rejects ${failure}`, () => {
    assert.throws(() => checkEndpointModule([{ endpoint: 'listProjects' }, step], contracts, 'example'), expected);
  });
}

test('forbids every HTTP-only directive from the pinned schema on a delegated step', () => {
  const { definitions } = JSON.parse(readFileSync(join(references, 'editor-schemas/api.json'), 'utf8'));
  const rule = definitions.request.allOf.find((item) => item.if?.required?.includes('endpoint'));
  const blocked = Object.keys(rule.then.properties).filter((key) => rule.then.properties[key] === false);
  assert.ok(blocked.includes('url'));
  for (const directive of [...blocked, 'agency']) {
    assert.throws(() => checkEndpointModule({ endpoint: 'listProjects', [directive]: false }, contracts, 'example'),
      new RegExp(`HTTP directive ${directive}`));
  }
});

test('rejects broken Endpoint declarations and mappings in the shipped app', () => withCopy((root) => {
  const path = 'app-examples/ohmyhost/';
  for (const [file, mutate, message] of [
    ['endpoints/listProjects/inputParameters.imljson', (inputs) => inputs.push({ ...inputs[0] }), /Duplicate input limit/],
    ['endpoints/listProjects/api.imljson', (api) => { api.endpoint = 'getSqlExport'; }, /Endpoint.*cannot delegate/],
    ['endpoints/listProjects/api.imljson', (api) => { api.pagination = {}; }, /Endpoint.*cannot delegate/],
    ['endpoints/arbitraryCall/inputParameters.imljson', (fields) => {
      fields.find((f) => f.name === 'body').type = 'json';
    }, /arbitraryCall.body must use type/],
    ['endpoints/arbitraryCall/outputParameters.imljson', (fields) => {
      fields.find((f) => f.name === 'statusCode').help = ' ';
    }, /arbitraryCall.statusCode needs help/],
    ['modules/getSqlExport/api.imljson', (api) => { delete api[1].input.exportId; }, /step 2.*Missing required input exportId/],
  ]) {
    const source = readFileSync(join(root, path, file));
    changeJson(root, path + file, mutate);
    const result = run(root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, message);
    writeFileSync(join(root, path, file), source);
  }
}));
