# Review loop

From the [prepared copy](../../references/app-factory.md#try-it-in-a-scratch-directory), use the [example job](../examples/records.job.json) to queue a new integration. Place each independent input set in a job directory and use a descriptive filename ending in `.job.json`. All paths in it are relative to that directory. Run `node scripts/loop.mjs --jobs <directory> --out <new-directory> --strict`. Repeat with `--verify` to recompile and compare the saved output byte for byte.

## Job contract

- `source` selects one of `openapi`, `docs`, `npm` for local data or `registry` for a pinned public package. Include `integrity` for registry and archive sources. Only exact stable versions are admitted to a registry queue.
- `fixtures` identifies the same independently reviewed exchanges for every attempt. Keep the fixture set fixed. A changed fixture means a new job with its own review.
- `attempts` contains one to three objects. Each can point to `policy` and an independent `against` OpenAPI file. The runner retains the attempted revisions. It stops on a fixture match once any pending independent contract comparison has run. No agent commands run from job files. The model performing the skill authors reviewable revisions. The runner itself uses no model API.
- Read `decision.json` for outcomes and tasks. A repeated mismatch is a reason to stop and collect evidence. Compare all issued and normalized request paths, including version prefixes, response formats and scopes. Source conflicts remain visible until independently reconciled. Use a new job for a deliberate vendor-specific override. Keep the original discrepancy and provenance next to it.
- Exit 0 means the requested run completed. Exit 2 means no operations or an unmet strict check. Exit 1 signals invalid input, an execution fault, output drift or an existing destination. Empty discovery cannot pass.

## Status and repair

| Status | Next step |
| --- | --- |
| blocked | Inspect source locations or route hints and supply a reviewed contract. |
| needs-review | Resolve the named diagnostic. For unsupported semantics, add a focused adapter test, then implement the narrow change. |
| draft | Provide independent positive and negative traces for every pair and credential test. |
| fixture-matched | Preserve source, policy, fixture and artifact digests. Plan explicitly scoped live verification. |

Independent review should challenge the reference itself. A wrong package path copied to both a fixture and the generator passes a self-comparison. Keep provider-vs-source drift separate from generator-vs-source drift. Traces are strongest when captured by a credential owner on a safe test account and sanitized to the published fixture format. Trusted synthetic SDK and n8n fixtures in this skill exercise separate adapters. Do not import downloaded vendor packages into the test runner.

For the optional public probe run `node scripts/public-check.mjs --public`. It performs two fixed public Hacker News GET requests without credentials and checks the simulated outputs in memory. It never calls a URL supplied by a package, never runs Make and never retains a provider response.
