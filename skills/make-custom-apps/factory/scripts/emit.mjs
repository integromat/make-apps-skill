// Make editor sources. Release state is never inferred from a compile.
import { readFileSync, readdirSync } from 'node:fs';
import { Ajv } from 'ajv';
import { sep } from 'node:path';
import { schemaFor } from '../../references/editor-schemas/validate.mjs';

const schemaDir = new URL('../../references/editor-schemas/', import.meta.url);
const ajv = new Ajv({ strict: false, unicodeRegExp: false, allErrors: false });
for (const n of readdirSync(schemaDir).filter((x) => x.endsWith('.json')))
  ajv.addSchema(JSON.parse(readFileSync(new URL(n, schemaDir), 'utf8')), n);

const word = /^[a-zA-Z][a-zA-Z0-9_]{0,62}$/;
const pathSafe = /^[a-zA-Z0-9_~./{}@-]+$/;
const authLike =
  /^(?:authorization|password|api[-_]?key|cookie|secret|access[-_]?token|connectionId|__proto__|prototype|constructor)$/i;
const label = (key) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
const masks = [
  'request.url',
  'request.headers',
  'request.body',
  'request.qs',
  'response.headers',
  'response.body',
];
const safe = { followRedirects: false, followAllRedirects: false, log: { sanitize: masks } };
const error = { message: '[{{statusCode}}] Provider request failed.' };
const ref = (name) => '{{parameters.' + name + '}}';
const types = {
  string: 'text',
  integer: 'number',
  number: 'number',
  object: 'collection',
  array: 'array',
  boolean: 'boolean',
};

function form(schema, depth = 0) {
  if (depth > 8) throw Error('SCHEMA_DEPTH');
  const type = types[schema?.type] ?? 'any';
  if (type === 'collection') {
    const props = Object.entries(schema.properties ?? {});
    if (!props.length) return { type: 'any' };
    return {
      type,
      spec: props.map(([name, child]) => ({
        name,
        label: label(name),
        ...form(child, depth + 1),
        ...(schema.required?.includes(name) ? { required: true } : {}),
      })),
    };
  }
  if (type === 'array') return { type, spec: form(schema.items, depth + 1) };
  return { type };
}

// Regular Endpoints return the resource itself. A root scalar or array has no
// property name. Only a scenario bundle needs a named field for such a value.
function resourceFields(schema) {
  if (!schema?.type) return [];
  const field = form(schema);
  return schema.type === 'object' ? (field.spec ?? []) : [field];
}

function referenceUrl(value) {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^https:\/\/[a-zA-Z0-9.-]+(?:\/[a-zA-Z0-9._~/-]*)?$/.test(value) ||
    !URL.canParse(value) ||
    /\/\.{1,2}(?:\/|$)/.test(value)
  )
    throw Error('UNSAFE_REFERENCE');
  const host = new URL(value).hostname;
  if (
    !host.includes('.') ||
    host.split('.').some((part) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) ||
    /\.(?:[0-9]+|localhost|local|internal|localdomain|corp|lan|home|onion|arpa)$/.test(host)
  )
    throw Error('UNSAFE_REFERENCE');
  return value;
}

function credential(auth, context) {
  const key = '{{' + context + '.key}}';
  const headers = {},
    qs = {};
  if (auth.type === 'bearer') headers.Authorization = 'Bearer ' + key;
  else if (auth.type === 'basic')
    headers.Authorization = 'Basic {{base64(' + context + ".user + ':' + " + context + '.key)}}';
  else if (auth.type === 'apiKey') {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(auth.name) || !['header', 'query'].includes(auth.in))
      throw Error('UNSAFE_AUTH');
    (auth.in === 'header' ? headers : qs)[auth.name] = key;
  } else if (auth.type !== 'none') throw Error('UNSUPPORTED_AUTH');
  return { headers, qs };
}
function wireName(p) {
  if (authLike.test(p.name) || !/^[a-zA-Z_][\w-]{0,62}$/.test(p.name)) throw Error('UNSAFE_FIELD');
  return p.name.replaceAll('-', '_');
}
const noArgs = (op) =>
  op?.method === 'GET' &&
  !op.parameters.some((p) => p.required || p.in === 'path') &&
  !/[{}]/.test(op.path) &&
  !/\/(delete|send|publish|restart|revoke|logout|remove|trigger|start|signout)(?:\/|$)/i.test(op.path);

