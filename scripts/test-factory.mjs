#!/usr/bin/env node
// Integration check for the packaged compiler. Only its locked tool dependencies are installed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkEndpointModule } from './check-custom-app-examples.mjs';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'make-factory-')));
const read = path => JSON.parse(readFileSync(path, 'utf8'));
try {
  const archive = join(scratch, 'skill.zip');
  const builder = fileURLToPath(new URL('./build-skill.py', import.meta.url));
  const project = join(scratch, 'skill copy');
  const env = { PATH: process.env.PATH, HOME: scratch, TMPDIR: scratch, LANG: 'C', LC_ALL: 'C' };
  const isolated = { cwd: scratch, env, timeout: 60000, encoding: 'utf8' };
  execFileSync('python3', ['-I', '-B', builder, '--output', archive], isolated);
  execFileSync('python3', ['-I', '-B', '-m', 'zipfile', '-e', archive, scratch], isolated);
  const skill = join(scratch, 'make-custom-apps');
  const prepare = join(skill, 'factory/prepare.mjs');
  const cwd = execFileSync(process.execPath, [prepare, project], isolated).trim();
  assert.equal(cwd, join(project, 'factory'));
  for (const dest of [project, join(skill, 'generated')]) {
    assert.throws(() => execFileSync(process.execPath, [prepare, dest], { ...isolated, stdio: 'pipe' }));
  }
  const run = (binary, args, stdio = 'inherit') => execFileSync(binary, args, {
    cwd, env, stdio, encoding: 'utf8', timeout: 180000,
  });
  run('npm', ['ci', '--ignore-scripts', '--no-fund', '--no-audit']);
  run('npm', ['test', '--ignore-scripts']);
  const out = join(scratch, 'examples');
  const args = ['scripts/loop.mjs', '--jobs', 'examples', '--out', out, '--strict'];
  run(process.execPath, args);
  run(process.execPath, [...args, '--verify']);

  const jobs = readdirSync(join(cwd, 'examples')).filter(name => name.endsWith('.job.json'));
  assert.ok(jobs.length > 0);
  let pairs = 0;
  let sections = 0;
  for (const job of jobs) {
    const dir = join(out, job.slice(0, -9));
    const decision = read(join(dir, 'decision.json'));
    assert.equal(decision.status, 'fixture-matched');
    assert.equal(decision.releaseAllowed, false);
    const attempt = join(dir, decision.attempts.at(-1).folder);
    const report = read(join(attempt, 'report.json'));
    assert.equal(report.live, false);
    assert.deepEqual(report.issues, []);
    const app = join(attempt, 'app');
    const operations = read(join(app, 'app.json')).operations;
    const inputs = new Map(operations.map(({ name }) => [name,
      read(join(app, 'endpoints', name, 'inputParameters.imljson'))]));
    assert.ok(inputs.has('arbitraryCall'));
    for (const op of operations) {
      const module = read(join(app, 'modules', op.moduleName ?? op.name, 'api.imljson'));
      assert.equal(module.endpoint, op.name);
      checkEndpointModule(module, inputs, job + ' ' + op.name);
      pairs++;
    }
    const result = JSON.parse(run(process.execPath, ['../references/editor-schemas/validate.mjs', app, '--json'], 'pipe'));
    sections += result.validated;
    assert.deepEqual(result, { validated: report.sections, withWarnings: 0, unparseable: [], notValidated: [], warnings: [] });
  }
  console.log('Checked', sections, 'editor sections and', pairs, 'Endpoint/module pairs across', jobs.length, 'fixture jobs. No Make or provider calls.');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
