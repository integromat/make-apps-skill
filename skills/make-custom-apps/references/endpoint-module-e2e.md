# Build and test a scenario module from an SDK Endpoint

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
the app. In **Run endpoint**, try `{"articleId":"8863"}`. Expect a story with numeric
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

For a reproducible round trip, add the `searchItems` and `getUser` pairs from the
[example](../examples/app-examples/hacker-news/README.md). Create an isolated on-demand
scenario with the following five steps, in order, and no routers, filters or error handlers.
Use one round trip. Save its input and output definitions before mapping fields.

| ID | Module | Mapping |
| --- | --- | --- |
| 1 | Scenarios — Start scenario | Required text input `keyword`, default `open source` |
| 2 | Search Items | Keyword `{{1.keyword}}`, tags `["story"]`, return all off, limit 1 |
| 3 | Get an Article | Article ID `{{2.objectID}}`, include comments off |
| 4 | Get a User | Username `{{3.author}}` |
| 5 | Scenarios — Return output | Use the six fields below |

| Return field | Type | Value |
| --- | --- | --- |
| `storyId` | number | `{{3.id}}` |
| `title` | text | `{{3.title}}` |
| `articleUrl` | text | `{{3.url}}` |
| `discussionUrl` | text | `https://news.ycombinator.com/item?id={{3.id}}` |
| `author` | text | `{{4.username}}` |
| `karma` | number | `{{4.karma}}` |

Use **Run once** for manual inspection. For the API test, the scenario must already be
active and on demand. Check the actual blueprint against `expectedFlow` in the
[verifier](../examples/app-examples/hacker-news/verify.mjs). Its safety check expects
these IDs, mappings and version 2 of the two Scenarios modules. A differently numbered
scenario can be tested manually. Avoid renumbering a live production flow to fit a test.

Follow the [offline and opt-in live commands](../examples/app-examples/hacker-news/README.md#run-the-verifier).
The live run first obtains a story ID from the scenario. It then calls `getArticle`
directly for exactly that ID and compares the ID, title, author and article URL. Text-only
stories may lack an article URL, so missing, null and empty URLs compare equally. Searching twice could
select different stories. A missing bundle or an unsuccessful execution fails the test.

The [verification record](../examples/app-examples/hacker-news/README.md#verification-record)
describes the live EU1 run and its limits.

## 4. Check edges and adaptations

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
