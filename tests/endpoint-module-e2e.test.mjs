import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkEndpointModule } from '../scripts/check-custom-app-examples.mjs';
import { checkRoundTrip, expectedFlow, targetFrom } from '../skills/make-custom-apps/examples/app-examples/hacker-news/verify.mjs';

const root = new URL('../skills/make-custom-apps/examples/app-examples/hacker-news/', import.meta.url);
const section = path => JSON.parse(readFileSync(new URL(path + '.imljson', root), 'utf8'));
const env = { MAKE_ZONE: 'eu1.make.com', MAKE_TEAM_ID: '17', MAKE_SCENARIO_ID: '42',
  MAKE_APP_NAME: 'example-news', MAKE_APP_VERSION: '1' };
const target = targetFrom(env);
const pairs = ['searchItems', 'getArticle', 'getUser', 'arbitraryCall'];

test('each Hacker News module maps its form to a declared sibling and has a sample', () => {
  const contracts = new Map(pairs.map(name => [name, section('endpoints/' + name + '/inputParameters')]));
  for (const [ep, inputs] of contracts) {
    const mod = ep === 'arbitraryCall' ? 'makeApiCall' : ep;
    const call = section('modules/' + mod + '/api');
    const api = section('endpoints/' + ep + '/api');
    assert.equal(call.endpoint, ep);
    checkEndpointModule(call, contracts, mod);
    assert(!Array.isArray(api) && !('endpoint' in api) && !('pagination' in api));
    const form = section('modules/' + mod + '/expect');
    for (const [source, fields] of [[api, inputs], [call, form]]) {
      for (const [, name] of JSON.stringify(source).matchAll(/parameters\.([A-Za-z_]\w*)/g)) {
        assert(fields.some(f => f.name === name), mod + ': ' + name);
      }
    }
    const names = section('modules/' + mod + '/interface').map(f => f.name);
    for (const field of Object.keys(section('modules/' + mod + '/samples'))) assert(names.includes(field));
    assert(section('endpoints/' + ep + '/outputParameters').length);
    assert.deepEqual(section('endpoints/' + ep + '/scope'), []);
  }
  const action = section('modules/getArticle/api');
  assert.deepEqual(Object.keys(action.input), ['articleId']);
  assert.match(action.response.output, /includeComments/);
  const search = section('modules/searchItems/api');
  assert.equal(search.response.iterate, '{{body.hits}}');
  assert.equal(search.pagination.input.page, '{{body.page + 1}}');
  assert.deepEqual(contracts.get('arbitraryCall').map(f => f.name), ['url', 'method', 'headers', 'qs', 'body']);
  assert.equal(contracts.get('arbitraryCall').find(f => f.name === 'body').type, 'any');
});

test('missing targets, secrets in URLs, wrong zones and malformed IDs stop before execution', () => {
  for (const [key, value] of Object.entries({ MAKE_ZONE: 'other.invalid', MAKE_APP_NAME: 'https://other.invalid',
    MAKE_APP_VERSION: '1a', MAKE_TEAM_ID: '1.5', MAKE_SCENARIO_ID: '0' })) {
    assert.throws(() => targetFrom({ ...env, [key]: value }));
    assert.throws(() => targetFrom({ ...env, [key]: '' }));
  }
});

function fixture() {
  const calls = [];
  const story = { id: 101, title: 'Example story', author: 'demo_user', type: 'story', children: [] };
  const flow = expectedFlow(target);
  const scenario = { id: 42, teamId: 17, isActive: true, scheduling: { type: 'on-demand' } };
  const app = { name: 'example-news', version: 1, public: false };
  const result = { status: 1, outputs: { storyId: story.id, title: story.title, author: story.author,
    discussionUrl: 'https://news.ycombinator.com/item?id=101', karma: 0 } };
  const make = {
    teams: { get: async () => ({ id: 17 }) },
    scenarios: { get: async () => scenario, run: async (...args) => { calls.push(['scenario', ...args]); return result; } },
    blueprints: { get: async () => ({ flow, metadata: { scenario: { roundtrips: 1 } } }) },
    sdk: {
      apps: { get: async () => app, getSection: async () => JSON.stringify(section('base')) },
      modules: { getSection: async (_name, _v, key) => JSON.stringify(section('modules/' + key + '/api')) },
      endpoints: { getSection: async (_name, _v, key) => JSON.stringify(section('endpoints/' + key + '/api')) },
    },
  };
  const transport = { callEndpoint: async (...args) => { calls.push(['endpoint', ...args]); return { output: story }; } };
  return { calls, scenario, app, flow, make, transport, result, story, run: () => checkRoundTrip(make, transport, target) };
}

