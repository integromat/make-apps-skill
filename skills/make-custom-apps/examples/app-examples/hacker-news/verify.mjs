#!/usr/bin/env node
// Local verifier. Never upload this program as a Make section.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isDeepStrictEqual as same } from 'node:util';
import { pathToFileURL } from 'node:url';

const section = path => JSON.parse(readFileSync(new URL(path + '.imljson', import.meta.url), 'utf8'));
class CheckFailure extends Error {}
function check(ok, message) {
  if (!ok) throw new CheckFailure(message);
}

export function targetFrom(env) {
  const number = name => {
    const value = env[name] ?? '';
    check(/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)), 'Invalid ' + name);
    return Number(value);
  };
  check(env.MAKE_ZONE === 'eu1.make.com', 'This example is limited to eu1.make.com.');
  check(/^[a-z][a-z0-9_-]*$/.test(env.MAKE_APP_NAME ?? ''), 'Set the bare remote MAKE_APP_NAME.');
  return { name: env.MAKE_APP_NAME, version: number('MAKE_APP_VERSION'),
    teamId: number('MAKE_TEAM_ID'), scenarioId: number('MAKE_SCENARIO_ID') };
}

export function expectedFlow({ name, version }) {
  const step = (id, module, v, mapper) => ({ id, module, version: v, mapper, parameters: {} });
  const own = (id, op, mapper) => step(id, 'app#' + name + ':' + op, version, mapper);
  return [
    step(1, 'scenario-service:StartSubscenario', 2, {}),
    own(2, 'searchItems', { keyword: '{{1.keyword}}', tags: ['story'], returnAll: false, limit: 1 }),
    own(3, 'getArticle', { articleId: '{{2.objectID}}', includeComments: false }),
    own(4, 'getUser', { username: '{{3.author}}' }),
    step(5, 'scenario-service:ReturnData', 2, {
      storyId: '{{3.id}}', title: '{{3.title}}', articleUrl: '{{3.url}}',
      discussionUrl: 'https://news.ycombinator.com/item?id={{3.id}}',
      author: '{{4.username}}', karma: '{{4.karma}}',
    }),
  ];
}

function sameSection(source, path) {
  const data = typeof source === 'string' ? JSON.parse(source) : source;
  check(same(data, section(path)), 'Different communication at ' + path + '. Check the installed version.');
}

// SDK errors may include response bodies. Report only the call site and a numeric HTTP status.
async function checkedRequest(stage, request) {
  try {
    return await request();
  } catch (error) {
    const code = error?.statusCode;
    const status = Number.isInteger(code) && code >= 100 && code < 600 ? ' (HTTP ' + code + ')' : '';
    throw new CheckFailure(stage + ' request failed' + status + '. Inspect the execution and access before retrying.');
  }
}

