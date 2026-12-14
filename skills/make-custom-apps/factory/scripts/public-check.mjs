// Opt-in: use only the two fixed public Hacker News routes. Never fetch a generated URL.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from './factory.mjs';
import { replay } from './replay.mjs';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';

const example = (ext) => fileURLToPath(new URL('../examples/hacker-news.' + ext, import.meta.url));
const options = { docs: example('md'), policy: example('policy.json'), fixtures: example('traces.yaml') };
const expected = {
  getMaxItem: 'https://hacker-news.firebaseio.com/v0/maxitem.json',
  getStory: 'https://hacker-news.firebaseio.com/v0/item/8863.json',
};
async function run() {
  assert.deepEqual(process.argv.slice(2), ['--public']);
  const { files, contract, report } = await build(options);
  assert.equal(report.status, 'fixture-matched');
  const traces = parse(readFileSync(options.fixtures, 'utf8'));
  const actual = {};
  for (const [operation, url] of Object.entries(expected)) {
    const r = await fetch(url, {
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(r.status, 200);
    const raw = await r.text();
    assert(raw.length < 262144);
    const body = JSON.parse(raw);
    if (operation === 'getStory')
      assert(body?.id === 8863 && body.type === 'story' && typeof body.title === 'string');
    else assert(Number.isSafeInteger(body) && body > 8863);
    const headers = {};
    for (const name of ['content-type', 'retry-after'])
      if (r.headers.has(name)) headers[name] = r.headers.get(name);
    actual[operation] = { body, raw, headers };
  }
  for (const f of traces)
    if (!f.expect.error) {
      const generic = f.operation === 'arbitraryCall';
      const op = generic ? 'getMaxItem' : f.operation;
      assert.equal(f.request.url, expected[op]);
      const { raw, headers, body } = actual[op];
      f.response = { status: 200, raw, headers };
      f.expect = generic ? { statusCode: 200, headers, body } : { statusCode: 200, data: body };
    }
  const check = replay(files, contract, traces);
  assert.equal(check.issues.length, 0);
  console.log(
    '2 public GET responses checked, 3 simulated Endpoint/module pairs, synthetic errors. No Make runtime.',
  );
}
run().catch(() => {
  console.error('Expected --public and two valid Hacker News responses. No bypass or automatic retries.');
  process.exitCode = 1;
});
