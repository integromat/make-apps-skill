// A deliberately bounded OpenAPI subset. Resolve JSON pointers in memory only.
// Dropping an operation is always accompanied by a diagnostic, never a guess.
import { createHash } from 'node:crypto';

const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const owns = (v, k) => Object.hasOwn(v, k);
const primitive = new Set(['string', 'boolean', 'integer', 'number']);
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const token = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;
const wire = /^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/;
const safeText = (s) =>
  typeof s === 'string' && !!s.trim() && !/[\x00-\x1f\x7f]|\{\{|\}\}/.test(s) && s.length <= 160;
const compact = (s) => s.toLowerCase().replace(/[-_]/g, '');
const transport =
  /^(?:host|authority|contentlength|contenttype|transferencoding|connection|keepalive|proxy.*|cookie|setcookie|accept|te|expect|upgrade|trailer|forwarded|xforwarded.*|xhttpmethodoverride|methodoverride|useragent|origin|referer|baseurl|connectionid|__proto__)$/;
const credentials =
  /(?:auth(?:orization|entication)?|apikey|accesskey|secret(?:key)?|password|passwd|token|credentials?|signature|sessionid|privatekey)$/;
const credential = (k) =>
  k === 'key' || (credentials.test(k) && !/^(?:next|prev|previous)?pagetoken$/.test(k));
// Names a reviewer may accept as provider JSON fields through policy.fields.
// They stay blocked as query, header and path names, where they usually carry credentials.
const ambiguous = new Set(['key']);
function reviewedFields(fields = []) {
  if (!Array.isArray(fields) || !fields.every((f) => ambiguous.has(f))) throw Error('POLICY_FIELD');
  return new Set(fields);
}
const methods = new Set(['get', 'post', 'put', 'patch', 'delete']);
const pathInfo = new Set(['summary', 'description', 'parameters', 'servers']);
const schemaKeys = new Set(
  (
    'type properties items additionalProperties required enum minLength maxLength minimum maximum ' +
    'exclusiveMinimum exclusiveMaximum minItems maxItems uniqueItems minProperties maxProperties multipleOf pattern format ' +
    'nullable readOnly writeOnly title description default example examples deprecated externalDocs'
  ).split(' '),
);

class Gap extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
function requireThat(ok, code, message) {
  if (!ok) throw new Gap(code, message);
}

function safePath(path, templated) {
  if (typeof path !== 'string' || path.length > 1024 || !path.startsWith('/') || path.includes('//'))
    return false;
  return path
    .slice(1)
    .split('/')
    .every((s) => {
      if (templated && /^\{[A-Za-z_][A-Za-z0-9_]{0,62}\}\.json$/.test(s)) return true;
      if (templated && s.startsWith('{') && s.endsWith('}')) return token.test(s.slice(1, -1));
      return /^[A-Za-z0-9._~-]*$/.test(s) && !s.includes('..') && s !== '.';
    });
}

function origin(servers) {
  const err = ['SERVER_UNSUPPORTED', 'Specify a single fixed public HTTPS API server and version prefix.'];
  requireThat(Array.isArray(servers) && servers.length === 1 && record(servers[0]), ...err);
  const raw = servers[0].url;
  requireThat(
    typeof raw === 'string' &&
      /^https:\/\/[a-zA-Z0-9.-]+(:443)?(\/|$)/.test(raw) &&
      !/[\x00-\x20\x7f\\?#%{}]/.test(raw) &&
      URL.canParse(raw),
    ...err,
  );
  const u = new URL(raw);
  const host = u.hostname;
  requireThat(
    host.length <= 253 &&
      host.includes('.') &&
      host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) &&
      !/\.(?:[0-9]+|localhost|local|internal|localdomain|corp|lan|home|onion|arpa)$/.test(host) &&
      !/(^|\.)localhost\./.test(host),
    ...err,
  );
  // Inspect the unparsed path. URL normalizes dot segments before exposing pathname.
  const path = raw.replace(/^https:\/\/[^/]+/, '') || '/';
  requireThat(safePath(path, false), ...err);
  return u.origin + path.replace(/\/$/, '');
}