export async function checkRoundTrip(make, transport, target) {
  const { teamId, scenarioId, name, version } = target;
  const team = await make.teams.get(teamId, { cols: ['id'] });
  check(team.id === teamId, 'Unexpected team.');
  const app = await make.sdk.apps.get(name, version, { cols: ['name', 'version', 'public'] });
  check(app.name === name && app.version === version && app.public === false, 'Expected a private test app.');
  sameSection(await make.sdk.apps.getSection(name, version, 'base'), 'base');
  for (const op of ['searchItems', 'getArticle', 'getUser']) {
    for (const kind of ['endpoints', 'modules']) {
      const source = await make.sdk[kind].getSection(name, version, op, 'api');
      sameSection(source, kind + '/' + op + '/api');
    }
  }
  const scenario = await make.scenarios.get(scenarioId, { cols: ['id', 'teamId', 'isActive', 'scheduling'] });
  check(scenario.id === scenarioId && scenario.teamId === teamId && scenario.isActive === true &&
    scenario.scheduling?.type === 'on-demand', 'Expected the active on-demand scenario in the selected team.');
  const blueprint = await make.blueprints.get(scenarioId);
  // Ignore designer metadata only. Reject routes, handlers, extra steps and different mappings.
  const flow = blueprint.flow.map(({ metadata, ...step }) => step);
  check(blueprint.metadata?.scenario?.roundtrips === 1 && same(flow, expectedFlow(target)),
    'Unexpected scenario flow or mappings. No execution.');

  const result = await checkedRequest('Scenario run', () =>
    make.scenarios.run(scenarioId, { keyword: 'open source' }, { responsive: true }));
  check(result?.status === 1, 'Scenario execution failed. Inspect the failed step before retrying.');
  const row = result.outputs;
  check(Number.isSafeInteger(row?.storyId) && row.storyId > 0 &&
    (row.articleUrl == null || typeof row.articleUrl === 'string') &&
    typeof row.title === 'string' && row.title.trim() && typeof row.author === 'string' && row.author.trim() &&
    Number.isFinite(row.karma) && row.discussionUrl === 'https://news.ycombinator.com/item?id=' + row.storyId,
    'Missing or invalid scenario output. Inspect the run before retrying.');

  // Pin the comparison to the result of this run. Repeating a ranked search could select another story.
  const direct = await checkedRequest('Direct Endpoint', () => transport.callEndpoint({ teamId },
    { appName: 'app#' + name, appVersion: version, endpointName: 'getArticle' },
    { input: { articleId: String(row.storyId) }, confidential: true }));
  const output = direct?.output;
  check(output?.type === 'story' && output.id === row.storyId && output.title === row.title &&
    output.author === row.author && (output.url ?? '') === (row.articleUrl ?? '') &&
    Array.isArray(output.children),
    'Direct article and scenario output differ. Check the ID, title, author, article URL and comment tree.');
}

async function main(args) {
  if (!args.length) {
    for (const name of ['searchItems', 'getArticle', 'getUser']) {
      const module = section('modules/' + name + '/api');
      const endpoint = section('endpoints/' + name + '/api');
      check(module.endpoint === name && !('url' in module) && endpoint.method === 'GET',
        'Unexpected definition for ' + name);
    }
    console.log('Offline: checked three local GET pairs. No Make or provider requests.');
    return;
  }
  check(args.length === 1 && args[0] === '--live', 'Expected no arguments or --live.');
  const target = targetFrom(process.env);
  const key = process.env.MAKE_API_KEY;
  check(key && !/\s/.test(key), 'Set MAKE_API_KEY in the process environment.');
  const { Make } = await import('@makehq/sdk');
  const { SdkTransport } = await import('@makehq/endpoints-sdk');

  class Verifier extends Make {
    async handleRequest(url, options = {}) {
      const targetUrl = new URL(url);
      const method = options.method ?? 'GET';
      const allowedPosts = ['/api/v2/scenarios/' + target.scenarioId + '/run', '/api/v2/endpoints/v1/execute'];
      check(targetUrl.origin === 'https://eu1.make.com' && targetUrl.pathname.startsWith('/api/v2/') &&
        (method === 'GET' || (method === 'POST' && allowedPosts.includes(targetUrl.pathname))),
        'Unexpected SDK destination or action.');
      return super.handleRequest(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(60000) });
    }
  }
  const make = new Verifier(key, 'eu1.make.com', { retry: { maxRetries: 0 } });
  await checkRoundTrip(make, new SdkTransport(make), target);
  console.log('Live: scenario and direct getArticle agree on story ID, title, author and article URL.');
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    // Keep SDK response bodies, provider data and credentials out of diagnostics.
    console.error(error instanceof CheckFailure ? error.message :
      error.code === 'ERR_MODULE_NOT_FOUND' ? 'Install the locked dependencies in a temporary example copy.' :
      'Check failed. Inspect the test scenario and access scopes before retrying.');
    process.exitCode = 1;
  });
}
