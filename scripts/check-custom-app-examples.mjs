#!/usr/bin/env node
// Narrow offline checks for this repository's shipped teaching examples only.
// This is not an SDK schema validator, IML interpreter, or provider E2E test.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

export const DEFAULT_EXAMPLES = fileURLToPath(new URL(
  '../skills/make-custom-apps/examples/', import.meta.url,
));

function filesUnder(root) {
  // Locally installed dependencies are never skill content; packaging rejects them separately.
  return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.name !== 'node_modules')
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => entry.isDirectory() ? filesUnder(join(root, entry.name)) : [join(root, entry.name)]);
}

function checkInputs(communication, definitions, label) {
  const names = new Set();
  for (const field of definitions) {
    assert.ok(typeof field.name === 'string' && field.name.trim(), `Missing input name in ${label}`);
    assert.ok(!names.has(field.name), `Duplicate input ${field.name} in ${label}`);
    names.add(field.name);
  }
  for (const match of JSON.stringify(communication).matchAll(/parameters\.([A-Za-z_]\w*)/g)) {
    assert.ok(names.has(match[1]), `Undeclared input ${match[1]} in ${label}`);
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// A delegated call has two contracts. checkInputs checks expressions against the module form.
// Here we check the keys sent to the Endpoint, including the effective input on later pages.
// This cannot prove the types or values produced by IML at runtime.
export function checkEndpointModule(communication, contracts, label) {
  const steps = Array.isArray(communication) ? communication : [communication];
  assert.ok(steps.length, `${label}: missing Endpoint call`);
  for (const [index, step] of steps.entries()) {
    const where = `${label} step ${index + 1}`;
    assert.ok(isObject(step), `${where}: expected a request object`);
    for (const key of ['url', 'method', 'headers', 'qs', 'body', 'encodeUrl', 'ca', 'type', 'gzip',
      'aws', 'followRedirects', 'followAllRedirects', 'oauth', 'agency']) {
      assert.ok(!Object.hasOwn(step, key), `${where}: HTTP directive ${key} cannot accompany endpoint`);
    }
    assert.ok(!Object.hasOwn(step, 'endpointPagination'), `${where}: replace endpointPagination with pagination`);
    assert.ok(!Object.hasOwn(step.response ?? {}, 'trigger'), `${where}: a trigger cannot delegate`);

    const target = checkCall(step.endpoint, step.input, where);
    if (!Object.hasOwn(step, 'pagination')) continue;
    const page = step.pagination;
    const path = `${where} pagination`;
    assert.ok(isObject(page), `${path} must be an object`);
    for (const key of Object.keys(page)) {
      assert.ok(['endpoint', 'input', 'mergeWithParent', 'condition'].includes(key), `${path}: unknown directive ${key}`);
    }
    const { endpoint = target, input = {}, mergeWithParent = true } = page;
    assert.equal(typeof mergeWithParent, 'boolean', `${path}: mergeWithParent must be a boolean`);
    if (Object.hasOwn(page, 'condition')) {
      assert.ok(['string', 'boolean'].includes(typeof page.condition), `${path}: invalid condition`);
    }
    assert.ok(isObject(input), `${path}: input must be an object`);
    checkCall(endpoint, mergeWithParent ? { ...step.input, ...input } : input, path, true);
  }

  function checkCall(endpoint, input = {}, where, pagination = false) {
    const name = isObject(endpoint) ? endpoint.name : endpoint;
    assert.ok(typeof name === 'string' && contracts.has(name), `${where}: Unknown Endpoint ${name}`);
    if (isObject(endpoint)) {
      for (const key of Object.keys(endpoint)) {
        assert.ok(key === 'name' || (!pagination && key === 'connection' && typeof endpoint.connection === 'string'),
          `${where}: invalid endpoint.${key}`);
      }
    }
    assert.ok(isObject(input), `${where}: input must be an object`);
    const fields = contracts.get(name);
    for (const key of Object.keys(input)) {
      assert.ok(fields.some((field) => field.name === key), `${where}: Unknown input ${key} for ${name}`);
    }
    for (const field of fields) {
      assert.ok(!field.required || Object.hasOwn(input, field.name),
        `${where}: Missing required input ${field.name} for ${name}`);
    }
    return name;
  }
}

function checkFlatOutput(output, fields, sample, label) {
  const names = fields.map((field) => field.name);
  assert.equal(new Set(names).size, names.length, `Duplicate Interface field in ${label}`);
  assert.deepEqual(Object.keys(output).sort(), [...names].sort(), `Projection/Interface mismatch in ${label}`);
  if (sample === undefined) return;
  assert.deepEqual(Object.keys(sample).sort(), [...names].sort(), `Sample/Interface mismatch in ${label}`);
  for (const { name, type } of fields) {
    const value = sample[name];
    const valid = type === 'boolean' ? typeof value === 'boolean'
      : type === 'uinteger' ? Number.isInteger(value) && value >= 0
      : type === 'number' ? typeof value === 'number' && Number.isFinite(value)
      : type === 'date' ? typeof value === 'string' && Number.isFinite(Date.parse(value))
      : type === 'text' ? typeof value === 'string' : false;
    assert.ok(valid, `Sample type mismatch for ${label}.${name}: expected ${type}`);
  }
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

function checkSnippetManifest(root, json) {
  const directory = join(root, 'copied-snippets');
  const manifestPath = join(directory, 'manifest.json');
  const manifest = json.get(manifestPath);
  assert.equal(manifest?.format, 'make-custom-apps-copied-snippets-v1', 'Missing/invalid copied-snippet manifest');
  assert.ok(Array.isArray(manifest.entries) && manifest.entries.length > 0, 'Empty snippet manifest');
  const byId = new Map();
  const listed = [];
  for (const entry of manifest.entries) {
    assert.match(entry.id, /^[a-z][a-z0-9-]+$/, 'Invalid snippet id');
    assert.ok(!byId.has(entry.id), `Duplicate snippet id: ${entry.id}`);
    assert.ok(entry.source?.category && entry.source?.title && entry.source?.section,
      `Missing snippet provenance: ${entry.id}`);
    assert.ok(entry.topic && entry.role && entry.validation, `Missing snippet role/limitations: ${entry.id}`);
    assert.ok(Array.isArray(entry.limitations) && entry.limitations.length, `Missing snippet limitations: ${entry.id}`);
    assert.ok(Array.isArray(entry.publicDocs) && entry.publicDocs.length && entry.publicDocs.every(
      (url) => typeof url === 'string' && url.startsWith('https://developers.make.com/custom-apps-documentation/')),
    `Missing public SDK references: ${entry.id}`);
    assert.ok(['copied', 'adapted'].includes(entry.copyStatus) && Array.isArray(entry.adaptations), `Invalid copy status: ${entry.id}`);
    assert.ok(entry.copyStatus === 'copied' || entry.adaptations.length > 0, `Missing adaptations: ${entry.id}`);
    assert.ok(Array.isArray(entry.dependencies), `Missing dependency list: ${entry.id}`);
    assert.match(entry.file, /^[a-z-]+\/[a-z0-9-]+\.(?:json|imljson)$/, `Unsafe snippet path: ${entry.id}`);
    assert.ok(json.has(join(directory, entry.file)), `Missing snippet file: ${entry.file}`);
    byId.set(entry.id, entry);
    listed.push(join(directory, entry.file));
  }
  const actual = [...json.keys()].filter((file) => file.startsWith(`${directory}${sep}`) && file !== manifestPath).sort();
  assert.deepEqual(listed.sort(), actual, 'Manifest/file coverage mismatch');
  const contents = new Map();
  for (const entry of manifest.entries) {
    const canonical = JSON.stringify(stableValue(json.get(join(directory, entry.file))));
    assert.ok(!contents.has(canonical), `Duplicate snippet content: ${entry.id} and ${contents.get(canonical)}`);
    contents.set(canonical, entry.id);
    for (const dependency of entry.dependencies) {
      assert.ok(byId.has(dependency), `Unknown snippet dependency ${dependency} in ${entry.id}`);
    }
    const source = JSON.stringify(json.get(join(directory, entry.file)));
    for (const match of source.matchAll(/rpc:\/\/([A-Za-z][A-Za-z0-9_]*)/g)) {
      assert.ok(entry.dependencies.some((id) => byId.get(id)?.provides?.rpc === match[1]),
        `Unresolved RPC dependency ${match[1]} in ${entry.id}`);
    }
  }
  return manifest.entries.length;
}

function checkParameterValidation(value) {
  if (!value || typeof value !== 'object') return;
  if (typeof value.name === 'string' && typeof value.type === 'string') {
    for (const key of ['minimum', 'maximum', 'pattern']) {
      assert.ok(!Object.hasOwn(value, key), `Nested SDK validation required for ${value.name}.${key}`);
    }
  }
  for (const child of Object.values(value)) checkParameterValidation(child);
}

function checkRegressionContracts(read) {
  const search = read('app-examples/github-search/api.imljson');
  assert.equal(search.response.iterate, '{{body.items}}', 'Search item container');
  assert.equal(search.response.limit, '{{parameters.limit}}', 'Search bundle limit');
  const poll = read('app-examples/github-polling/api.imljson');
  assert.deepEqual(poll.response.trigger, {
    type: 'date', order: 'desc', id: '{{item.id}}', date: '{{parseDate(item.created_at)}}',
  }, 'Polling trigger contract must match created-date descending provider order');
  assert.equal(poll.qs.sort, 'created', 'Polling trigger contract: provider sort');
  assert.equal(poll.qs.direction, 'desc', 'Polling trigger contract: provider order');
  assert.equal(poll.qs.state, 'all', 'Polling trigger contract: include closed records');
  assert.equal(poll.response.iterate, '{{body}}', 'Polling item container');
  const epoch = read('app-examples/github-polling/epoch.imljson');
  assert.deepEqual(Object.keys(epoch.response.output).sort(), ['date', 'label'], 'Epoch output must contain only date and label');
  assert.equal(epoch.response.output.date, poll.response.trigger.date, 'Epoch output date');
  assert.equal(epoch.response.limit, 300, 'Epoch UI record limit');

  const oauth = read('app-examples/dropbox-oauth/api.imljson');
  assert.equal(oauth.authorize.qs.token_access_type, 'offline', 'Dropbox offline authorization');
  assert.equal(oauth.refresh.response.data.refreshToken, '{{data.refreshToken}}', 'Dropbox refresh token must be retained');
  assert.equal(oauth.refresh.body.refresh_token, '{{data.refreshToken}}', 'Dropbox refresh token dependency');
  for (const name of ['token', 'refresh']) {
    const request = oauth[name];
    assert.equal(request.response.data.expires, '{{addSeconds(now, body.expires_in)}}', `OAuth ${name} expiry belongs in response.data`);
    assert.equal(request.response.expires, undefined, `OAuth ${name} expiry must not invent refresh-token expiry`);
    assert.equal(request.type, 'urlencoded', 'OAuth token/refresh form encoding');
    for (const path of ['request.body.client_secret', 'response.body.access_token']) {
      assert.ok(request.log?.sanitize?.includes(path), `Secret log mask missing: ${name}.${path}`);
    }
  }
  assert.equal(oauth.token.condition, undefined, 'Do not repeat a one-use authorization code');
  assert.equal(oauth.authorize.qs.redirect_uri, oauth.token.body.redirect_uri, 'OAuth callback mismatch');
  assert.deepEqual(read('app-examples/dropbox-oauth/scope.imljson'),['account_info.read'], 'Dropbox info scope');
  assert.ok(oauth.info.log?.sanitize?.includes('request.headers.authorization'), 'Secret log mask missing: info authorization');

  const attach = read('app-examples/github-webhook/webhook/attach.imljson');
  const detach = read('app-examples/github-webhook/webhook/detach.imljson');
  const receive = read('app-examples/github-webhook/webhook/api.imljson');
  for (const component of [attach, detach, receive, receive.verification]) {
    assert.equal(component.condition, false, 'Webhook deployment block must remain disabled');
  }
  assert.equal(attach.body.active, false, 'Webhook deployment block: inactive registration');
  assert.equal(receive.respond.status, 503, 'Webhook deployment block: no successful acknowledgement');
  assert.equal(receive.verification.respond.status, 503, 'Webhook deployment block: no successful verification');
  assert.equal(attach.response.data.externalHookId, '{{body.id}}', 'Webhook saved identity must come from provider id');
  for (const key of ['owner', 'repo']) {
    assert.equal(attach.response.data[key], `{{parameters.${key}}}`, `Webhook saved identity: ${key}`);
    assert.ok(detach.url.includes(`webhook.${key}`), `Webhook saved identity missing from detach: ${key}`);
  }
  assert.ok(detach.url.includes('{{webhook.externalHookId}}'), 'Webhook saved identity missing from detach');
  assert.ok(attach.log.sanitize.includes('request.body.config.secret'), 'Secret log mask missing: webhook signing secret');

  const post = read('copied-snippets/requests/post-preserving-false.imljson');
  assert.equal(post.body.active, '{{if(parameters.active != null && parameters.active != undefined, parameters.active, true)}}',
    'Copied boolean mapping must preserve false and handle missing values');
  const pollRequest = read('copied-snippets/requests/bounded-async-poll.imljson')[1];
  assert.equal(pollRequest.repeat.condition, "{{temp.status === 'IN_PROGRESS'}}", 'Repeat condition must use temp');
  assert.equal(pollRequest.response.temp.status, '{{body.status}}', 'Repeat status must be stored in temp');
  assert.equal(pollRequest.repeat.delay, 2000, 'Repeat delay must be a fixed number');
  assert.equal(pollRequest.repeat.limit, 10, 'Repeat must be bounded');
}

export function validateExamples(root = DEFAULT_EXAMPLES) {
  const required = {
    'app-examples': [],
    'app-examples/github-search': ['base.imljson', 'api.imljson', 'parameters.imljson', 'expect.imljson', 'interface.imljson', 'samples.imljson',
      'create-app.ts', 'create-app-core.ts', 'mock-client.ts', 'create-app.test.ts', 'package.json', 'package-lock.json', 'tsconfig.json'],
    'app-examples/github-polling': ['api.imljson', 'parameters.imljson', 'epoch.imljson', 'interface.imljson', 'samples.imljson'],
    'app-examples/dropbox-oauth': ['api.imljson', 'parameters.imljson', 'scope.imljson', 'common.example.json'],
    'app-examples/github-webhook': ['connection/api.imljson', 'connection/parameters.imljson',
      'webhook/api.imljson', 'webhook/parameters.imljson', 'webhook/attach.imljson', 'webhook/detach.imljson',
      'trigger/api.imljson', 'trigger/parameters.imljson', 'trigger/interface.imljson', 'trigger/samples.imljson'],
    'app-examples/ohmyhost': ['base.imljson',
      'connections/ohmyhost/api.imljson', 'connections/ohmyhost/parameters.imljson',
      'connections/ohmyhostExport/api.imljson', 'connections/ohmyhostExport/parameters.imljson',
      'endpoints/listProjects/api.imljson', 'endpoints/listProjects/inputParameters.imljson', 'endpoints/listProjects/outputParameters.imljson', 'endpoints/listProjects/scope.imljson',
      'endpoints/executeSql/api.imljson', 'endpoints/executeSql/inputParameters.imljson', 'endpoints/executeSql/outputParameters.imljson', 'endpoints/executeSql/scope.imljson',
      'endpoints/createDatabaseWatch/api.imljson', 'endpoints/createDatabaseWatch/inputParameters.imljson', 'endpoints/createDatabaseWatch/outputParameters.imljson', 'endpoints/createDatabaseWatch/scope.imljson',
      'endpoints/createDatabaseWebhook/api.imljson', 'endpoints/createDatabaseWebhook/inputParameters.imljson', 'endpoints/createDatabaseWebhook/outputParameters.imljson', 'endpoints/createDatabaseWebhook/scope.imljson',
      'endpoints/getSqlExport/api.imljson', 'endpoints/getSqlExport/inputParameters.imljson', 'endpoints/getSqlExport/outputParameters.imljson', 'endpoints/getSqlExport/scope.imljson',
      'endpoints/createSqlExportDownloadLink/api.imljson', 'endpoints/createSqlExportDownloadLink/inputParameters.imljson', 'endpoints/createSqlExportDownloadLink/outputParameters.imljson', 'endpoints/createSqlExportDownloadLink/scope.imljson',
      'endpoints/arbitraryCall/api.imljson', 'endpoints/arbitraryCall/inputParameters.imljson', 'endpoints/arbitraryCall/outputParameters.imljson', 'endpoints/arbitraryCall/scope.imljson',
      'modules/listProjects/api.imljson', 'modules/listProjects/expect.imljson', 'modules/listProjects/interface.imljson', 'modules/listProjects/parameters.imljson', 'modules/listProjects/samples.imljson',
      'modules/executeSql/api.imljson', 'modules/executeSql/expect.imljson', 'modules/executeSql/interface.imljson', 'modules/executeSql/parameters.imljson', 'modules/executeSql/samples.imljson',
      'modules/createDatabaseWatch/api.imljson', 'modules/createDatabaseWatch/expect.imljson', 'modules/createDatabaseWatch/interface.imljson', 'modules/createDatabaseWatch/parameters.imljson', 'modules/createDatabaseWatch/samples.imljson',
      'modules/createDatabaseWebhook/api.imljson', 'modules/createDatabaseWebhook/expect.imljson', 'modules/createDatabaseWebhook/interface.imljson', 'modules/createDatabaseWebhook/parameters.imljson', 'modules/createDatabaseWebhook/samples.imljson',
      'modules/getSqlExport/api.imljson', 'modules/getSqlExport/expect.imljson', 'modules/getSqlExport/interface.imljson', 'modules/getSqlExport/parameters.imljson', 'modules/getSqlExport/samples.imljson',
      'modules/makeApiCall/api.imljson', 'modules/makeApiCall/expect.imljson', 'modules/makeApiCall/interface.imljson', 'modules/makeApiCall/parameters.imljson', 'modules/makeApiCall/samples.imljson',
      'rpcs/listProjects/api.imljson', 'rpcs/listProjects/parameters.imljson',
      'rpcs/listDatabaseTables/api.imljson', 'rpcs/listDatabaseTables/parameters.imljson',
      'rpcs/listTableColumns/api.imljson', 'rpcs/listTableColumns/parameters.imljson',
      'rpcs/listWebhookEventTypes/api.imljson', 'rpcs/listWebhookEventTypes/parameters.imljson'],
    'custom-iml': ['defaultIfNull.js', 'default-if-null.test.mjs', 'expect.imljson',
      'output.imljson', 'interface.imljson', 'samples.imljson'],
  };
  for (const [folder, names] of Object.entries(required)) {
    for (const name of ['README.md', ...names]) {
      assert.ok(existsSync(join(root, folder, name)), `Missing required component ${folder}/${name}`);
    }
  }
  assert.ok(existsSync(join(root, 'README.md')), 'Missing examples README.md');
  const files = filesUnder(root);
  for (const file of files.filter((name) => name.endsWith('.md'))) {
    for (const match of readFileSync(file, 'utf8').matchAll(/\[[^\]]*\]\(([^\s)]+)\)/g)) {
      const target = match[1];
      if (/^(?:https?:|mailto:|#)/.test(target)) continue;
      assert.ok(existsSync(resolve(dirname(file), target.split('#')[0])),
        `Broken local link in ${file}: ${target}`);
    }
  }
  const json = new Map();
  for (const file of files.filter((path) => /\.(json|imljson)$/.test(path))) {
    try {
      json.set(file, JSON.parse(readFileSync(file, 'utf8')));
    } catch (error) {
      throw new Error(`Invalid JSON in ${file}: ${error.message}`);
    }
  }
  assert.ok(json.size > 0, 'No example JSON files found');
  const read = (name) => json.get(join(root, name));
  for (const name of ['github-search', 'github-polling']) {
    const folder = `app-examples/${name}`;
    const api = read(`${folder}/api.imljson`);
    const inputs = [...read(`${folder}/parameters.imljson`), ...(read(`${folder}/expect.imljson`) ?? [])];
    checkInputs(api, inputs, name);
    checkFlatOutput(api.response.output, read(`${folder}/interface.imljson`), read(`${folder}/samples.imljson`), name);
    assert.equal(api?.qs?.page, 1, `${name}: first one-based page must be 1`);
    assert.equal(api?.pagination?.qs?.page, '{{pagination.page}}',
      `${name}: one-based page must use pagination.page without + 1`);
  }
  const webhook = 'app-examples/github-webhook';
  checkInputs(read(`${webhook}/webhook/attach.imljson`), read(`${webhook}/webhook/parameters.imljson`), 'webhook attach');
  checkInputs(read(`${webhook}/connection/api.imljson`), read(`${webhook}/connection/parameters.imljson`), 'webhook connection');
  checkFlatOutput(read(`${webhook}/webhook/api.imljson`).output, read(`${webhook}/trigger/interface.imljson`),
    read(`${webhook}/trigger/samples.imljson`), 'webhook trigger');
  const helperOutput = read('custom-iml/output.imljson');
  assert.deepEqual(helperOutput, {
    count: '{{defaultIfNull(parameters.count, 10)}}', active: '{{defaultIfNull(parameters.active, true)}}',
  }, 'defaultIfNull caller dependency must match the shipped function');
  checkInputs(helperOutput, read('custom-iml/expect.imljson'), 'helper caller');
  checkFlatOutput(helperOutput, read('custom-iml/interface.imljson'), read('custom-iml/samples.imljson'), 'helper caller');
  const omhEndpoints = new Set(['listProjects', 'executeSql', 'createDatabaseWatch', 'createDatabaseWebhook',
    'getSqlExport', 'createSqlExportDownloadLink', 'arbitraryCall']);
  const omhRpcs = new Set(['listProjects', 'listDatabaseTables', 'listTableColumns', 'listWebhookEventTypes']);
  const contracts = new Map();
  for (const ep of omhEndpoints) {
    const epApi = read(`app-examples/ohmyhost/endpoints/${ep}/api.imljson`);
    const epInputs = read(`app-examples/ohmyhost/endpoints/${ep}/inputParameters.imljson`);
    assert.ok(isObject(epApi) && !Object.hasOwn(epApi, 'endpoint') && !Object.hasOwn(epApi, 'input') &&
      !Object.hasOwn(epApi, 'pagination'), `Endpoint ${ep} cannot delegate, paginate, or contain multiple requests`);
    checkInputs(epApi, epInputs, `ohmyhost endpoint ${ep}`);
    contracts.set(ep, epInputs);
    if (ep === 'arbitraryCall') {
      const outputs = read(`app-examples/ohmyhost/endpoints/${ep}/outputParameters.imljson`);
      assert.deepEqual(epInputs.map((p) => p.name).sort(), ['body', 'headers', 'method', 'qs', 'url'],
        'arbitraryCall input names');
      assert.deepEqual(epInputs.filter((p) => p.required).map((p) => p.name).sort(), ['method', 'url'],
        'arbitraryCall required inputs');
      assert.deepEqual(outputs.map((p) => p.name).sort(), ['body', 'headers', 'statusCode'],
        'arbitraryCall output names');
      for (const field of [...epInputs, ...outputs]) {
        assert.ok(typeof field.help === 'string' && field.help.trim(), `arbitraryCall.${field.name} needs help`);
      }
    }
    for (const p of epInputs) {
      if (ep === 'arbitraryCall' && p.name === 'body') {
        assert.equal(p.type, 'any', 'arbitraryCall.body must use type "any"');
        continue;
      }
      assert.equal(p.type, 'json', `ohmyhost endpoint ${ep}.${p.name} must use per-parameter type "json"`);
      assert.ok(p.schema && typeof p.schema === 'object' && !Array.isArray(p.schema),
        `ohmyhost endpoint ${ep}.${p.name} missing schema`);
      assert.ok(!JSON.stringify(p.schema).includes('"$ref"'),
        `ohmyhost endpoint ${ep}.${p.name} schema must inline all $refs`);
    }
  }
  for (const mod of ['listProjects', 'executeSql', 'createDatabaseWatch', 'createDatabaseWebhook', 'getSqlExport', 'makeApiCall']) {
    const modApi = read(`app-examples/ohmyhost/modules/${mod}/api.imljson`);
    const modInputs = [...read(`app-examples/ohmyhost/modules/${mod}/parameters.imljson`),
      ...read(`app-examples/ohmyhost/modules/${mod}/expect.imljson`)];
    checkInputs(modApi, modInputs, `ohmyhost module ${mod}`);
    checkEndpointModule(modApi, contracts, `ohmyhost module ${mod}`);
    for (const match of JSON.stringify(modInputs).matchAll(/rpc:\/\/([A-Za-z][A-Za-z0-9_]*)/g)) {
      assert.ok(omhRpcs.has(match[1]), `ohmyhost module ${mod} references unknown RPC ${match[1]}`);
    }
  }
  for (const rpc of omhRpcs) {
    const rpcApi = read(`app-examples/ohmyhost/rpcs/${rpc}/api.imljson`);
    checkInputs(rpcApi, read(`app-examples/ohmyhost/rpcs/${rpc}/parameters.imljson`), `ohmyhost rpc ${rpc}`);
    assert.equal(rpcApi.endpoint, undefined, `ohmyhost rpc ${rpc} must not use endpoint delegation`);
    assert.equal(typeof rpcApi.response?.iterate, 'string', `ohmyhost rpc ${rpc} iterate must be a string`);
    assert.equal(typeof rpcApi.response?.output?.label, 'string', `ohmyhost rpc ${rpc} label must be a string`);
    assert.equal(typeof rpcApi.response?.output?.value, 'string', `ohmyhost rpc ${rpc} value must be a string`);
  }
  const copiedSnippets = checkSnippetManifest(root, json);
  for (const value of json.values()) checkParameterValidation(value);
  checkRegressionContracts(read);
  checkInputs(read('copied-snippets/requests/message-request.imljson'), read('copied-snippets/requests/message-inputs.imljson'), 'copied message');
  checkFlatOutput(read('copied-snippets/requests/message-request.imljson').response.output,
    read('copied-snippets/requests/message-interface.imljson'), undefined, 'copied message');
  return { jsonFiles: json.size, copiedSnippets };
}

export function runHelperTests(root = DEFAULT_EXAMPLES) {
  // An outer node:test runner sets this; inheriting it suppresses nested tests' reporting.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', join(root, 'custom-iml/default-if-null.test.mjs')], {
    cwd: root, encoding: 'utf8', timeout: 30000, env,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`Helper unit tests failed:\n${result.error?.message ?? ''}${result.stdout ?? ''}${result.stderr ?? ''}`);
  }
  return result.stdout;
}

function main() {
  const args = process.argv.slice(2);
  assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--examples-root'),
    'Usage: node scripts/check-custom-app-examples.mjs [--examples-root PATH]');
  const root = args.length ? resolve(args[1]) : DEFAULT_EXAMPLES;
  const result = validateExamples(root);
  process.stdout.write(runHelperTests(root));
  console.log(`Checked ${result.jsonFiles} JSON files and ${result.copiedSnippets} indexed snippets. Offline static/unit only; no Make/provider runtime.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(`Example check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
