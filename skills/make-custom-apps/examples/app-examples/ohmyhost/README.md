# Build scenario modules from ohmyho.st Endpoints

This example contains seven SDK Endpoints, six modules, four RPCs and two connection definitions based on the [public API contract](https://ohmyho.st/api/openapi.json). Create each component separately in the same Make app. The files are sanitized editor sections. They do not install an app or create a scenario.

## Build a Search module from an Endpoint

1. Configure the [Base](base.imljson) and the [ohmyhost connection](connections/ohmyhost/api.imljson). The connection validates the API key with its own absolute URL. The Base supplies the bearer header to subsequent requests.
2. Create the [listProjects Endpoint](endpoints/listProjects/api.imljson) and attach the connection. Set its [named inputs](endpoints/listProjects/inputParameters.imljson), [outputs](endpoints/listProjects/outputParameters.imljson) and [scope](endpoints/listProjects/scope.imljson). Also create the required [arbitraryCall Endpoint](endpoints/arbitraryCall/context.md).
3. Create a **Search** module named `listProjects` with the same connection. Copy [its communication](modules/listProjects/api.imljson), [static parameters](modules/listProjects/parameters.imljson), [mappable inputs](modules/listProjects/expect.imljson), [interface](modules/listProjects/interface.imljson) and [sample](modules/listProjects/samples.imljson). The module selects the Endpoint by its static name. The two components can have different names.
4. Save and read back both components. Test the Endpoint and the module separately using one authorized project list. A direct call with `{"limit":50}` returns a page containing `items` and an optional `next_cursor`. The module below requests 50 records per page, emits one bundle per project and uses the scenario's **Limit** to cap the total number of bundles.

```json
{
  "endpoint": "listProjects",
  "input": { "limit": 50 },
  "response": {
    "iterate": "{{body.items}}",
    "output": "{{item}}",
    "limit": "{{parameters.limit}}"
  },
  "pagination": {
    "mergeWithParent": true,
    "input": { "cursor": "{{body.next_cursor}}" },
    "condition": "{{!!body.next_cursor}}"
  }
}
```

With a stable fixture of 51 projects, set **Limit** to 51 and compare the scenario's IDs with the two directly fetched pages. The second direct request passes the first page's cursor and the same page size. Expect 51 distinct IDs. An empty initial page should produce zero bundles. Make limits an execution to 100 inline Endpoint calls. Stop on a missing cursor and check for repeated cursors before relying on a complete export.

## Other patterns

- **Named inputs.** A field such as `{"name":"limit","type":"json","schema":{"type":"integer","minimum":1,"maximum":100}}` keeps the caller's payload flat. On EU1 a nameless root object passed section readback but rejected nonempty flat inputs at execution with HTTP 400. Type the body of `arbitraryCall` as `any` so mapped JSON retains its type.
- **Two-step Action.** [getSqlExport](modules/getSqlExport/api.imljson) saves status in `response.temp`. When requested, the module calls `createSqlExportDownloadLink` only for a successful archive with at least 24 hours of retention left. Each signing request creates a new audited link. The signing Endpoint's `body` resolves to `undefined` because the provider specifies no request body. Verify this on the wire before any authorized signing test.
- **Universal REST module.** [Make an API Call](modules/makeApiCall/api.imljson) supplies `url`, `method`, `headers`, `qs` and `body` to [arbitraryCall](endpoints/arbitraryCall/api.imljson). Mark only `arbitraryCallHint` true. Pass the [context](endpoints/arbitraryCall/context.md) as the Endpoint's context metadata. Start with `{"url":"/v1/projects","method":"GET"}` in the Endpoint tester and the same relative URL in the module. Map `{{body}}` directly to keep the provider's nested `statusCode`. The calling module sees a separate synthetic status of 200 on success.
- **Optional request fields.** This example accepts simple paths under `/v1/` and a small set of provider headers and query fields. It disables redirects. Supply a mapped JSON value directly and omit the body for GET. Verify a successful response and a rejected input before expanding the allowlists. A false request condition skips the request. Test schema rejection and skipped requests separately.
- **RPC selectors.** Make [documents Endpoint delegation from RPCs](https://developers.make.com/custom-apps-documentation/app-components/endpoints#use-an-endpoint-from-a-module-or-rpc). On EU1, `make.sdk.rpcs.test` returned HTTP 424 for the delegated picker, with and without pagination. This example uses relative Base-backed calls for those pickers. Verify the target runtime before changing them. For the shared project picker, set `altConnection` to the secondary export connection when needed. The SQL picker reads the first statement's rows with `{{body.statements[1].rows}}`.

## Section mapping and dependencies

Each folder holds the files for one Make component.

| Path | Make component & section | Notes |
| --- | --- | --- |
| [base.imljson](base.imljson) | App `base` | Fixed `baseUrl` (`https://app.ohmyho.st`), Bearer auth, `log.sanitize` |
| [connections/ohmyhost](connections/ohmyhost/api.imljson) | Connection `ohmyhost` (`parameters`, `api`) | Standard API-key auth verified against `/v1/me` |
| [connections/ohmyhostExport](connections/ohmyhostExport/api.imljson) | Connection `ohmyhostExport` (`parameters`, `api`) | Stores both API key and user-supplied encrypted ZIP password |
| [endpoints/listProjects](endpoints/listProjects/api.imljson) | Endpoint `listProjects` | Single-page GET `/v1/projects` (`inputParameters`, `outputParameters`, `scope`) |
| [endpoints/executeSql](endpoints/executeSql/api.imljson) | Endpoint `executeSql` | Parameterized SQL (`read`/`write`/`admin`) + SQL diagnostic error path |
| [endpoints/createDatabaseWatch](endpoints/createDatabaseWatch/api.imljson) | Endpoint `createDatabaseWatch` | Table row-change watch with `Idempotency-Key` and array `columns`/`operations` |
| [endpoints/createDatabaseWebhook](endpoints/createDatabaseWebhook/api.imljson) | Endpoint `createDatabaseWebhook` | Signed HTTPS webhook (`oneOf` `eventTypes`, `additionalProperties` headers, `log.sanitize`) |
| [endpoints/getSqlExport](endpoints/getSqlExport/api.imljson) | Endpoint `getSqlExport` | Read-only export status + retention metadata |
| [endpoints/createSqlExportDownloadLink](endpoints/createSqlExportDownloadLink/api.imljson) | Endpoint `createSqlExportDownloadLink` | Non-idempotent 24h signing link with `response.body.download_url` sanitized |
| [endpoints/arbitraryCall](endpoints/arbitraryCall/api.imljson) | Endpoint `arbitraryCall` | Relative `url`, allowlisted fields and [Endpoint context](endpoints/arbitraryCall/context.md) |
| [modules/listProjects](modules/listProjects/api.imljson) | Search module `listProjects` | Paginated cursor loop over `endpoint: "listProjects"` |
| [modules/executeSql](modules/executeSql/api.imljson) | Action module `executeSql` | Calls `executeSql` with a `rpc://listProjects` picker |
| [modules/createDatabaseWatch](modules/createDatabaseWatch/api.imljson) | Action module `createDatabaseWatch` | Cascading `rpc://listDatabaseTables` → `rpc://listTableColumns` pickers |
| [modules/createDatabaseWebhook](modules/createDatabaseWebhook/api.imljson) | Action module `createDatabaseWebhook` | Dynamic `rpc://listWebhookEventTypes` selector and secret suppression |
| [modules/getSqlExport](modules/getSqlExport/api.imljson) | Compound action `getSqlExport` | Two-step Endpoint sequence with `temp` and conditional link signing |
| [modules/makeApiCall](modules/makeApiCall/api.imljson) | Universal module `makeApiCall` | Header and query rows mapped to collections, plus a typed body |
| [rpcs/listProjects](rpcs/listProjects/api.imljson) | RPC `listProjects` | Base-backed project dropdown (supports `altConnection` across export connection) |
| [rpcs/listDatabaseTables](rpcs/listDatabaseTables/api.imljson) | RPC `listDatabaseTables` | Read-only `executeSql` HTTP query using 1-based `body.statements[1].rows` |
| [rpcs/listTableColumns](rpcs/listTableColumns/api.imljson) | RPC `listTableColumns` | Cascading column lookup parameterized on `parameters.table` |
| [rpcs/listWebhookEventTypes](rpcs/listWebhookEventTypes/api.imljson) | RPC `listWebhookEventTypes` | Combines static lifecycle/`data.*` events with watched `data.<table>` events |

## Evidence and safety

- The IDs, hashes, receiver domains and sample payloads are fictional. Use a disposable project and a least-privilege connection for testing. The SQL, watch, webhook and signing operations can change state or return sensitive data.
- The universal Endpoint masks HTTP requests and responses in logs. The returned body remains available in scenario history and can contain secrets. Restrict its use and avoid returning credentials or signed links in test output.
- Repository checks cover syntax, field declarations, mappings, references and selected guard conditions with offline fixtures. Run the bundled editor validator separately. These checks do not execute Make IML.
- The EU1 behavior described above comes from prior observations. This example has no recorded live upload, provider run or successful scenario execution from this skill package.

## Sources

- [ohmyho.st OpenAPI specification](https://ohmyho.st/api/openapi.json)
- [Make Endpoints documentation](https://developers.make.com/custom-apps-documentation/app-components/endpoints)
- [Universal Endpoint contract](https://developers.make.com/custom-apps-documentation/app-components/endpoints#arbitrary-call-endpoint)
- [Pagination specification and limits](https://developers.make.com/custom-apps-documentation/component-blocks/api/pagination.md)
- [Handling empty inputs](https://developers.make.com/custom-apps-documentation/best-practices/input-parameters/processing-of-input-parameters.md)