function decoder(document, fields) {
  const sensitive = (k) => !fields.has(k) && credential(compact(k));
  let remaining = 20000;
  function resolve(value) {
    const seen = new Set();
    while (record(value) && owns(value, '$ref')) {
      const ref = value.$ref;
      const err = ['REF_UNSUPPORTED', 'Use a resolvable local reference without cycles or overrides.'];
      requireThat(
        typeof ref === 'string' &&
          /^#\//.test(ref) &&
          ref.length <= 512 &&
          seen.size < 24 &&
          !seen.has(ref) &&
          !/~(?![01])/.test(ref) &&
          Object.keys(value).every((k) => ['$ref', 'summary', 'description'].includes(k)),
        ...err,
      );
      seen.add(ref);
      value = document;
      for (const raw of ref.slice(2).split('/')) {
        const name = raw.replaceAll('~1', '/').replaceAll('~0', '~');
        requireThat(record(value) && !forbidden.has(name) && owns(value, name), ...err);
        value = value[name];
      }
    }
    return value;
  }

  function schema(source, input, ancestors = new Set()) {
    requireThat(
      --remaining >= 0 && ancestors.size <= 8,
      'LIMIT_EXCEEDED',
      'Schema expansion exceeded the review limit.',
    );
    const raw = resolve(source);
    const err = [
      'SCHEMA_UNSUPPORTED',
      'Use a typed JSON schema with explicit properties or array items and supported constraints.',
    ];
    requireThat(record(raw), ...err);
    requireThat(!ancestors.has(raw), 'REF_UNSUPPORTED', 'Recursive schemas need a bounded representation.');
    requireThat(
      Object.keys(raw).every((k) => schemaKeys.has(k) || k.startsWith('x-')),
      ...err,
    );
    requireThat(!raw.nullable && !(input && raw.readOnly) && !raw.writeOnly, ...err);
    const type = owns(raw, 'type') ? raw.type : raw.properties ? 'object' : undefined;
    requireThat(primitive.has(type) || type === 'object' || type === 'array', ...err);
    const result = { type };
    const nested = (item) => schema(item, input, new Set(ancestors).add(raw));
    if (type === 'object') {
      const props = owns(raw, 'properties') ? raw.properties : {};
      requireThat(record(props) && Object.keys(props).length <= 256, ...err);
      result.properties = {};
      for (const [k, v] of Object.entries(props)) {
        requireThat(
          (input ? token : wire).test(k) &&
            !forbidden.has(k.toLowerCase()) &&
            !sensitive(k) &&
            !['cookie', 'setcookie'].includes(compact(k)),
          'SCHEMA_UNSUPPORTED',
          'Review sensitive or unsafe JSON field names before mapping.',
        );
        result.properties[k] = nested(v);
      }
      if (owns(raw, 'required')) {
        requireThat(
          Array.isArray(raw.required) &&
            new Set(raw.required).size === raw.required.length &&
            raw.required.every((k) => typeof k === 'string' && owns(props, k)),
          ...err,
        );
        if (raw.required.length) result.required = [...raw.required];
      }
      if (owns(raw, 'additionalProperties')) {
        result.additionalProperties =
          typeof raw.additionalProperties === 'boolean'
            ? raw.additionalProperties
            : nested(raw.additionalProperties);
      }
    } else {
      requireThat(!['required', 'properties', 'additionalProperties'].some((k) => owns(raw, k)), ...err);
    }
    if (type === 'array') result.items = nested(raw.items);
    else requireThat(!owns(raw, 'items'), ...err);
    if (owns(raw, 'enum')) {
      requireThat(
        primitive.has(type) &&
          Array.isArray(raw.enum) &&
          raw.enum.length > 0 &&
          raw.enum.length <= 512 &&
          new Set(raw.enum).size === raw.enum.length &&
          raw.enum.every((v) =>
            type === 'integer'
              ? Number.isSafeInteger(v)
              : typeof v === type &&
                (type === 'string' ? v === '' || safeText(v) : type === 'boolean' || Number.isFinite(v)),
          ),
        ...err,
      );
      result.enum = [...raw.enum];
    }
    for (const [dimension, kind] of [
      ['Length', 'string'],
      ['Items', 'array'],
      ['Properties', 'object'],
    ]) {
      for (const key of ['min' + dimension, 'max' + dimension]) {
        if (!owns(raw, key)) continue;
        requireThat(type === kind && Number.isSafeInteger(raw[key]) && raw[key] >= 0, ...err);
        result[key] = raw[key];
      }
      requireThat(!(result['min' + dimension] > result['max' + dimension]), ...err);
    }
    for (const key of ['minimum', 'maximum', 'multipleOf', 'exclusiveMinimum', 'exclusiveMaximum']) {
      if (!owns(raw, key)) continue;
      requireThat(type === 'number' || type === 'integer', ...err);
      if (
        key.startsWith('exclusive') &&
        typeof raw[key] === 'boolean' &&
        document.openapi.startsWith('3.0.')
      ) {
        const bound = key.slice(9).toLowerCase();
        if (raw[key]) {
          requireThat(Number.isFinite(raw[bound]), ...err);
          result[key] = raw[bound];
          delete result[bound];
        }
      } else {
        requireThat(Number.isFinite(raw[key]) && (key !== 'multipleOf' || raw[key] > 0), ...err);
        result[key] = raw[key];
      }
    }
    requireThat(
      !(
        result.minimum > result.maximum ||
        result.exclusiveMinimum >= result.exclusiveMaximum ||
        result.exclusiveMinimum >= result.maximum ||
        result.minimum >= result.exclusiveMaximum
      ),
      ...err,
    );
    if (owns(raw, 'uniqueItems')) {
      requireThat(type === 'array' && typeof raw.uniqueItems === 'boolean', ...err);
      result.uniqueItems = raw.uniqueItems;
    }
    // Only admit a single bounded character class, not arbitrary package regexes.
    if (owns(raw, 'pattern')) {
      requireThat(
        type === 'string' &&
          safeText(raw.pattern) &&
          /^\^\[[a-zA-Z0-9_.-]+\](?:[+*?]|\{\d{1,4}(?:,\d{0,4})?\})?\$$/.test(raw.pattern),
        ...err,
      );
      try {
        new RegExp(raw.pattern, 'u');
      } catch {
        throw new Gap(...err);
      }
      result.pattern = raw.pattern;
    }
    if (owns(raw, 'format')) {
      requireThat(
        ['int32', 'int64', 'float', 'double', 'date-time', 'date', 'uuid', 'email', 'uri'].includes(
          raw.format,
        ),
        ...err,
      );
      result.format = raw.format;
    }
    return result;
  }

  const schemes = document.components?.securitySchemes;
  function policy(security) {
    const unknown = [
      'AUTH_UNKNOWN',
      'Select one declared authentication scheme or explicitly declare public access.',
    ];
    const unsupported = [
      'AUTH_UNSUPPORTED',
      'Review scopes, combined credentials, or unsupported authentication.',
    ];
    if (security === undefined) {
      requireThat(schemes === undefined, ...unknown);
      return { id: null, auth: { type: 'none' } };
    }
    requireThat(Array.isArray(security), ...unknown);
    requireThat(security.length <= 1, ...unsupported);
    if (!security.length) return { id: null, auth: { type: 'none' } };
    const requirement = security[0];
    requireThat(record(requirement), ...unknown);
    const ids = Object.keys(requirement);
    if (!ids.length) return { id: null, auth: { type: 'none' } };
    requireThat(ids.length === 1, ...unsupported);
    const id = ids[0];
    requireThat(record(schemes) && owns(schemes, id) && !forbidden.has(id), ...unknown);
    requireThat(Array.isArray(requirement[id]) && !requirement[id].length, ...unsupported);
    const scheme = resolve(schemes[id]);
    requireThat(record(scheme), ...unknown);
    if (
      scheme.type === 'http' &&
      typeof scheme.scheme === 'string' &&
      /^(basic|bearer)$/i.test(scheme.scheme)
    )
      return { id, auth: { type: scheme.scheme.toLowerCase() } };
    requireThat(
      scheme.type === 'apiKey' &&
        ['header', 'query'].includes(scheme.in) &&
        typeof scheme.name === 'string' &&
        /^[a-zA-Z]/.test(scheme.name) &&
        wire.test(scheme.name) &&
        !forbidden.has(scheme.name.toLowerCase()) &&
        !transport.test(compact(scheme.name)),
      ...unsupported,
    );
    return { id, auth: { type: 'apiKey', in: scheme.in, name: scheme.name } };
  }

  function inputs(path, item, op, auth) {
    const err = [
      'PARAMETER_UNSUPPORTED',
      'Review path placeholders, serialization, duplicate names or reserved credential and transport fields.',
    ];
    const merged = new Map();
    for (const level of [item, op]) {
      if (!owns(level, 'parameters')) continue;
      requireThat(Array.isArray(level.parameters) && level.parameters.length <= 200, ...err);
      const seen = new Set();
      for (const src of level.parameters) {
        const p = resolve(src);
        requireThat(
          record(p) && ['query', 'path', 'header'].includes(p.in) && typeof p.name === 'string',
          ...err,
        );
        const key = p.in + ':' + (p.in === 'header' ? p.name.toLowerCase() : p.name);
        requireThat(!seen.has(key), ...err);
        seen.add(key);
        merged.set(key, p);
      }
    }
    const names = new Set(),
      parameters = [];
    function add(name, where, required, shape, root = false) {
      const k = compact(name);
      requireThat(
        (where === 'header' ? wire : token).test(name) &&
          !forbidden.has(name.toLowerCase()) &&
          !transport.test(k) &&
          !(where === 'body' && !root ? sensitive(name) : credential(k)) &&
          !names.has(k) &&
          (!auth.name || compact(auth.name) !== k),
        ...err,
      );
      names.add(k);
      parameters.push({ name, in: where, required, ...(root ? { root } : {}), schema: shape });
    }
    const slots = new Set(Array.from(path.matchAll(/\{([^}]+)\}/g), (m) => m[1]));
    for (const p of merged.values()) {
      requireThat(
        (!owns(p, 'required') || typeof p.required === 'boolean') &&
          (!owns(p, 'style') || p.style === (p.in === 'query' ? 'form' : 'simple')) &&
          !p.allowReserved &&
          !p.allowEmptyValue &&
          !owns(p, 'content'),
        ...err,
      );
      if (p.in === 'path') requireThat(p.required === true && slots.delete(p.name), ...err);
      const shape = schema(p.schema, true);
      requireThat(primitive.has(shape.type) && (p.in !== 'header' || shape.type === 'string'), ...err);
      add(p.name, p.in, p.required === true, shape);
    }
    requireThat(!slots.size, ...err);
    if (owns(op, 'requestBody')) {
      const body = resolve(op.requestBody);
      const why = [
        'BODY_UNSUPPORTED',
        'Use a JSON object, or a required array of such objects, with unambiguous fields and requiredness.',
      ];
      requireThat(
        record(body) &&
          (!owns(body, 'required') || typeof body.required === 'boolean') &&
          record(body.content?.['application/json']) &&
          !body.content['application/json'].encoding,
        ...why,
      );
      const spec = schema(body.content['application/json'].schema, true);
      const fixed = (o) =>
        o.type === 'object' &&
        Object.keys(o.properties).length > 0 &&
        !o.additionalProperties &&
        !owns(o, 'minProperties') &&
        !owns(o, 'maxProperties');
      if (spec.type === 'array') {
        // The whole array is one reviewed input, sent unchanged as the request body.
        requireThat(body.required === true && fixed(spec.items), ...why);
        add('body', 'body', true, spec, true);
      } else {
        requireThat(fixed(spec) && (!spec.required?.length || body.required === true), ...why);
        for (const [name, shape] of Object.entries(spec.properties))
          add(name, 'body', spec.required?.includes(name) ?? false, shape);
      }
    }
    return parameters;
  }

  function output(op, method) {
    const err = [
      'RESPONSE_UNSUPPORTED',
      'Choose one explicit successful JSON response, or a 204 without content for a write. Other media types need review.',
    ];
    requireThat(record(op.responses), ...err);
    const statuses = Object.keys(op.responses).filter((k) => /^2\d\d$/.test(k));
    requireThat(statuses.length === 1 && statuses[0] !== '205' && !owns(op.responses, '2XX'), ...err);
    const status = Number(statuses[0]),
      success = resolve(op.responses[status]);
    requireThat(record(success), ...err);
    if (status === 204) {
      requireThat(method !== 'get' && !owns(success, 'content'), ...err);
      return { status, response: {} };
    }
    if (!owns(success, 'content')) return { status, response: {} };
    const content = success.content;
    requireThat(
      record(content) && Object.keys(content).length === 1 && record(content['application/json']),
      ...err,
    );
    const media = content['application/json'];
    const raw = owns(media, 'schema') ? resolve(media.schema) : {};
    requireThat(record(raw), ...err);
    if (!Object.keys(raw).length) return { status, response: {} };
    const response = schema(raw, false);
    return { status, response };
  }
  return { resolve, policy, inputs, output };
}

