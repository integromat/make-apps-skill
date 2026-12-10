# SDK Endpoints: design, author, verify

For app **Endpoint definitions**, not consuming existing Endpoints. The default is the SDK
[authoring route](tooling-and-release.md#typescript-sdk-upload-and-readback): `make.sdk.endpoints`
manages definitions; `@makehq/endpoints-sdk` executes them.[1][2] When MCP is explicitly selected, use
advertised, authorized `custom_app_endpoint_*` tools and their current contracts; CLI/editor selections
are likewise preserved.

## 1. Design the operation set

- Default to one useful vendor operation per regular Endpoint: method/path/version, inputs, response,
  connection and scopes. Keep business orchestration and async-job polling with the caller.
- Inspect existing module requests, then verify the vendor's current contract. Decompose multi-call modules,
  deduplicate operations, and record missing or deprecated coverage. A foreign-API call belongs with its
  owning API; similar module names do not establish Endpoint coverage.
- Prefer stable, verb-first camelCase names and clear labels/descriptions. Retain existing callable IDs.
  These are design conventions, not a claim that every runtime enforces one HTTP request or forbids
  documented transformations.

## 2. Define the caller contract

- **Inputs:** explicit Forman definitions with accurate names, types, required flags, enums, nested shapes,
  constraints and field help. Follow the provider's wire contract, not a module's form layout. Do not rely
  on UI defaults, coercion, mapping pills or RPC-backed field resolution; keep connection IDs out of inputs.
- **Outputs:** describe the actual resource, including arrays, nested values and continuation metadata;
  exclude write-only fields. Do not invent success fields for an empty response. Returning only an item
  array is insufficient when it discards the next-page token or other required metadata.
- **Context:** document prerequisite IDs, usage, limits, pagination, side effects and safe examples.
  Reference related Endpoints by exact name; explain aliases, transformations and intentional clearing.
- **Connections/scopes:** attach compatible app connection-definition names, not runtime credential IDs.
  Verify minimum scopes against those connections. New permissions require an approved connection/consent
  change, not merely adding a vendor scope string to the Endpoint.
- **Annotations:** select `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` and
  `arbitraryCallHint` from actual effects, not HTTP verbs. A POST query can be read-only; idempotence needs
  provider evidence. Hints are neither permission grants nor retry guarantees.[1]

## 3. Implement and verify request semantics

Use a small RPC-compatible communication block. Map each input to its actual path/query/header/body field;
reuse Base authentication/error handling and verified app helpers. Keep regular operations provider-faithful
rather than adding convenience calls or undocumented reshaping. For GraphQL, use a fixed operation document
and schema-grounded variables; check errors inside HTTP 200 responses. Note that [endpoint-api.json](editor-schemas/endpoint-api.json)
forbids the `endpoint` directive inside an Endpoint's own `api` section (one delegation level only).

### JSON Schema in Endpoint `inputParameters` (`type: "json"`)

[parameters.json](editor-schemas/parameters.json) supports `"type": "json"` paired with a Draft-07 `"schema"` object.
For Endpoint `inputParameters`, prefer **per-parameter** JSON Schema entries so callers and `api.imljson` stay flat (`{{parameters.limit}}`, `{{parameters.headers}}`):

```json
[
  {
    "name": "limit",
    "type": "json",
    "label": "Limit",
    "required": false,
    "schema": { "type": "integer", "minimum": 1, "maximum": 100 }
  },
  {
    "name": "headers",
    "type": "json",
    "label": "Extra headers",
    "required": false,
    "schema": {
      "type": "object",
      "maxProperties": 8,
      "additionalProperties": { "type": "string", "minLength": 1, "maxLength": 512 }
    }
  }
]
```

**Observed runtime behavior vs. editor UI hint (`eu1.make.com`):**
- Dereference all `$ref` pointers inline before uploading so schemas are standalone Draft-07 (`minimum`, `maximum`, `pattern`, `enum`, `oneOf`, `uniqueItems`, `additionalProperties`).
- **Nameless root-wrapper trap:** uploading a single entry `[{"type": "json", "schema": {"type": "object", "properties": {"limit": ...}}}]` without `"name"` passes `setSection`/`getSection` readback, **but fails `POST /endpoints/v1/execute` (`@makehq/endpoints-sdk`) with HTTP `400 Endpoint input validation failed`** for any non-empty flat payload (using `"name": "payload"` wraps callers in `{ "payload": { ... } }` and requires `parameters.payload.*`). Naming each parameter keeps flat inputs, validates constraints at runtime (for example rejecting `limit: 999` with HTTP 400), and pairs cleanly with free-form key/value maps (`additionalProperties`) or union types (`oneOf`) that Forman `collection` without `spec` cannot model.
- This creates a clean split: Endpoints hold the strict JSON-Schema wire contract for SDK/CLI/MCP callers, while scenario Modules layer Forman `expect` inputs (`rpc://` dropdowns, cascading pickers, `mode: "edit"`) on top.

## 3a. Building Modules on top of Endpoints (Endpoints-first pattern)

While Endpoints remain optional for module-only apps, an app can deliberately put its HTTP contracts in Endpoints and make Search, Action, Polling Trigger, and Universal modules thin orchestration layers over them (see [api.json](editor-schemas/api.json) and the [ohmyho.st example](../examples/app-examples/ohmyhost/README.md)):

- **Single-step delegation:** in a Module's `api`, use `"endpoint": "<endpointName>"` and `"input": { ... }` instead of HTTP directives (`url`, `method`, `qs`, `headers`, `body`, `type`, `encodeUrl`, `ca`, `gzip`, `aws`, `followRedirects`, `followAllRedirects`, `oauth` are disallowed by `editor-schemas/api.json` when `endpoint` is present). Endpoint inputs are evaluated in the calling module's context, and `response.output` runs on the Endpoint's output `{{body}}`.
- **Pagination over Endpoints:** regular Search Endpoints stay single-page and return continuation metadata (e.g. `next_cursor`); the delegating Search Module drives traversal via `endpointPagination`:
  ```json
  {
    "endpoint": "listProjects",
    "input": { "limit": 50 },
    "response": { "iterate": "{{body.items}}", "output": "{{item}}", "limit": "{{parameters.limit}}" },
    "pagination": {
      "input": { "cursor": "{{body.next_cursor}}" },
      "condition": "{{!!body.next_cursor}}"
    }
  }
  ```
- **Compound multi-step Action modules:** a Module `api` array can sequence multiple Endpoint calls (for example reading export status with `endpoint: "getSqlExport"`, stashing state in `response.temp`, then conditionally calling a separate non-idempotent `endpoint: "createSqlExportDownloadLink"` with `condition` and masking `response.body.download_url` via `log.sanitize`).
- **Universal fallback over Endpoints:** a `makeApiCall` universal module maps inputs (`path`, `method`, `qs`, `headers`, `body`) onto an `arbitraryCall` Endpoint (`arbitraryCallHint: true`, guarded by `"condition": "{{substring(parameters.path, 0, 4) === '/v1/'}}"` and merging custom headers via `{"{{...}}": "{{parameters.headers}}"}`).
- **Observed RPC boundary (`eu1.make.com`):** RPC `api` sections do **not** resolve `"endpoint"` references (`make.sdk.rpcs.test` returns `424 Endpoint '<name>' not found` both with and without pagination). Keep dynamic/cascading RPCs on Base-inherited relative `/v1/...` calls, and attach `altConnection` on an RPC when a picker is shared with modules using a secondary connection (such as an export-password connection).

Expose provider paging controls as inputs and continuation values as outputs. Callers own complete
traversal unless the exact Endpoint documents otherwise. Do not infer internal pagination from a similarly
named module, or assume that one SDK call proves one provider request.

Treat inputs as literal data, not scenario-mapper expressions. Test omitted, null, empty text/containers,
`0` and `false` through the actual request mapping. In Forman's `fillDefaults: 'requiredOnly'` mode,
optional omission stays absent; usable defaults fill missing required values, but explicit required null
fails rather than receiving a default.[3] Verify the selected runner's behavior instead of assuming this
mode or the legacy fill behavior applies everywhere.

Keep compatibility handling field-specific. `ifempty` collapses omission, null and empty text; blanket
cleanup can erase an intentional PATCH clear.[4] An app-defined `stripEmpty` is not a universal platform
requirement. Any helper must exist before use and preserve the operation's valid values, including nested
containers, false/zero, dates and intentional clearing.

For an in-scope generic fallback, keep `arbitraryCall` separate from regular operations and set
`arbitraryCallHint: true`.[1] Derive its base/version prefix and nonstandard request behavior from the
existing API-call module or verified Base; constrain destinations to the authorized provider. Test method,
headers, query, Content-Type, structured bodies and already-serialized text. Reproduce a serializer defect
on the selected runtime before adding a workaround; do not assume an old defect still applies.

A JSON execution envelope is not raw-file transport. Prefer documented URL/base64 inputs where suitable;
verify provider-facing binary/multipart support end-to-end rather than claiming a universal ban or inventing
an equivalent operation.

## 4. Save in stages and read back

1. Read current app/version/origin, Endpoint metadata and sections; preserve unrelated/concurrent edits.
   Establish connection/helper dependencies before writing their consumers.
2. Create with supported CREATE fields, then UPDATE context and annotations: these are UPDATE fields in
   the verified SDK contract, not CREATE fields.[1] Keep returned identity; a configure message is not full
   metadata readback.
3. Write `api`, `scope`, `inputParameters` and `outputParameters` sections. `context` is metadata, not a
   fifth section; local filenames do not change remote keys. Preserve JSONC comments. Metadata updates to
   `attachedAccounts` replace the list, so include every intended binding.[1]
4. Read back every changed section, metadata value and binding. Configure can create the entity while
   individual section writes fail: inspect each result and repair with UPDATE, not another CREATE.
   Keep visibility/publication separate and explicitly approved.

## 5. Test and maintain

Use the actual approved Endpoint execution surface with the exact app/version/name and compatible managed
connection. A similarly named module run, ordinary RPC test or definition getter is not Endpoint proof.
Follow the bounded [QA plan](review-and-qa.md): inspect wire inputs, typed outputs, errors, paging boundaries,
defaults and clearing. Isolate writes and clean up only owned test records; missing access or test data
means Blocked/Not run, not Pass. A runtime-only test does not authorize definition changes.

Check compatibility for SDK/CLI/MCP callers and other dependents regardless of scenario usage.[2] Update
cross-referenced context after renames or behavior changes. Trace shared Base/connection/helper consumers;
use a separate helper if Endpoint-specific normalization would change existing modules. Apply the
[maintenance](maintenance.md) and [release](tooling-and-release.md) gates. Report definition review/readback,
actual runtime assertions and publication separately.

**Observed runtime checklist (`eu1.make.com`, `@makehq/sdk`, `@makehq/endpoints-sdk`):**
- Forman array `spec` must be an object (e.g. `{"type": "text"}`), not a bare `"text"` string (otherwise runtime fails with `400 Endpoint input validation failed`).
- IML specifics: use `undefined` rather than an `omit` token (`{{ifempty(parameters.x, undefined)}}` — `omit(...)` is a function); use `substring(s, 0, 4)` instead of JS `startsWith`; Make IML array indexing is 1-based (`{{body.statements[1].rows}}`).
- Private SDK app addressing & visibility: team connections, hooks, `@makehq/endpoints-sdk`, `make.credentialRequests`, and scenario blueprints address custom apps as `app#<remoteName>`. Keep `app.public === false` while calling `makePublic` on individual Endpoints and Modules so team scenarios/SDK callers can run them without publishing the app.
- Icons: verify `setIcon` 512×512 PNG rendering via `getIcon` (Make maps dark pixels to white/opaque on `#000000` themes).
- Live E2E pattern: combine `@makehq/sdk` + `@makehq/endpoints-sdk` + `make.credentialRequests` for headless/interactive OAuth/API-key setup, live watch/webhook delivery checks, active scenario chains, and `make.sdk.rpcs.test`.

## Current-knowledge guide

An Endpoint is an optional addition; a module-only app is complete without one. See
[optional Endpoints](../examples/current-knowledge/guides/optional-endpoints.md).

## Sources

[1] https://raw.githubusercontent.com/integromat/make-typescript-sdk/a21b6b60de71ca96341da76b5329eff83c9ebc2a/src/endpoints/sdk/endpoints.ts
[2] https://unpkg.com/@makehq/endpoints-sdk@0.9.0/README.md
[3] https://unpkg.com/@makehq/forman-schema@2.0.1/README.md
[4] https://developers.make.com/custom-apps-documentation/block-elements/iml.md