test('direct execution uses the story returned by the module, independent of rank changes', async () => {
  const f = fixture();
  await f.run();
  assert.deepEqual(f.calls, [
    ['scenario', 42, { keyword: 'open source' }, { responsive: true }],
    ['endpoint', { teamId: 17 }, { appName: 'app#example-news', appVersion: 1, endpointName: 'getArticle' },
      { input: { articleId: '101' }, confidential: true }],
  ]);
});

test('wrong team, route, extra step, altered mapper or request cannot run a scenario', async () => {
  for (const edit of [
    f => { f.scenario.teamId = 99; }, f => { f.scenario.isActive = false; },
    f => { f.scenario.scheduling.type = 'interval'; }, f => { f.app.public = true; },
    f => { f.flow.push({ module: 'extra' }); }, f => { f.flow[1].mapper.limit = 2; },
    f => { f.flow[4].mapper.storyId = '{{equal(3.id; 1)}}'; },
    f => { f.flow[2].module = 'app#other:getArticle'; }, f => { f.flow[3].onerror = [{ module: 'extra' }]; },
    f => { f.flow[2].routes = []; }, f => { f.flow[1].parameters = { account: 1 }; },
    f => { f.make.sdk.modules.getSection = async () => '{}'; },
    f => { f.make.sdk.endpoints.getSection = async () => '{"method":"POST"}'; },
    f => { f.make.sdk.apps.getSection = async () => '{"baseUrl":"https://other.invalid"}'; },
  ]) {
    const f = fixture();
    edit(f);
    await assert.rejects(f.run);
    assert.equal(f.calls.length, 0);
  }
});

test('empty search, failed run, wrong ID, title or author fail the comparison without retries', async () => {
  for (const edit of [
    f => { f.result.outputs = {}; }, f => { f.result.status = 3; }, f => { f.story.id++; },
    f => { f.story.title = 'Different'; }, f => { f.story.author = 'other'; },
    f => { f.story.url = 'https://example.com/missing-from-scenario'; },
    f => { f.result.outputs.articleUrl = 'https://example.com/wrong-link'; },
  ]) {
    const f = fixture();
    edit(f);
    await assert.rejects(f.run);
    assert.equal(f.calls.filter(c => c[0] === 'scenario').length, 1);
    assert(f.calls.length <= 2);
  }
});

test('default CLI does not load credentials or initiate a live run', () => {
  for (const [args, status] of [[[], 0], [['--live'], 1], [['--liv'], 1], [['--live', 'extra'], 1]]) {
    const child = spawnSync(process.execPath, [fileURLToPath(new URL('verify.mjs', root)), ...args],
      { env: { MAKE_API_KEY: 'never-print-this-sentinel' }, encoding: 'utf8' });
    assert.equal(child.status, status);
    assert.doesNotMatch(child.stdout + child.stderr, /never-print-this-sentinel/);
    if (!args.length) assert.match(child.stdout, /Offline/);
  }
});

test('the walkthrough is copyable and both Action examples call the same Endpoint', () => {
  const guide = readFileSync(new URL('../../../references/endpoint-module-e2e.md', root), 'utf8');
  const blocks = [...guide.matchAll(/```json\n([\s\S]*?)\n```/g)].map(m => JSON.parse(m[1]));
  const [inputs, request, action, summary] = blocks;
  assert.deepEqual(inputs, section('endpoints/getArticle/inputParameters'));
  assert.deepEqual(request, section('endpoints/getArticle/api'));
  assert.deepEqual(action, section('modules/getArticle/api'));
  assert.equal(action.endpoint, summary.endpoint);
  assert.equal(summary.input.articleId, '{{parameters.storyId}}');
  assert.deepEqual(summary.response.output, { id: '{{body.id}}', title: '{{body.title}}' });
  checkEndpointModule(summary, new Map([['getArticle', inputs]]), 'getStorySummary');
  const validateId = new RegExp(inputs[0].schema.pattern);
  assert(validateId.test('8863'));
  for (const invalid of ['abc', '', '0', '-1', '../items/8863']) assert(!validateId.test(invalid));
});

