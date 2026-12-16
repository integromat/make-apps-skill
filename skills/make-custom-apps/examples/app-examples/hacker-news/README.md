# Hacker News · Endpoint to scenario module

Follow the [end-to-end walkthrough](../../../references/endpoint-module-e2e.md) to build the
example in an approved private app. It uses public reads from the
[Algolia Hacker News API](https://hn.algolia.com/api). No provider key is needed. The
section files and invented samples illustrate this particular flow. They cover a subset of
Algolia's filters and result fields. Review the current provider contract before expanding it.

## Section map

Start with [Base](base.imljson). Create each Endpoint and module separately. All four
operations use the same Base without a connection. Set scopes to `[]`. The regular reads
use read-only and idempotent hints. Leave other hints false. For `arbitraryCall`, set only
`arbitraryCallHint`. Choose a descriptive label and context for each component.

| Endpoint Communication | Module Communication | Kind and behavior |
| --- | --- | --- |
| [searchItems](endpoints/searchItems/api.imljson) | [searchItems](modules/searchItems/api.imljson) | Search Items. Map `keyword` to `query`, return one bundle per hit and advance the zero-based page. |
| [getArticle](endpoints/getArticle/api.imljson) | [getArticle](modules/getArticle/api.imljson) | Get an Article. The form controls whether to keep replies in the bundle. |
| [getUser](endpoints/getUser/api.imljson) | [getUser](modules/getUser/api.imljson) | Get a User. Accept a case-sensitive username and map the returned karma. |
| [arbitraryCall](endpoints/arbitraryCall/api.imljson) | [makeApiCall](modules/makeApiCall/api.imljson) | Make an API Call. A Universal REST module with a relative URL, GET only and restricted query parameters and headers. |

In each Endpoint directory, upload `api`, `inputParameters`, `outputParameters` and
`scope` using the respective `.imljson` files. Set [generic context](endpoints/arbitraryCall/context.md)
as metadata. In each module directory, use `api`, `parameters`, `expect`, `interface`
and `samples`. The files are section sources. Importing the directory as a scenario
blueprint will not create the components.

## Scenario fixture

Use the [on-demand scenario guide](https://github.com/integromat/make-skills/blob/main/skills/make-scenario-building/references/subscenarios.md)
for setup. The live test expects an isolated, active on-demand scenario with one round trip.
The exact step IDs, versions, mappings and result keys are in `expectedFlow` in
[verify.mjs](verify.mjs). These constraints protect the test target. Keep existing production
flows intact.

1. Pass the required text input `keyword` from Start to Search Items. The verifier sends `open source`.
2. Search Items returns one story. Get an Article uses the hit's `objectID` with comments off.
   Get a User looks up the article's author.
3. Return `storyId` and `karma` as numbers, plus `title`, `articleUrl`, `discussionUrl` and `author`
   as text.

## Run the verifier

Node.js 22+ runs the local definition check from this folder without dependencies or credentials.

```sh
node verify.mjs
```

In a repository checkout, `npm run test:e2e` runs the offline tests for the mappings,
scenario checks and output comparison. CI performs no Make or provider calls.

**Live verification is opt-in.** It uses an existing, approved private EU1 app and the
[scenario fixture above](#scenario-fixture).
It runs the scenario once, which may consume Make credits, and calls the same article
Endpoint once through the Endpoints SDK. The script does not create, edit, activate or
publish anything. Do not run it against a shared production flow.

Copy this example directory to a temporary directory outside the skill before installing the
locked SDK dependencies. From the copy, run `npm ci --ignore-scripts --no-audit --no-fund`.
Then provide these environment variables through your approved local configuration.

| Variable | Required value |
| --- | --- |
| `MAKE_ZONE` | `eu1.make.com`, the only host allowed by this example |
| `MAKE_API_KEY` | Read access for the team, SDK app and scenario, plus `scenarios:run` and `endpoints:run`. Inject privately. |
| `MAKE_TEAM_ID`, `MAKE_SCENARIO_ID` | Positive numeric IDs of the test team and scenario |
| `MAKE_APP_NAME`, `MAKE_APP_VERSION` | Bare remote technical name without `app#`, and the numeric major version |

```sh
node verify.mjs --live
```

The [verifier](verify.mjs) checks the selected team, private app, Base, the six Communication
sections used in the scenario, and the active on-demand blueprint before execution. JSON
formatting can differ. The communication objects and flow must match. It accepts plain JSON
section sources and stops on JSONC comments or incompatible metadata. Verify all other
sections separately. If a timeout occurs, inspect the execution history before deciding
whether to run again.

A passing run prints a comparison result without IDs or payloads. If the scenario run request or
direct Endpoint request fails, the verifier names the stage and includes a numeric HTTP
status when available. Check the
[installation and test mapping](../../../references/endpoint-module-e2e.md#distinguish-test-setup-failures-from-app-failures)
before assigning a failure to the app.

The optional second Action, pagination boundary cases, the Universal module, authenticated
variants and webhook delivery each require their own checks. Never treat returned HTML as trusted.

## Verification record

On 13 December 2026 the opt-in verifier passed against an existing private EU1 app and
an active on-demand scenario. The preflight matched Base, the three regular Endpoint
requests, the three module Communication sections and the five-step flow. The scenario
returned a story and author. A separate SDK call for that story agreed on ID, title,
author and article URL, and returned a comment array.

This run covered the three named operations in that flow. It did not provision a new app,
exercise every field or test the generic fallback in this folder. The result is a
point-in-time observation. The additional URL type and error-reporting checks have
offline test coverage only. Repeat the run with your own approved test target.
