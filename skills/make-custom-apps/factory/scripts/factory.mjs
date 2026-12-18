#!/usr/bin/env node
import { createHash } from 'node:crypto';
import {
  existsSync,
  realpathSync,
  lstatSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  renameSync,
} from 'node:fs';
import { dirname, join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { parseArgs, isDeepStrictEqual as same } from 'node:util';
import { parseDocument } from 'yaml';
import { Ajv } from 'ajv';
import { normalize } from './openapi.mjs';
import { readPackage } from './npm-source.mjs';
import { emit, validateSections } from './emit.mjs';
import { replay } from './replay.mjs';

const hash = (v) => createHash('sha256').update(v).digest('hex');
const json = (v) => JSON.stringify(v, null, 2) + '\n';
const guard = (ok, key) => {
  if (!ok) throw Error(key);
};
const safe = (str) =>
  !/(?:\bmku_[a-z0-9]{10,}|\bgh[pousr]_[a-z0-9]{15,}|-----BEGIN .*PRIVATE KEY|\bsk-[a-zA-Z0-9_-]{20,}|https?:\/\/[^/\s]+@|[\w.+-]+@[\w-]+\.[\w.-]+|\b(?:bearer|basic)\s+(?!TEST_KEY\b|VEVTVF9VU0VSOlRFU1RfS0VZ\b)[a-z0-9_.=/-]{16,})/i.test(
    str,
  );

function sourceFile(file) {
  const stat = lstatSync(file);
  guard(stat.isFile() && stat.size <= 8 * 1024 * 1024, 'NOT_A_BOUNDED_FILE');
  return readFileSync(file, 'utf8');
}
function clean(v, depth = 0) {
  guard(depth <= 60, 'DEPTH_LIMIT');
  if (typeof v === 'string') guard(safe(v), 'POTENTIAL_SECRET');
  if (v && typeof v === 'object')
    for (const [k, val] of Object.entries(v)) {
      guard(!['__proto__', 'prototype', 'constructor'].includes(k) && safe(k), 'UNSAFE_PROPERTY');
      clean(val, depth + 1);
    }
  return v;
}
function parse(raw) {
  // YAML's JSON-compatible core parser rejects duplicate mapping keys in JSON too.
  const doc = parseDocument(raw, {
    uniqueKeys: true,
    schema: 'core',
    stringKeys: true,
    strict: true,
    prettyErrors: false,
  });
  guard(!doc.errors.length && !doc.warnings.length, 'INVALID_DOCUMENT');
  return clean(doc.toJS({ maxAliasCount: 0 }));
}
function supportFile(file) {
  if (!file) return undefined;
  const text = sourceFile(file);
  const x = parse(text);
  guard(!json(x).includes('{{'), 'TEMPLATE_IN_FIXTURE');
  return x;
}
function docs(raw) {
  const specs = [
    ...raw.matchAll(/^(\x60{3,5})(?:openapi|json|ya?ml)(?:[ \t][^\r\n]*)?\r?\n([\s\S]*?)^\1[ \t]*\r?$/gm),
  ].filter((m) => /["']?openapi["']?\s*:/.test(m[2]));
  if (specs.length === 1) return { document: parse(specs[0][2]), issues: [] };
  const hints = [
    ...raw.matchAll(
      /(?:^|[\s\x60])(GET|POST|DELETE|PUT|PATCH)\s+(\/[a-zA-Z0-9.\-_/{}]{1,250})(?=[\s\x60]|$)/gm,
    ),
  ]
    .map((m) => m[1] + ' ' + m[2])
    .filter((x) => !x.includes('//') && !x.includes('..') && safe(x))
    .slice(0, 250);
  return {
    document: null,
    issues: [
      {
        code: 'DOCS_NEED_CONTRACT',
        location: 'docs',
        message:
          'Supply one reviewed OpenAPI document. Check route hints against the source, including authentication, response and effects.',
      },
    ],
    inventory: { hints: [...new Set(hints)] },
  };
}
async function load(options) {
  if (!options.npm) {
    const raw = sourceFile(options.docs ?? options.openapi);
    const input = options.docs ? docs(raw) : { document: parse(raw), issues: [] };
    return { ...input, digest: hash(raw), kind: options.docs ? 'docs' : 'openapi' };
  }
  const target = options.npm;
  if (existsSync(target) && lstatSync(target).isDirectory()) {
    guard(!options.integrity, 'INTEGRITY_FOR_ARCHIVES_ONLY');
    return { ...(await readPackage(target)), kind: 'package' };
  }
  const tmp = mkdtempSync(join(tmpdir(), 'make-source-'));
  try {
    const source = join(tmp, 'source');
    const helper = fileURLToPath(new URL('./fetch_package.py', import.meta.url));
    const args = ['-I', '-B', helper, target.endsWith('.tgz') ? resolve(target) : target, source];
    if (options.integrity) args.push('--integrity', options.integrity);
    const provenance = JSON.parse(
      execFileSync('python3', args, {
        cwd: tmp,
        env: { PATH: process.env.PATH, HOME: tmp, TMPDIR: tmp, LANG: 'C', LC_ALL: 'C' },
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60000,
        maxBuffer: 16384,
      }),
    );
    return { ...(await readPackage(source)), kind: 'package', provenance };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const identity = (o) => [
  o.method,
  o.path,
  o.parameters
    .map((p) => [p.in, p.name, p.required, p.schema, p.root === true])
    .sort((a, b) => String(a).localeCompare(String(b), 'en')),
];
export function reconcile(initial, reference) {
  const a = initial.contract,
    b = reference.contract;
  const issues = [...reference.issues];
  function drift(code, location) {
    issues.push({
      code,
      location,
      message:
        'Package and provider contracts differ. Preserve the source fixture and review the current provider evidence separately.',
    });
  }
  if (a.baseUrl !== b.baseUrl) drift('ORIGIN_DRIFT', 'server');
  const unknown = initial.issues.some((i) => i.code === 'NPM_AUTH_UNKNOWN');
  if (!same(a.auth, b.auth)) drift('AUTH_DRIFT', 'auth');
  if (unknown && !reference.explicitPublic) drift('AUTH_UNKNOWN', 'auth');
  const before = new Map(a.operations.map((o) => [o.id, o]));
  const after = new Map(b.operations.map((o) => [o.id, o]));
  for (const [id, op] of before) {
    const next = after.get(id);
    if (!next) drift('MISSING_OPERATION', id);
    else if (!same(identity(op), identity(next))) drift('REQUEST_DRIFT', id);
    else if (op.response.type && (!same(op.response, next.response) || op.status !== next.status))
      drift('RESPONSE_DRIFT', id);
  }
  for (const id of after.keys()) if (!before.has(id)) drift('EXTRA_OPERATION', id);
  if (issues.length) return { contract: a, issues: [...initial.issues, ...issues], matched: false };
  const original = initial.issues.filter(
    (i) => !['RESPONSE_UNKNOWN', 'NPM_RESPONSE_UNKNOWN', 'NPM_AUTH_UNKNOWN'].includes(i.code),
  );

  return { contract: b, issues: [...original, ...issues], matched: true };
}
const editorFiles = (files) =>
  Object.fromEntries(Object.entries(files).map(([k, v]) => ['app/' + k, json(v)]));
export async function build(options) {
  guard([options.npm, options.docs, options.openapi].filter(Boolean).length === 1, 'ONE_SOURCE_REQUIRED');
  const input = await load(options);
  const policy = supportFile(options.policy) ?? {};
  const fixtures = supportFile(options.fixtures) ?? [];
  guard(
    policy && typeof policy === 'object' && !Array.isArray(policy) && Array.isArray(fixtures),
    'INVALID_INPUT',
  );
  const source = {
    kind: input.kind,
    sha256: input.digest,
    inventory: input.inventory,
    archive: input.provenance,
  };
  if (input.document) {
    source.declared = Object.values(input.document.paths ?? {}).reduce(
      (n, item) =>
        n +
        Object.keys(item ?? {}).filter((x) => /^(get|post|patch|put|delete|options|head|trace)$/i.test(x))
          .length,
      0,
    );
  }
  const initial = input.document
    ? normalize(clean(input.document), { fields: policy.fields })
    : { contract: { operations: [] }, issues: [] };
  initial.issues.unshift(...input.issues);
  let normalized = initial;
  if (options.against) {
    const raw = sourceFile(options.against);
    const provider = parse(raw);
    normalized = reconcile(initial, {
      ...normalize(provider, { fields: policy.fields }),
      explicitPublic: Array.isArray(provider.security) && provider.security.length === 0,
    });
    source.comparison = { sha256: hash(raw), matched: normalized.matched };
  }
  const { contract } = normalized;
  // The declared root property belongs to the source node. The HTTP Endpoint
  // retains its full response, and the scenario module implements the projection.
  if (input.inventory?.kind === 'n8n' && input.document) {
    for (const op of contract.operations) {
      const field = input.document.paths[op.path]?.[op.method.toLowerCase()]?.['x-n8n-list-field'];
      if (field) op.listField = field;
    }
  }
  // Do not turn package uncertainty or a conflicting credential scheme into public actions.
  if (
    normalized.issues.some((i) =>
      [
        'NPM_AUTH_UNKNOWN',
        'NPM_CREDENTIAL_DYNAMIC',
        'AUTH_DRIFT',
        'AUTH_UNKNOWN',
        'ORIGIN_DRIFT',
        'IMPERATIVE_REVIEW',
      ].includes(i.code),
    )
  ) {
    normalized.issues.push({
      code: 'AUTH_DISABLED',
      location: 'auth',
      message: 'All requests stay disabled pending review of the target and authentication.',
    });
  }
  const issues = [...normalized.issues];
  if (!contract.operations.length && !issues.length)
    issues.push({ code: 'EMPTY_INVENTORY', location: 'source', message: 'No operations to test.' });
  // Keep the output free of narrative from untrusted source inputs.
  for (const entry of [contract, initial.contract]) for (const op of entry.operations) op.label = op.id;
  const generated = emit(contract, policy, issues);
  const { files } = generated;
  const diagnostics = generated.issues;
  if (diagnostics.some((i) => i.code === 'AUTH_DISABLED')) {
    for (const [key, api] of Object.entries(files))
      if (key.endsWith('/api.imljson') && !key.startsWith('modules/')) api.condition = false;
  }
  if (source.comparison?.matched === false)
    for (const [key, api] of Object.entries(files))
      if (key.endsWith('/api.imljson') && !key.startsWith('modules/')) api.condition = false;
  const sections = validateSections(files);
  const replayed = sections ? replay(files, contract, fixtures) : { coverage: [], issues: [] };
  diagnostics.push(...replayed.issues);
  if (sections) {
    const manifest = files['app.json'];
    guard(
      manifest.operations.filter((o) => o.typeId !== 12).length === contract.operations.length,
      'INVENTORY_MISMATCH',
    );
    if (source.inventory?.operations != null && source.inventory.operations !== contract.operations.length)
      diagnostics.push({
        code: 'INVENTORY_MISMATCH',
        location: 'source',
        message: 'Review missing or extra operations.',
      });
    const validator = new Ajv({ strict: false, validateFormats: false });
    for (const op of contract.operations) {
      if (Object.hasOwn(policy.samples ?? {}, op.id)) {
        const sample = policy.samples[op.id];
        guard(validator.validate(op.response, sample), 'INVALID_SAMPLE');
        guard(
          !/(?:token|cookie|secret|password|api[-_]?key|authorization)"\s*:/i.test(json(sample)),
          'UNSAFE_SAMPLE',
        );
      }
    }
  }
  const status = !sections
    ? 'blocked'
    : diagnostics.some((x) => x.code !== 'MISSING_TRACES')
      ? 'needs-review'
      : diagnostics.length
        ? 'draft'
        : 'fixture-matched';
  const products = { ...editorFiles(files), 'contract.json': json(contract) };
  if (input.evidence) products['source-hints.json'] = json(input.evidence);
  if (options.against) products['source-contract.json'] = json(initial.contract);
  // Never publish raw trace bodies, case inputs, environment values or arbitrary file names.
  const report = {
    format: 1,
    source,
    policySha256: hash(json(policy)),
    fixturesSha256: hash(json(fixtures)),
    status,
    live: false,
    releaseAllowed: false,
    operations: contract.operations.map((o) => o.id),
    sections,
    coverage: replayed.coverage,
    issues: diagnostics,
    hashes: Object.fromEntries(Object.entries(products).map(([n, s]) => [n, hash(s)])),
  };
  products['report.json'] = json(report);
  guard(Object.values(products).every(safe), 'POTENTIAL_SECRET');
  return { products, report, files, contract };
}

export function publish(out, products) {
  guard(!existsSync(out), 'OUTPUT_EXISTS');
  mkdirSync(dirname(out), { recursive: true });
  const tmp = mkdtempSync(join(dirname(out), '.factory-'));
  try {
    for (const [path, content] of Object.entries(products)) {
      guard(/^[\w./-]+$/.test(path) && !path.includes('..') && !path.startsWith('/'), 'UNSAFE_OUTPUT');
      const target = join(tmp, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, { mode: 0o600, flag: 'wx' });
      guard(readFileSync(target, 'utf8') === content, 'WRITE_MISMATCH');
    }
    guard(!existsSync(out), 'OUTPUT_EXISTS');
    renameSync(tmp, out);
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
}
export function verify(out, products) {
  guard(lstatSync(out).isDirectory(), 'UNSAFE_DIRECTORY');
  const seen = new Set();
  function walk(dir) {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, ent.name);
      if (ent.isDirectory()) walk(file);
      else {
        const name = relative(out, file).split(sep).join('/');
        guard(
          ent.isFile() && Object.hasOwn(products, name) && sourceFile(file) === products[name],
          'ARTIFACT_DRIFT',
        );
        seen.add(name);
      }
    }
  }
  walk(out);
  guard(seen.size === Object.keys(products).length, 'ARTIFACT_MISSING');
}

async function main() {
  const entries = Object.fromEntries(
    ['npm', 'integrity', 'openapi', 'docs', 'against', 'policy', 'fixtures', 'out'].map((k) => [
      k,
      { type: 'string' },
    ]),
  );
  const { values } = parseArgs({
    options: {
      ...entries,
      verify: { type: 'boolean' },
      strict: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'node scripts/factory.mjs (--npm dir|name@version|local.tgz | --openapi spec | --docs markdown) [--integrity sha512-…] [--against approved-spec] [--policy file] [--fixtures file] --out directory [--verify] [--strict]',
    );
    return;
  }
  guard(values.out, 'OUTPUT_REQUIRED');
  const out = resolve(values.out);
  if (values.npm && existsSync(values.npm) && lstatSync(values.npm).isDirectory()) {
    const rel = relative(resolve(values.npm), out);
    guard(rel.startsWith('..' + sep) || rel === '..', 'SEPARATE_OUTPUT_REQUIRED');
  }
  const { products, report } = await build(values);
  if (!values.verify) publish(out, products);
  verify(out, products);
  console.log(
    JSON.stringify({
      status: report.status,
      operations: report.operations.length,
      sections: report.sections,
      issues: [...new Set(report.issues.map((i) => i.code))],
      live: false,
      releaseAllowed: false,
    }),
  );
  if (report.status === 'blocked' || (values.strict && report.status !== 'fixture-matched'))
    process.exitCode = 2;
}
if (process.argv[1] && existsSync(process.argv[1]) && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]))
  main().catch((e) => {
    console.error(
      /^[A-Z_]{2,45}(?: [a-zA-Z0-9_./-]+){0,2}$/.test(e.message) ? e.message : 'INVALID_OR_UNSUPPORTED_INPUT',
    );
    process.exitCode = 1;
  });
