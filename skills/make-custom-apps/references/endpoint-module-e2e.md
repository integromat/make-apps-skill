# Build and test a scenario module from an SDK Endpoint

Starting from npm or a provider specification? Use the [App Factory](app-factory.md) to draft
and compare local sections first. Use this walkthrough to verify behavior in Make.

Start with a user task. Someone building a scenario wants to look up a Hacker News story
and choose whether to include replies. A direct API caller wants the complete item.
One `getArticle` Endpoint serves both callers.

```text
Scenario → Get an Article module ─┐
                                  ├→ getArticle Endpoint → Base → Algolia GET /items/{id}
Direct SDK call ──────────────────┘
```

**Create the Endpoint and the module separately in the same app version.** The scenario
builder shows the module. Its Communication section invokes the Endpoint using its technical
name and one input object. Make does not generate a module when you save an Endpoint.

Use the [Hacker News section files](../examples/app-examples/hacker-news/README.md)
with an approved private test app. The [Algolia Hacker News API](https://hn.algolia.com/api)
reads public data without a provider credential. Make access and scenario credits are still
needed for a live run. Keep the parent app private. The example uses no webhook or schedule.

## 1. Put the request in an Endpoint

Use the [Base](../examples/app-examples/hacker-news/base.imljson) with
`baseUrl` set to `https://hn.algolia.com/api/v1`. In **Endpoints**, create a regular
Endpoint named `getArticle`. Give it a label, description and context explaining that the
ID is a digit string. Choose no connection and no scopes. This public GET is read-only
and idempotent. Leave the other behavior hints off.

Paste the following into **Input parameters**. Each field has a name, so direct callers
send `{"articleId":"8863"}`. The ID is a string even though the response contains a number.

```json
[
  {
    "name": "articleId",
    "type": "json",
    "label": "Article ID",
    "required": true,
    "schema": { "type": "string", "pattern": "^[1-9][0-9]*$" },
    "help": "Map Item ID from Search Items or use the digits after id= in a Hacker News item URL."
  }
]
```

Paste the request object directly into **Communication**. Use the contents of the
section file without an outer `api` property.

```json
{
  "url": "/items/{{parameters.articleId}}",
  "method": "GET",
  "response": { "output": "{{body}}" }
}
```

Set [Output parameters](../examples/app-examples/hacker-news/endpoints/getArticle/outputParameters.imljson)
and [Required scope](../examples/app-examples/hacker-news/endpoints/getArticle/scope.imljson).
The Endpoint returns the item including its `children` array. The scenario decides how much
to expose. In an app with Endpoints, also create the
[required arbitraryCall Endpoint](../examples/app-examples/hacker-news/endpoints/arbitraryCall/context.md)
using the [section map](../examples/app-examples/hacker-news/README.md#section-map).

Read back the saved sections, metadata, hints and bindings. Enable the individual test
components only within the approved private app. Verify that the intended team can use
the app. For a new private app, [check installation](#distinguish-test-setup-failures-from-app-failures)
before making a direct call. In **Run endpoint**, try `{"articleId":"8863"}`. Expect a story with numeric
`id` 8863, a title, an author and a `children` array. The reply count can change.
Try `{"articleId":"abc"}` separately. The input schema should reject it before any HTTP call.

## 2. Create the scenario-facing Action

In **Modules**, create an **Action** named `getArticle`, labeled **Get an Article**.
Use the [mappable parameters](../examples/app-examples/hacker-news/modules/getArticle/expect.imljson)
to offer an **Article ID** text field and an **Include comments** switch, defaulting to off.
The switch belongs only to the form. It is absent from the Endpoint inputs.

Put this object in the module's **Communication** section.

```json
{
  "endpoint": "getArticle",
  "input": { "articleId": "{{parameters.articleId}}" },
  "response": {
    "output": "{{if(parameters.includeComments, body, omit(body, 'children'))}}"
  }
}
```

Here `parameters.articleId` comes from the module form. Make evaluates `input` in that
context. Inside the Endpoint the same name refers to the validated input. Back in the
module, `body` contains the Endpoint result. Keep HTTP settings on the Endpoint and Base.

Save [Interface](../examples/app-examples/hacker-news/modules/getArticle/interface.imljson)
and [Samples](../examples/app-examples/hacker-news/modules/getArticle/samples.imljson).
Check the module's visibility separately. In a test scenario run just this module with
ID `8863`, first with **Include comments** off and then on. Compare each bundle to the
direct result. ID, title and author should agree. Only the second bundle includes
`children`. A successful section upload alone cannot demonstrate that mapping.

### Reuse the same Endpoint from a second module

For a compact downstream summary, create a separate Action called `getStorySummary`.
Give it a required text field named `storyId` and an interface containing numeric `id`
and text `title`. Use a sample such as `{"id":101,"title":"Example story"}`.
The module can rename the form field and narrow the output without changing the Endpoint.

```json
{
  "endpoint": "getArticle",
  "input": { "articleId": "{{parameters.storyId}}" },
  "response": { "output": { "id": "{{body.id}}", "title": "{{body.title}}" } }
}
```

This optional variation is outside the automated run. For a module that calls *two*
Endpoints, see the [conditional export Action](../examples/app-examples/ohmyhost/modules/getSqlExport/api.imljson).

## 3. Exercise the boundary in a real scenario

Add the `searchItems` and `getUser` pairs from the [section map](../examples/app-examples/hacker-news/README.md#section-map).
For the scenario itself, use [make-scenario-building](https://github.com/integromat/make-skills/blob/main/skills/make-scenario-building/SKILL.md)
with the [Hacker News test fixture](../examples/app-examples/hacker-news/README.md#scenario-fixture).
Use [make-scenario-operations](https://github.com/integromat/make-skills/blob/main/skills/make-scenario-operations/SKILL.md)
for activation, run history and debugging.

The [opt-in verifier](../examples/app-examples/hacker-news/README.md#run-the-verifier) runs the approved
scenario once. It passes the resulting story ID directly to `getArticle` to avoid ranking changes
between searches. The ID, title, author and article URL must agree. For text-only stories, a
missing, null or empty URL is equivalent. A missing bundle or an unsuccessful execution fails
the test. See the [verification record](../examples/app-examples/hacker-news/README.md#verification-record).

## 4. State exactly what passed

Record each check against the tested app version, operation, input and connection. The
following observations answer different questions.

| Observation | Supported claim |
| --- | --- |
| Upload and readback | Make stored the intended sections and bindings. Check organization installation and team access separately. |
| Provider sign-in | The account is accessible. Verify the managed Make connection separately. |
| Authorized connection | Make accepted the connection. Exercise the operation to check its scopes and plan. |
| Direct Endpoint | The selected operation ran. Check provider status and business errors, including errors inside HTTP 200 responses. |
| Module status envelope | An execution marker and returned provider status show the tested path ran. An inline 200 alone says nothing about the provider payload. |
| Nonsecret verdict | A boolean computed from an exposed field proves only that predicate, such as whether an expected ID matched. A constant marker only identifies the run. |
| Payload check | Assert required fields, types and allowed empty results. Reject login HTML or null where a record is expected. |
| Semantic parity | Compare equivalent reads of the same record across both paths, allowing only documented transformations. State the fields compared. |

If a confidential run exposes only status, report payload checks and parity as unverified.
Keep old results as historical evidence when the fixture, mapping or connection changes.
Do not replay an uncertain or metered call to fill an evidence gap.

For a repeatable release check, record a digest of the tested definitions, bindings
and nonsecret fixture alongside the app identity and version. Keep the original
attempt when correcting a connection or mapping. A setup failure means the Endpoint
and module have no execution result yet. If a definition changes, count only the
matching run toward current coverage. Track the named and generic pairs separately
so a successful named operation cannot qualify an untested generic call for release.

### Distinguish test setup failures from app failures

- **Direct call returns 403.** Check the zone, team, scopes and organization installation
  before attributing the error to the provider. In a test on EU1, saving an approved, inactive
  test scenario containing the private module installed the app for the organization. Where installation is missing and authorized, use
  [make-scenario-building](https://github.com/integromat/make-skills/blob/main/skills/make-scenario-building/SKILL.md)
  to stage the fixture, then verify installation before the direct probe. Saving a scenario
  is a separate write. The walkthrough verifier expects an existing installation.
- **A connection form displays a format hint.** Check the field against the
  configured pattern, then read the final credential-request state. A pending
  validation or a displayed pattern alone cannot prove rejection. Never print
  submitted values to diagnose a form. If sign-in works but the connection stays
  pending, compare the token type and product version with the
  [validation route](endpoint-connections.md#choose-a-validation-request).
- **A file fixture works during connection setup but fails on the Endpoint.**
  Compare the encoded request shapes. Check that the input belongs only to the
  file body or the required multipart part. A generic field mapper must not copy
  file contents into query parameters. Use a generated, non-sensitive fixture
  and keep the first result before changing the mapping.
- **The Endpoint returns a string where the API documents JSON.** Check the raw type
  before reading fields in the module. Some services return JSON with a text media
  type. If the route guarantees JSON, set `response.type` to `json` on that Endpoint
  and test both an object and an empty collection. Preserve automatic parsing for
  unrelated routes in a universal module. A successful transport with a failing field
  check can be a decoding problem. Never expose the raw response just to diagnose it.
- **The test mapping fails.** One EU1 verdict probe could not resolve `equal()`. Check that
  the module exposes the field first. If comparison is needed, use a supported equality
  operator in the scenario mapper and verify it against known matching and mismatching
  fixtures. Report a broken test separately from an app defect. Use
  [make-scenario-operations](https://github.com/integromat/make-skills/blob/main/skills/make-scenario-operations/SKILL.md)
  to locate the failed step.

## 5. Check edges and adaptations

| Case | What to verify |
| --- | --- |
| Search across pages | Run the Search module separately with a limit of 101 on a query with enough matches. The Endpoint returns one page of up to 100. The module supplies the next page number and emits at most 101 bundles. |
| Empty result | A search with mutually exclusive tags yields zero bundles. Do not treat this as a successful round trip. |
| Raw array | For a top-level array, test zero, one and several entries. Use `response.unwrap: false` for an intact array or `response.iterate` for separate bundles. |
| Generic call | Compare the direct `arbitraryCall` and **Make an API Call** module using GET and `/items/8863`. Inspect the provider status in `body.statusCode` inside the module. Inline execution itself reports 200 on success. |
| Authenticated app | Follow the [Brave Search and Langfuse examples](endpoint-connections.md). Test the connection, the picker, the Endpoint and the module independently. |
| RPC or event source | Make documents RPC delegation. Test it in the target environment. Triggers and webhooks cannot use the directive. See [runtime boundaries](sdk-endpoints.md#3a-building-modules-on-top-of-endpoints-endpoints-first-pattern). |

Keep each run bounded. The [Make inline-call rules](https://developers.make.com/custom-apps-documentation/app-components/endpoints#use-an-endpoint-from-a-module-or-rpc)
allow up to 100 inline calls per execution, including page requests and compound steps.
Record which paths ran and which are still untested. Keep identifiers, tokens and provider
payloads in the authorized environment. Restore earlier visibility and scheduling if the
test approval calls for temporary changes.
