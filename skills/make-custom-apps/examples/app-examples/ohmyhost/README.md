# ohmyho.st Endpoints-first Make app slice

Focused **Endpoints-first teaching slice** extracted from the public `https://app.ohmyho.st` OpenAPI contract ([ohmyho.st OpenAPI specification](https://ohmyho.st/api/openapi.json)). This folder is a sanitized section library rather than a standalone deployable bundle; create components and link connections/modules/RPCs explicitly through Make (`@makehq/sdk`, Make MCP, or the Apps Editor).

## What this slice teaches

1. **Endpoints-first separation of concerns:**
   - **Endpoints** (`endpoints/*`) own the HTTP wire request, authentication/error handling, log sanitization, and per-parameter **JSON Schema** `inputParameters` (`type: "json"` + dereferenced Draft-07 `schema` from OpenAPI).
   - **Modules** (`modules/*`) stay thin UX wrappers on top: they delegate via `{"endpoint": "<name>", "input": {...}}`, add cursor pagination (`modules/listProjects`), layer Forman `expect` inputs with dynamic/cascading `rpc://` selectors, and keep user-friendly scenario `interface`/`samples`.
2. **Per-parameter `type: "json"` vs. wrapperless root schemas:**
   - Naming each input parameter (`{"name": "limit", "type": "json", "schema": {...}}`) preserves flat `parameters.*` expressions inside `api.imljson` and flat inputs for `@makehq/endpoints-sdk` callers while enforcing JSON Schema constraints (`minimum`/`maximum`, `pattern`, `oneOf`, `uniqueItems`, `additionalProperties`).
   - Do **not** wrap all parameters in a single nameless `[{"type": "json", "schema": {"type": "object", "properties": {...}}}]` entry: although `setSection`/`getSection` accepts it, `POST /endpoints/v1/execute` rejects non-empty flat inputs with `400 Endpoint input validation failed`.
3. **Compound multi-step Action module:** [modules/getSqlExport/api.imljson](modules/getSqlExport/api.imljson) chains `endpoint: "getSqlExport"` (saving state in `response.temp`) with a conditional `endpoint: "createSqlExportDownloadLink"` step gated by `temp.state === 'succeeded'` and 24-hour remaining retention, masking `response.body.download_url` via `log.sanitize`.
4. **Universal fallback over an Endpoint:** [modules/makeApiCall/api.imljson](modules/makeApiCall/api.imljson) delegates to [endpoints/arbitraryCall/api.imljson](endpoints/arbitraryCall/api.imljson), which enforces a relative `/v1/` path guard (`substring(parameters.path, 0, 4) === '/v1/'`) and merges custom headers via `{"{{...}}": "{{parameters.headers}}"}`.
5. **Base-backed & cascading RPCs (`rpcs/*`):** Make RPC `api` sections do not resolve `"endpoint"` references (`424 Endpoint not found`), so RPCs use Base-inherited relative `/v1/...` paths (including read-only `POST .../database/sql` with 1-based `{{body.statements[1].rows}}` for `listDatabaseTables` → `listTableColumns`, `listWebhookEventTypes` merging static lifecycle events with watched tables, and `altConnection` on `listProjects` when shared with a secondary connection).

## Section mapping and dependencies

Map each folder to its corresponding Make component and section:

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
| [endpoints/arbitraryCall](endpoints/arbitraryCall/api.imljson) | Endpoint `arbitraryCall` | Relative `/v1/` guard (`substring`) and `{{...}}` header spread |
| [modules/listProjects](modules/listProjects/api.imljson) | Search module `listProjects` | Paginated cursor loop over `endpoint: "listProjects"` |
| [modules/executeSql](modules/executeSql/api.imljson) | Action module `executeSql` | Thin wrapper over `endpoint: "executeSql"` with `rpc://listProjects` picker |
| [modules/createDatabaseWatch](modules/createDatabaseWatch/api.imljson) | Action module `createDatabaseWatch` | Cascading `rpc://listDatabaseTables` → `rpc://listTableColumns` pickers |
| [modules/createDatabaseWebhook](modules/createDatabaseWebhook/api.imljson) | Action module `createDatabaseWebhook` | Dynamic `rpc://listWebhookEventTypes` selector and secret suppression |
| [modules/getSqlExport](modules/getSqlExport/api.imljson) | Compound action `getSqlExport` | Two-step Endpoint sequence with `temp` and conditional link signing |
| [modules/makeApiCall](modules/makeApiCall/api.imljson) | Universal module `makeApiCall` | User-friendly array inputs mapped to `arbitraryCall` collections |
| [rpcs/listProjects](rpcs/listProjects/api.imljson) | RPC `listProjects` | Base-backed project dropdown (supports `altConnection` across export connection) |
| [rpcs/listDatabaseTables](rpcs/listDatabaseTables/api.imljson) | RPC `listDatabaseTables` | Read-only `executeSql` HTTP query using 1-based `body.statements[1].rows` |
| [rpcs/listTableColumns](rpcs/listTableColumns/api.imljson) | RPC `listTableColumns` | Cascading column lookup parameterized on `parameters.table` |
| [rpcs/listWebhookEventTypes](rpcs/listWebhookEventTypes/api.imljson) | RPC `listWebhookEventTypes` | Combines static lifecycle/`data.*` events with watched `data.<table>` events |

## Assumptions and placeholders

- All IDs (`01ARZ3NDEKTSV4RRFFQ69G5FAV`, etc.), domains (`receiver.example.com`, `example-app.ohm.st`), hashes, and sample payloads in `samples.imljson` are **fictional UI placeholders**, not live customer or operator data.
- Connection secrets (`apiKey`, `exportPassword`), webhook signing secrets (`response.body.secret`), webhook receiver URLs, and signed export download URLs (`response.body.download_url`) are masked in `log.sanitize`.
- Only a representative 7-Endpoint / 6-Module / 4-RPC / 2-Connection slice is included here rather than every platform endpoint, keeping the example concise and readable.

## Evidence boundaries

- **Static checks in this repository:** JSON parsing, local README links, `parameters.*` input declaration coverage across included Endpoints and Modules, `endpoint` reference closure, `rpc://` dependency closure, and Make editor schema checks against `references/editor-schemas/`.
- **Not executed from this skill package:** Make API uploads (`setSection`/`getSection`), `@makehq/endpoints-sdk` calls, `make.sdk.rpcs.test`, or live provider requests against `https://app.ohmyho.st`.

## Sources

- [ohmyho.st OpenAPI specification](https://ohmyho.st/api/openapi.json)
- [Make Endpoints documentation](https://developers.make.com/custom-apps-documentation/app-components/rpcs.md)
- [Pagination specification and limits](https://developers.make.com/custom-apps-documentation/component-blocks/api/pagination.md)
- [Handling empty inputs](https://developers.make.com/custom-apps-documentation/best-practices/input-parameters/processing-of-input-parameters.md)