export function emit(contract, policy = {}, initialIssues = []) {
  const { operations, baseUrl, auth } = contract;
  const issues = [...initialIssues];
  const issue = (code, location, message) => issues.push({ code, location, message });
  const files = {};
  if (!operations.length) return { files, issues };
  const name =
    policy.name ||
    contract.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 62);
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(name)) throw Error('APP_NAME_REQUIRED');
  const byId = new Map(operations.map((op) => [op.id, op]));
  const known = new Set(['name', 'effects', 'probe', 'generic', 'samples', 'lists', 'reference', 'fields']);
  if (Object.keys(policy).some((k) => !known.has(k))) throw Error('POLICY_KEY');
  const reference = policy.reference === undefined ? undefined : referenceUrl(policy.reference);
  for (const key of ['effects', 'samples', 'lists'])
    for (const id of Object.keys(policy[key] ?? {}))
      if (!byId.has(id))
        issue(
          'UNKNOWN_POLICY_OPERATION',
          'policy.' + key,
          'Policy references an omitted or unknown operation. Check the source diagnostics.',
        );
  const hasAuth = auth.type !== 'none';
  const bound = hasAuth ? { connection: 'provider' } : {};
  const manifest = {
    name,
    label: label(name),
    theme: '#34568B',
    description: 'Private API draft for ' + label(name) + '.',
    stage: 'draft',
    connections: [],
    operations: [],
    rpcs: [],
    triggers: [],
    webhooks: [],
  };
  const { headers, qs } = credential(auth, 'connection');
  files['base.imljson'] = { baseUrl, headers, ...safe, response: { error } };
  const effect = (op) => policy.effects?.[op.id];
  const approvedRead = (op) => noArgs(op) && effect(op) === 'read';
  if (hasAuth) {
    manifest.connections.push({
      name: 'provider',
      type: auth.type === 'basic' ? 'basic' : 'apikey',
      label: label(name) + ' API',
    });
    const form = [
      {
        name: 'key',
        type: 'password',
        label: auth.type === 'basic' ? 'Password' : 'API key or token',
        required: true,
      },
    ];
    if (auth.type === 'basic')
      form.unshift({ name: 'user', label: 'Username', type: 'text', required: true });
    files['connections/provider/parameters.imljson'] = form;
    const probe = byId.get(policy.probe?.operation);
    const field = policy.probe?.field;
    if (
      !approvedRead(probe) ||
      !word.test(field ?? '') ||
      authLike.test(field) ||
      !Object.hasOwn(probe.response?.properties ?? {}, field) ||
      !['string', 'integer', 'number', 'boolean'].includes(probe.response.properties[field].type)
    ) {
      issue(
        'PROBE_REQUIRED',
        'connection',
        'Choose an authenticated, non-billable read without required inputs and a documented identity field. No connection request emitted.',
      );
    } else {
      files['connections/provider/api.imljson'] = {
        url: baseUrl + probe.path,
        method: 'GET',
        ...credential(auth, 'parameters'),
        ...safe,
        response: {
          type: 'json',
          valid: {
            condition:
              '{{statusCode === ' +
              probe.status +
              ' && body.' +
              field +
              ' != null && body != null && !body.error && body.success !== false && body.ok !== false}}',
            message: 'Credential check failed.',
          },
          error,
          data: Object.fromEntries(form.map((f) => [f.name, ref(f.name)])),
        },
      };
    }
  } else if (policy.probe) issue('UNEXPECTED_PROBE', 'connection', 'No matching authentication definition.');
  const reserved = new Set(['arbitrarycall', 'makeapicall', 'constructor', 'prototype', '__proto__']);
  function pair({
    id, moduleId = id, title, description, context = description,
    annotations, input, expect, output, sample, api,
  }) {
    const source = byId.get(id);
    const generic = id === 'arbitraryCall';
    const list = source?.listField;
    const declaredType = source?.response?.properties?.[list]?.type;
    const reviewed = policy.lists?.[id];
    if (reviewed !== undefined && reviewed !== list) throw Error('LIST_SOURCE_MISMATCH');
    if (list && ((declaredType && declaredType !== 'array') || (!declaredType && reviewed !== list))) {
      issue(
        'LIST_REVIEW',
        id,
        'Confirm the root property is an array and record it in lists, or supply a matching response contract.',
      );
      api.condition = false;
    }
    const op = {
      name: id,
      label: title,
      description,
      context,
      typeId: generic ? 12 : list ? 9 : 4,
      ...(moduleId !== id ? { moduleName: moduleId } : {}),
      preview: true,
      ...bound,
      annotations,
    };
    manifest.operations.push(op);
    const shape = list ? source.response?.properties?.[list]?.items : source?.response;
    const fields = list ? resourceFields(shape) : output;
    // A 204 has no resource: the module returns the Endpoint's empty object as is.
    const wrap = source?.status !== 204 && !fields.some((field) => field.name);
    const value = list ? '{{item}}' : '{{body}}';
    const example = list ? (Array.isArray(sample?.[list]) ? sample[list][0] : undefined) : sample;
    for (const [k, v] of Object.entries({ api, inputParameters: input, outputParameters: output, scope: [] }))
      files['endpoints/' + id + '/' + k + '.imljson'] = v;
    for (const [k, v] of Object.entries({
      api: {
        endpoint: id,
        ...(generic ? { condition: api.condition } : {}),
        input: generic
          ? { url: ref('url'), method: ref('method') }
          : Object.fromEntries(input.map((f) => [f.name, ref(f.name)])),
        response: {
          ...(list ? { iterate: '{{body.' + list + '}}' } : {}),
          output: wrap ? { data: value } : value,
        },
        log: { sanitize: ['response.body'] },
      },
      expect,
      parameters: [],
      interface: wrap ? [{ name: 'data', label: 'Result', ...form(shape) }] : fields,
      samples: example === undefined ? {} : wrap ? { data: example } : example,
      scope: [],
    }))
      files['modules/' + moduleId + '/' + k + '.imljson'] = v;
  }
  const effects = new Set(['read', 'create', 'update', 'delete']);
  const hints = (kind) => ({
    readOnlyHint: kind === 'read',
    destructiveHint: kind === 'delete' || kind === 'update' || !kind,
    idempotentHint: false,
    openWorldHint: false,
    arbitraryCallHint: kind === 'arbitraryCall',
  });
  for (const op of operations) {
    if (!word.test(op.id) || reserved.has(op.id.toLowerCase())) throw Error('OPERATION_ID_COLLISION');
    reserved.add(op.id.toLowerCase());
    if (
      !pathSafe.test(op.path) ||
      !op.path.startsWith('/') ||
      op.path.includes('//') ||
      op.path.includes('..')
    )
      throw Error('UNSAFE_PATH');
    const confirmed = effects.has(effect(op));
    if (!confirmed)
      issue(
        'EFFECT_REQUIRED',
        op.id,
        'Classify actual effects using provider evidence. The operation stays disabled.',
      );
    const input = [],
      expect = [],
      body = {},
      whole = [],
      query = { ...qs },
      specific = {};
    const names = new Set();
    let url = op.path;
    for (const param of op.parameters) {
      const field = wireName(param);
      if (names.has(field.toLowerCase())) throw Error('PARAMETER_COLLISION');
      names.add(field.toLowerCase());
      if (
        auth.type === 'apiKey' &&
        param.in === auth.in &&
        auth.name.toLowerCase() === param.name.toLowerCase()
      )
        throw Error('CREDENTIAL_COLLISION');
      const common = { name: field, label: label(field), required: param.required };
      const schema = structuredClone(param.schema);
      if (param.in === 'path') {
        if (!op.path.includes('{' + param.name + '}')) throw Error('UNBOUND_PARAMETER');
        url = url.replaceAll('{' + param.name + '}', '{{encodeURL(parameters.' + field + ')}}');
        if (schema.type === 'string') {
          const guard = '^(?!\\.{1,2}$)[^/\\\\?#%\\x00-\\x1f]+$';
          schema.allOf = [...(schema.allOf || []), { pattern: guard }];
          common.validate = { pattern: guard };
        }
      } else if (param.in === 'query') query[param.name] = ref(field);
      else if (param.in === 'body' && param.root) whole.push(ref(field));
      else if (param.in === 'body') body[param.name] = ref(field);
      else if (param.in === 'header') {
        if (schema.type !== 'string') throw Error('HEADER_TYPE');
        schema.allOf = [...(schema.allOf || []), { pattern: '^[^\\x00-\\x1f\\x7f]*$' }];
        specific[param.name] = ref(field);
      } else throw Error('INPUT_LOCATION');
      input.push({ name: field, label: label(field), type: 'json', required: param.required, schema });
      expect.push({ ...common, ...form(param.schema) });
    }
    if (/[{}]/.test(url.replaceAll(/\{\{encodeURL\(parameters\.\w+\)\}\}/g, ''))) throw Error('UNBOUND_PATH');
    if (op.method === 'GET' && (Object.keys(body).length || whole.length)) throw Error('GET_BODY');
    if (whole.length > 1 || (whole.length && Object.keys(body).length)) throw Error('BODY_COLLISION');
    const empty = op.status === 204;
    const api = {
      url,
      method: op.method,
      qs: query,
      headers: specific,
      ...safe,
      ...(!confirmed ? { condition: false } : {}),
      ...(op.method === 'GET'
        ? {}
        : { type: 'json', body: whole[0] ?? (Object.keys(body).length ? body : '{{undefined}}') }),
      response: {
        type: 'json',
        valid: {
          // A 204 carries no body to inspect. Its Endpoint returns an empty object.
          condition: empty
            ? '{{statusCode === 204}}'
            : '{{statusCode === ' +
              op.status +
              ' && body != null && !body.error && body.success !== false && body.ok !== false}}',
          message: 'Unexpected provider response.',
        },
        error,
        output: empty ? {} : '{{body}}',
      },
    };
    const sample = Object.hasOwn(policy.samples ?? {}, op.id) ? policy.samples[op.id] : undefined;
    pair({
      id: op.id,
      title: label(op.id),
      description: op.method + ' ' + op.path + ' on ' + baseUrl + '. Returns one provider response.',
      annotations: hints(confirmed ? effect(op) : null),
      input,
      expect,
      output: resourceFields(op.response),
      sample,
      api,
    });
    if (op.response?.type === 'array')
      issue(
        'ARRAY_REVIEW',
        op.id,
        'Check inline unwrapping of empty, singleton and multi-item arrays before using this module.',
      );
    if (
      op.parameters.some((p) => /^(cursor|after|before|offset|page|page_token)$/i.test(p.name)) ||
      Object.keys(op.response?.properties ?? {}).some((p) => /^next[_A-Z]|^next$/i.test(p))
    )
      issue(
        'PAGINATION_REVIEW',
        op.id,
        'Only a single page is mapped. Check termination, empty pages and repeated cursors.',
      );
  }
  if (policy.generic !== undefined && !Array.isArray(policy.generic)) throw Error('GENERIC_POLICY');
  const routes = (policy.generic ?? []).map((id) => byId.get(id));
  if (routes.length) {
    if (!routes.every((op) => approvedRead(op) && op.status === 200)) throw Error('GENERIC_UNSAFE');
    const paths = [...new Set(routes.map((op) => op.path))].sort();
    const examplePath = paths[0];
    const exampleId = routes.find((op) => op.path === examplePath).id;
    const example = Object.hasOwn(policy.samples ?? {}, exampleId)
      ? { statusCode: 200, headers: {}, body: policy.samples[exampleId] }
      : undefined;
    const condition =
      "{{parameters.method === 'GET' && (" +
      paths.map((p) => "parameters.url === '" + p + "'").join(' || ') +
      ') && (parameters.headers === undefined || length(keys(parameters.headers)) === 0)' +
      ' && (parameters.qs === undefined || length(keys(parameters.qs)) === 0)' +
      ' && parameters.body === undefined}}';
    const fields = [
      {
        name: 'url',
        label: 'Relative path',
        help: 'Choose a path under ' + baseUrl + ', such as ' + examplePath + '. Omit the query string.',
        required: true,
        type: 'json',
        schema: { type: 'string', enum: paths },
      },
      {
        name: 'method',
        label: 'Method',
        help: 'Only GET is allowed for the approved paths.',
        required: true,
        type: 'json',
        schema: { type: 'string', enum: ['GET'] },
      },
      {
        name: 'headers',
        label: 'Headers',
        help: 'Leave empty. These requests accept no custom headers.',
        required: false,
        type: 'json',
        schema: { type: 'object', additionalProperties: false, maxProperties: 0 },
      },
      {
        name: 'qs',
        label: 'Query string',
        help: 'Leave empty. These requests accept no custom query parameters.',
        required: false,
        type: 'json',
        schema: { type: 'object', additionalProperties: false, maxProperties: 0 },
      },
      {
        name: 'body',
        label: 'Body',
        help: 'Omit this field. These GET requests accept no body.',
        required: false,
        type: 'any',
      },
    ];
    const output = [
      { name: 'statusCode', label: 'Status code', type: 'number', help: 'HTTP status from the provider.' },
      {
        name: 'headers',
        label: 'Headers',
        type: 'collection',
        help: 'Selected response headers when present.',
        spec: [
          { name: 'content-type', label: 'Content type', type: 'text', help: 'Response media type.' },
          { name: 'retry-after', label: 'Retry after', type: 'text', help: 'When to retry the request.' },
        ],
      },
      { name: 'body', label: 'Body', type: 'any', help: 'JSON returned by the provider.' },
    ];
    pair({
      id: 'arbitraryCall',
      moduleId: 'makeApiCall',
      title: 'Make an API Call',
      description: 'Performs approved GET requests on ' + baseUrl + '.',
      context:
        'Use an approved relative path under ' + baseUrl + ', for example GET ' + examplePath +
        '. Omit headers, query parameters and body. ' +
        (reference ? 'See the API reference at ' + reference : 'The full request URL is ' + baseUrl + examplePath),
      annotations: hints('arbitraryCall'),
      input: fields,
      expect: fields.map((field) => {
        if (!field.schema?.enum) return structuredClone(field);
        const { schema, ...common } = field;
        return {
          ...common,
          type: 'select',
          options: schema.enum.map((value) => ({ label: value, value })),
        };
      }),
      output,
      sample: example,
      api: {
        method: 'GET',
        url: '{{parameters.url}}',
        condition,
        qs,
        ...safe,
        response: {
          type: 'json',
          valid: {
            condition:
              '{{statusCode === 200 && body != null && !body.error && body.success !== false && body.ok !== false}}',
            message: 'Unexpected provider response.',
          },
          error,
          output: {
            statusCode: '{{statusCode}}',
            headers: {
              'content-type': '{{headers.`content-type`}}',
              'retry-after': '{{headers.`retry-after`}}',
            },
            body: '{{body}}',
          },
        },
      },
    });
  } else
    issue(
      'GENERIC_REVIEW',
      'arbitraryCall',
      'No verified static GET paths selected. A generic operation was not generated.',
    );
  files['app.json'] = manifest;
  return { files, issues };
}

export function validateSections(files) {
  let checked = 0;
  for (const [file, value] of Object.entries(files)) {
    if (file === 'app.json') continue;
    const schema = schemaFor(file.split('/').join(sep), value);
    const validate = schema && ajv.getSchema(schema);
    if (!validate || !validate(value))
      throw Error('EDITOR_SCHEMA ' + file + ' ' + (validate?.errors?.[0]?.instancePath ?? ''));
    checked++;
  }
  return checked;
}
