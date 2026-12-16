#!/usr/bin/env node
// Run an immutable source + fixture set through at most three reviewed revisions.
// A model can propose a new policy or spec. Jobs cannot supply commands or code.
import { readFileSync, readdirSync, lstatSync, realpathSync, existsSync } from 'node:fs';
import { join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, isDeepStrictEqual as same } from 'node:util';
import { build, publish, verify } from './factory.mjs';

const must = (v, code) => {
  if (!v) throw Error(code);
};
const keys = (obj, allowed) =>
  must(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).every((k) => allowed.includes(k)),
    'INVALID_JOB',
  );
const below = (dir, name) => {
  must(
    typeof name === 'string' &&
      name.length <= 256 &&
      name.split('/').every((part) => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part)),
    'INVALID_JOB_PATH',
  );
  const target = join(dir, name);
  must(realpathSync(target) === target, 'SYMLINK_IN_JOB');
  return target;
};

function options(dir, job) {
  keys(job, ['source', 'fixtures', 'attempts']);
  keys(job.source, ['npm', 'docs', 'openapi', 'integrity', 'registry']);
  const src = job.source;
  must(
    ['npm', 'docs', 'openapi', 'registry'].filter((k) => Object.hasOwn(src, k)).length === 1,
    'JOB_SOURCE',
  );
  must(Array.isArray(job.attempts) && job.attempts.length > 0 && job.attempts.length <= 3, 'ATTEMPT_LIMIT');
  const fixed = {};
  if (src.registry) {
    must(
      typeof src.registry === 'string' &&
        /^(?:@[a-z\d_-]+\/)?[a-z\d._-]+@\d+\.\d+\.\d+$/.test(src.registry) &&
        /^sha512-[A-Za-z0-9+/]{86}==$/.test(src.integrity),
      'PIN_REQUIRED',
    );
    fixed.npm = src.registry;
    fixed.integrity = src.integrity;
  } else {
    const key = ['npm', 'docs', 'openapi'].find((k) => src[k]);
    must(key, 'JOB_SOURCE');
    fixed[key] = below(dir, src[key]);
    if (src.integrity) fixed.integrity = src.integrity;
  }
  if (job.fixtures) fixed.fixtures = below(dir, job.fixtures);
  return job.attempts.map((revision) => {
    keys(revision, ['against', 'policy']);
    const result = { ...fixed };
    for (const k of Object.keys(revision)) result[k] = below(dir, revision[k]);
    return result;
  });
}
function checks(report) {
  const codes = [...new Set(report.issues.map((i) => i.code))];
  const tasks = new Set();
  for (const code of codes) {
    if (/AUTH|CREDENTIAL|PROBE|EFFECT|GENERIC/.test(code)) tasks.add('verify-auth-effects-and-probe');
    else if (/MISSING_TRACES/.test(code)) tasks.add('supply-independent-traces');
    else if (/DRIFT|OPERATION/.test(code)) tasks.add('resolve-source-provider-difference');
    else if (/WIRE_|MISMATCH|DELEGATION|REJECTION/.test(code)) tasks.add('inspect-request-or-response');
    else if (/TRIGGER|CALLBACK|PAGINATION/.test(code)) tasks.add('review-state-and-lifecycle');
    else tasks.add('review-contract-and-source-evidence');
  }
  return [...tasks];
}
export async function iterate(dir, job) {
  const inputs = options(realpathSync(dir), job);
  const attempts = [],
    artifacts = {};
  let first;
  for (const [index, input] of inputs.entries()) {
    const { products, report } = await build(input);
    first ??= report;
    must(
      report.source.sha256 === first.source.sha256 && report.fixturesSha256 === first.fixturesSha256,
      'INPUT_CHANGED',
    );
    must(same(report.operations.slice().sort(), first.operations.slice().sort()), 'SCOPE_CHANGED');
    const folder = 'attempt-' + (index + 1);
    for (const [key, value] of Object.entries(products)) artifacts[folder + '/' + key] = value;
    const summary = {
      folder,
      status: report.status,
      checks: checks(report),
      issues: [...new Set(report.issues.map((i) => i.code))],
    };
    attempts.push(summary);
    if (
      report.status === 'fixture-matched' &&
      (input.against || !inputs.slice(index + 1).some((later) => later.against))
    )
      break;
    // A change cannot silence a recorded conflict by dropping the second source.
    if (index + 1 < inputs.length && input.against)
      must(inputs[index + 1].against === input.against, 'REFERENCE_CHANGED');
  }
  const last = attempts.at(-1);
  const decision = {
    status: last.status,
    sourceSha256: first.source.sha256,
    fixturesSha256: first.fixturesSha256,
    attempts,
    releaseAllowed: false,
    live: false,
  };
  artifacts['decision.json'] = JSON.stringify(decision, null, 2) + '\n';
  return { decision, artifacts };
}
async function main() {
  const { values: v } = parseArgs({
    options: {
      jobs: { type: 'string' },
      out: { type: 'string' },
      strict: { type: 'boolean' },
      verify: { type: 'boolean' },
    },
  });
  must(v.jobs && v.out, 'JOBS_AND_OUT_REQUIRED');
  const dir = realpathSync(v.jobs);
  const root = resolve(v.out);
  must(
    relative(dir, root).startsWith('..' + sep) && (!existsSync(root) || v.verify),
    'SEPARATE_OUTPUT_REQUIRED',
  );
  const jobs = readdirSync(dir)
    .filter((n) => n.endsWith('.job.json'))
    .sort();
  must(jobs.length > 0 && jobs.length <= 100, 'JOB_COUNT');
  const output = {};
  for (const filename of jobs) {
    const path = below(dir, filename);
    must(lstatSync(path).isFile() && lstatSync(path).size < 32768, 'JOB_FILE');
    const job = JSON.parse(readFileSync(path, 'utf8'));
    const { artifacts, decision } = await iterate(dir, job);
    const id = filename.slice(0, -9);
    must(/^[a-zA-Z0-9_-]+$/.test(id), 'JOB_ID');
    for (const [k, s] of Object.entries(artifacts)) output[id + '/' + k] = s;
    console.log(id, decision.status, 'attempts', decision.attempts.length);
    if (decision.status !== 'fixture-matched' && (v.strict || decision.status === 'blocked'))
      process.exitCode = 2;
  }
  if (!v.verify) publish(root, output);
  verify(root, output);
}
if (process.argv[1] && existsSync(process.argv[1]) && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]))
  main().catch((e) => {
    console.error(/^[A-Z_]{1,48}$/.test(e.message) ? e.message : 'INVALID_JOB_OR_INPUT');
    process.exitCode = 1;
  });