test('the read-only universal example constrains the provider and advertises the same paths in its form', () => {
  const spec = section('endpoints/arbitraryCall/inputParameters');
  const api = section('endpoints/arbitraryCall/api');
  const form = section('modules/makeApiCall/expect');
  const pattern = spec.find(f => f.name === 'url').schema.pattern;
  assert.equal(form.find(f => f.name === 'url').validate.pattern, pattern);
  const valid = new RegExp(pattern);
  for (const url of ['/items/8863', '/users/jl', '/search', '/search_by_date']) assert(valid.test(url));
  for (const url of ['//example.com', '/items/../x', '/items/0', '/search?q=x', '/users/a%2Fb']) {
    assert(!valid.test(url));
  }
  assert.equal(api.method, 'GET');
  assert(!('body' in api));
  assert.equal(api.followRedirects, false);
  assert.equal(api.followAllRedirects, false);
  assert.deepEqual(spec.find(f => f.name === 'method').schema.enum, ['GET']);
  assert.deepEqual(Object.keys(spec.find(f => f.name === 'headers').schema.properties), ['accept-language']);
});

test('the CLI also runs when the path to the checkout is a symlink', async t => {
  const { mkdtempSync, symlinkSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const temp = mkdtempSync(join(tmpdir(), 'endpoint-module-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const link = join(temp, 'example');
  symlinkSync(fileURLToPath(root), link, 'junction');
  const result = spawnSync(process.execPath, [join(link, 'verify.mjs')], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Offline/);
});

test('status envelopes and nonsecret verdicts cannot substitute for a story comparison', async () => {
  for (const outputs of [{ statusCode: 200 }, { matched: true }, null, '<html>Sign in</html>']) {
    const f = fixture();
    f.result.outputs = outputs;
    await assert.rejects(f.run, /invalid scenario output/i);
    assert.deepEqual(f.calls.map(([kind]) => kind), ['scenario']);
  }
  for (const response of [{ output: null }, { output: '<html>Sign in</html>' }, { output: { statusCode: 200 } }]) {
    const f = fixture();
    f.transport.callEndpoint = async () => response;
    await assert.rejects(f.run, /Direct article/);
  }
});

test('article URL parity accepts absent text-story URLs and requires typed, matching values', async () => {
  for (const [direct, mapped] of [[null, ''], ['', undefined], ['https://example.com/', 'https://example.com/']]) {
    const f = fixture();
    f.story.url = direct;
    f.result.outputs.articleUrl = mapped;
    await f.run();
  }
  const f = fixture();
  f.story.url = f.result.outputs.articleUrl = 1;
  await assert.rejects(f.run);
});

test('report the failed request stage without replaying or disclosing the response', async () => {
  const scenario = fixture();
  let runs = 0;
  scenario.make.scenarios.run = async () => {
    runs++;
    throw Error('private runner diagnostic');
  };
  await assert.rejects(scenario.run, error => {
    assert.match(error.message, /Scenario run request failed/);
    assert.doesNotMatch(error.message, /private runner diagnostic/);
    return true;
  });
  assert.equal(runs, 1);
  assert.equal(scenario.calls.length, 0);

  const direct = fixture();
  let attempts = 0;
  direct.transport.callEndpoint = async () => {
    attempts++;
    throw Object.assign(Error('private provider diagnostic'), { statusCode: 403 });
  };
  await assert.rejects(direct.run, error => {
    assert.match(error.message, /Direct Endpoint request failed.*403/);
    assert.doesNotMatch(error.message, /private provider diagnostic/);
    return true;
  });
  assert.equal(attempts, 1);
  assert.deepEqual(direct.calls.map(([kind]) => kind), ['scenario']);
});