function operationId(path, method) {
  const words = path.match(/[a-zA-Z0-9]+/g) ?? ['Root'];
  const name = method + words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  return name.length <= 62
    ? name
    : name.slice(0, 49) +
        '_' +
        createHash('sha256')
          .update(method + path)
          .digest('hex')
          .slice(0, 12);
}

export function normalize(document, options = {}) {
  const fields = reviewedFields(options.fields);
  const contract = { title: '', version: '', baseUrl: '', auth: { type: 'none' }, operations: [] };
  const issues = [];
  const issue = (code, location, message) => issues.push({ code, location, message });
  const catchGap = (location, error) => {
    if (!(error instanceof Gap)) throw error;
    issue(error.code, location, error.message);
  };
  if (
    !record(document) ||
    typeof document.openapi !== 'string' ||
    !/^3\.[01]\.\d+$/.test(document.openapi) ||
    !safeText(document.info?.title) ||
    !safeText(document.info?.version) ||
    !record(document.paths)
  ) {
    issue('DOCUMENT_INVALID', '#', 'Expected OpenAPI 3.0 or 3.1 with info.title, info.version and paths.');
    return { contract, issues };
  }
  contract.title = document.info.title;
  contract.version = document.info.version;
  const { resolve, policy, inputs, output } = decoder(document, fields);
  const candidates = [];
  let primary;
  try {
    if (owns(document, 'webhooks'))
      issue(
        'CALLBACK_UNSUPPORTED',
        '#/webhooks',
        'Review webhook registration, event verification and cleanup separately.',
      );
    contract.baseUrl = origin(document.servers);
    if (owns(document, 'security')) primary = policy(document.security);
    requireThat(
      Object.keys(document.paths).length <= 1000,
      'LIMIT_EXCEEDED',
      'Split large specifications for review.',
    );
  } catch (e) {
    catchGap('#', e);
    return { contract, issues };
  }
  for (const [idx, [path, source]] of Object.entries(document.paths).entries()) {
    if (path.startsWith('x-')) continue;
    if (!safePath(path, true)) {
      issue(
        'PATH_UNSUPPORTED',
        '#/paths/' + idx,
        'Use a relative path with complete segment placeholders, no query string or traversal.',
      );
      continue;
    }
    const loc = '#/paths/' + path.replaceAll('~', '~0').replaceAll('/', '~1');
    let item;
    try {
      item = resolve(source);
      requireThat(record(item), 'PATH_UNSUPPORTED', 'Expected a path item.');
      if (owns(item, 'servers'))
        requireThat(
          origin(item.servers) === contract.baseUrl,
          'SERVER_UNSUPPORTED',
          'Path server differs from the app server.',
        );
    } catch (e) {
      catchGap(loc, e);
      continue;
    }
    for (const [method, op] of Object.entries(item)) {
      if (pathInfo.has(method) || method.startsWith('x-')) continue;
      const at = methods.has(method) ? loc + '/' + method : loc;
      try {
        requireThat(
          methods.has(method) && record(op),
          'METHOD_UNSUPPORTED',
          'Review unsupported operation or method.',
        );
        requireThat(
          !owns(op, 'callbacks'),
          'CALLBACK_UNSUPPORTED',
          'Review subscription and callback delivery separately.',
        );
        requireThat(
          method !== 'get' || !owns(op, 'requestBody'),
          'BODY_UNSUPPORTED',
          'GET bodies need review.',
        );
        if (owns(op, 'servers'))
          requireThat(
            origin(op.servers) === contract.baseUrl,
            'SERVER_UNSUPPORTED',
            'Operation server differs from the app server.',
          );
        const selected = owns(op, 'security') ? policy(op.security) : (primary ?? policy(undefined));
        requireThat(
          !primary || selected.id === primary.id,
          'AUTH_CONFLICT',
          'The operation overrides the shared authentication policy.',
        );
        const id = owns(op, 'operationId') ? op.operationId : operationId(path, method);
        requireThat(
          typeof id === 'string' &&
            /^[A-Za-z][A-Za-z0-9_]{1,61}$/.test(id) &&
            !['makeapicall', 'arbitrarycall', 'constructor', 'prototype'].includes(id.toLowerCase()),
          'OPERATION_COLLISION',
          'Choose a unique, non-reserved operation ID.',
        );
        const parameters = inputs(path, item, op, selected.auth);
        const { status, response } = output(op, method);
        if (
          status !== 204 &&
          (!response.type ||
            (response.type === 'object' &&
              !Object.keys(response.properties).length &&
              !record(response.additionalProperties) &&
              response.additionalProperties !== false))
        )
          issue(
            'RESPONSE_UNKNOWN',
            at,
            'Missing JSON response schema. Supply independent response evidence.',
          );
        const operation = {
          id,
          label: safeText(op.summary) ? op.summary : id,
          method: method.toUpperCase(),
          path,
          parameters,
          response,
          status,
        };
        candidates.push({ operation, selected, at });
      } catch (e) {
        catchGap(at, e);
      }
    }
  }
  const auths = new Set(candidates.map((v) => v.selected.id));
  const counts = new Map();
  const route = (op) => op.method + ' ' + op.path.replace(/\{[^}]+\}/g, '{}');
  for (const { operation } of candidates) {
    for (const key of [operation.id.toLowerCase(), route(operation)])
      counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (auths.size > 1)
    issue('AUTH_CONFLICT', '#/paths', 'Split operations that require different credential schemes.');
  else {
    contract.auth = (primary ?? candidates[0]?.selected)?.auth ?? contract.auth;
    for (const { operation, at } of candidates) {
      if (counts.get(operation.id.toLowerCase()) > 1 || counts.get(route(operation)) > 1)
        issue('OPERATION_COLLISION', at, 'Duplicate operation ID or equivalent templated path.');
      else contract.operations.push(operation);
    }
  }
  if (!contract.operations.length && !issues.length)
    issue('DOCUMENT_INVALID', '#/paths', 'No operations found.');
  return { contract, issues };
}
