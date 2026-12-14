# Connect an Endpoint and its scenario module

Start with the [end-to-end walkthrough](endpoint-module-e2e.md). The examples below add
authentication to the same delegation pattern. They are separate apps and use illustrative
section fragments. Both require a managed provider connection for live tests.

## Bind the definition, then select an account

1. Create a [Basic connection](base-and-connections.md#api-key-and-http-basic-validation)
   with required fields. Use `password` for secrets. Connection Communication runs independently
   of Base, so provide its full validation URL, authentication, error handling and log masks.
   Read submitted fields via `parameters.*` and persist only the values needed at runtime in
   `response.data`. Base reads the saved values via `connection.*`.
2. Use the returned **connection definition name** in the Endpoint's
   [`attachedAccounts`](https://developers.make.com/custom-apps-documentation/app-components/endpoints#components)
   and the calling module's `connection`. Bind any picker RPC to a compatible definition too.
   Check the saved bindings and scopes on each component, including `arbitraryCall` and its module.
3. Select a **managed connection** in the scenario or supply its ID as `connectionId` to the
   Endpoints SDK. If the test team needs a new managed credential, follow
   [make-credential-requests](https://github.com/integromat/make-skills/blob/main/skills/make-credential-requests/SKILL.md).
   Keep credential IDs and secrets out of `input`, form fields, samples and query strings.
   A public provider operation can omit the connection entirely.

## Choose a validation request

Check which product and API generation issued the credential. Compare the documented
origin, authorization scheme, required account identifiers and response envelope
with the actual credential screen. A connector in a directory may target an earlier
product. For example, [Toggl Track](https://engineering.toggl.com/docs/track/authentication/)
documents token-based HTTP Basic authentication. [Toggl 2.0](https://docs.toggl.com/toggl-2-0-public-api)
uses a Bearer token and its [project list](https://engineering.toggl.com/docs/focus/api/projects/)
requires an organization and workspace in the path. Store fixed workspace identifiers
in the connection, validate their format and apply the same boundary to generic calls.

Prefer a bounded, authenticated read with a known test record. Check these cases before
choosing a route for Connection Communication.

- A public route can succeed without credentials. A successful response proves access
  to that route. To demonstrate credential use, choose a protected resource or check
  the dedicated token's last-use record on the provider side. If neither is available,
  record authentication as unverified.
- Inspect the documented response fields. Account and profile routes can return API
  tokens or recovery data. Prefer a route that omits those fields entirely. Keep
  credential-bearing routes out of generic calls, sanitize the provider response and
  expose only the required fields. Log masking alone does not filter module output.
- Check the effect of the request. Some services allow writes via GET. Restrict
  the path and query in both the Endpoint schema and Communication, and verify that
  a forbidden path fails before any provider request.

## Brave Search — verify a key, then delegate a search

Brave [authenticates requests](https://api-dashboard.search.brave.com/documentation/guides/authentication)
with `X-Subscription-Token`. This check requires Web Search access and can
[consume a search credit](https://api-dashboard.search.brave.com/documentation/pricing)
each time the connection is saved or verified. Disclose that in the key field's help and
obtain approval before testing. Use a fixture without an approved budget.

**Connection Communication** for a required `apiKey` field uses one fixed, bounded query.

```json
{
  "url": "https://api.search.brave.com/res/v1/web/search",
  "method": "GET",
  "headers": { "X-Subscription-Token": "{{parameters.apiKey}}" },
  "qs": { "q": "example", "count": 1 },
  "followRedirects": false,
  "followAllRedirects": false,
  "response": {
    "valid": "{{statusCode === 200 && !body.error}}",
    "data": { "apiKey": "{{parameters.apiKey}}" },
    "error": { "message": "[{{statusCode}}] Check the search key, plan and available quota." }
  },
  "log": { "sanitize": ["request.headers.x-subscription-token", "response.body"] }
}
```

**Base** supplies the origin and the stored key for [Web Search](https://api-dashboard.search.brave.com/documentation/services/web-search).
Keep the same redirect policy and mask the query and response in addition to the key.

```json
{
  "baseUrl": "https://api.search.brave.com/res/v1",
  "headers": { "X-Subscription-Token": "{{connection.apiKey}}" },
  "followRedirects": false,
  "followAllRedirects": false,
  "log": { "sanitize": ["request.headers.x-subscription-token", "request.qs.q", "response.body"] }
}
```

Declare `q` as a required string on the `searchWeb` Endpoint. Its Communication returns one page.

```json
{
  "url": "/web/search",
  "method": "GET",
  "qs": { "q": "{{parameters.q}}" },
  "response": { "output": "{{body}}" }
}
```

A scenario Action can name its required text field `keyword` in `expect` and return one structured bundle.

```json
{
  "endpoint": "searchWeb",
  "input": { "q": "{{parameters.keyword}}" },
  "response": { "output": "{{body}}" }
}
```

Test a rejected key and a quota error separately. An empty successful search is valid.
A successful check covers Web Search only. Other products may require different access.

## Langfuse Cloud — match the project and resolve a prompt

The [Cloud Public API guide](https://langfuse.com/docs/api-and-data-platform/features/public-api)
documents a bearer secret and project header. The [OpenAPI document](https://cloud.langfuse.com/generated/api/openapi.yml)
also describes HTTP Basic authentication. This example follows the Cloud guide. Confirm the
target's authentication contract before deployment and use one scheme throughout the app.

Collect a required `region` select, `projectId` text and project-scoped `secretKey` password.
This example offers EU and US only. Reject any other region before sending a credential.
Use the same fixed region map in setup and Base.

```json
{
  "url": "{{switch(parameters.region, 'eu', 'https://cloud.langfuse.com', 'us', 'https://us.cloud.langfuse.com', undefined)}}/api/public/projects",
  "method": "GET",
  "headers": {
    "Authorization": "Bearer {{parameters.secretKey}}",
    "langfuse-project-id": "{{parameters.projectId}}"
  },
  "followRedirects": false,
  "followAllRedirects": false,
  "response": {
    "valid": {
      "condition": "{{statusCode === 200 && body.data[1].id === parameters.projectId}}",
      "message": "Check the project, region and project-scoped key."
    },
    "data": {
      "region": "{{parameters.region}}",
      "projectId": "{{parameters.projectId}}",
      "secretKey": "{{parameters.secretKey}}"
    },
    "error": { "message": "[{{statusCode}}] Project verification failed." }
  },
  "log": { "sanitize": ["request.headers.authorization", "request.headers.langfuse-project-id", "response.body"] }
}
```

Make indexes the first item at `1`. A 200 response for another project must fail verification.
In Base, use the same host expression with `connection.region` and omit the path. Set the two
headers from `connection.secretKey` and `connection.projectId`, disable redirects and repeat the
log masks. Keep prompt bodies out of diagnostics and use synthetic project data for tests.

The [prompt API](https://api.reference.langfuse.com/) uses separate list and detail routes.
A bounded `listPrompts` [RPC](parameters-and-rpcs.md#dynamic-options-rpcs) can offer the first
page through Base. Later names remain mappable through the editable selector.

```json
{
  "url": "/api/public/v3/prompts",
  "method": "GET",
  "qs": { "limit": 20 },
  "response": {
    "iterate": "{{body.data}}",
    "output": { "label": "{{item.name}}", "value": "{{item.name}}" },
    "limit": 20
  }
}
```

Use the following module `expect` field. The selected or mapped value is the full prompt name.

```json
[
  { "name": "promptName", "type": "select", "label": "Prompt name", "required": true,
    "options": "rpc://listPrompts", "mode": "edit" }
]
```

Declare `promptName` as a required string on `getPrompt`. Its Communication encodes the name
once, including any folder separator. This example retrieves the production version.

```json
{
  "url": "/api/public/v2/prompts/{{encodeURL(parameters.promptName)}}",
  "method": "GET",
  "qs": { "label": "production" },
  "response": { "output": "{{body}}" }
}
```

The Action passes the same plain name that a direct Endpoint caller provides.

```json
{
  "endpoint": "getPrompt",
  "input": { "promptName": "{{parameters.promptName}}" },
  "response": { "output": "{{body}}" },
  "log": { "sanitize": ["response.body"] }
}
```

For a known test prompt, compare the name, version and type from a direct Endpoint run,
a picker selection and a manually mapped name. Test a folder name and a missing production
label separately. Verify the picker under the same project connection as the Action.

## Recheck access after a change

API keys inherit the provider's grants. Keep the Endpoint and module scopes aligned with the
operation and check the RPC's read access independently. For OAuth, follow the
[connection lifecycle](base-and-connections.md) and obtain renewed consent when access expands.
Retest the connection, picker, direct Endpoint and scenario after rotation or revocation.
Record the outcome of each check without logging credentials or private payloads.
