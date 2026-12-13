# SDK Endpoints: design, author, verify

Use this reference for **Endpoint definitions** and modules that reuse them. Start with the
[Hacker News walkthrough](endpoint-module-e2e.md) for a working example. The default is the SDK
[authoring route](tooling-and-release.md#typescript-sdk-upload-and-readback): `make.sdk.endpoints`
manages definitions; `@makehq/endpoints-sdk` executes them.[1][2] When MCP is explicitly selected, use
advertised, authorized `custom_app_endpoint_*` tools and their current contracts; CLI/editor selections
are likewise preserved.

## 1. Design the operation set

- A module-only app can be complete. When defining Endpoints, include the required
  [arbitraryCall](https://developers.make.com/custom-apps-documentation/app-components/endpoints#arbitrary-call-endpoint)
  alongside the regular operations.
- Each regular Endpoint owns a single provider operation and returns its JSON resource.
  Give alternate routes, job creation, status checks and downloads separate contracts.
  Keep binary transfer, business orchestration and traversal outside regular Endpoints.
- Inspect existing module requests and verify the provider's current API. Deduplicate operations
  and retain existing callable IDs. A module and an Endpoint may have different names.
  Give new Endpoints verb-first camelCase names and describe their inputs and effects.
- See [Make's current communication rules](https://developers.make.com/custom-apps-documentation/app-components/endpoints#communication)
  and the [module and connection examples](endpoint-connections.md).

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
reuse Base authentication/error handling and verified app helpers. Return the provider JSON unchanged from regular operations.
Put any scenario-specific projection in the calling module. For GraphQL, use a fixed operation document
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
    "help": "Request one to 100 items per page.",
    "required": false,
    "schema": { "type": "integer", "minimum": 1, "maximum": 100 }
  },
  {
    "name": "headers",
    "type": "json",
    "label": "Additional headers",
    "help": "Use only the headers explicitly allowed by this operation.",
    "required": false,
    "schema": {
      "type": "object",
      "propertyNames": { "enum": ["accept-language", "if-none-match"] },
      "maxProperties": 2,
      "additionalProperties": { "type": "string", "minLength": 1, "maxLength": 512 }
    }
  }
]
```

**EU1 observations and input guidance**
- Dereference all `$ref` pointers inline before uploading so schemas are standalone Draft-07 (`minimum`, `maximum`, `pattern`, `enum`, `oneOf`, `uniqueItems`, `additionalProperties`).
- **Nameless root-wrapper trap:** uploading a single entry `[{"type": "json", "schema": {"type": "object", "properties": {"limit": ...}}}]` without `"name"` passes `setSection`/`getSection` readback, **but fails `POST /endpoints/v1/execute` (`@makehq/endpoints-sdk`) with HTTP `400 Endpoint input validation failed`** for any non-empty flat payload (using `"name": "payload"` wraps callers in `{ "payload": { ... } }` and requires `parameters.payload.*`). Naming each parameter keeps flat inputs, validates constraints at runtime (for example rejecting `limit: 999` with HTTP 400), and pairs cleanly with free-form key/value maps (`additionalProperties`) or union types (`oneOf`) that Forman `collection` without `spec` cannot model.
- This creates a clean split: Endpoints hold the strict JSON-Schema wire contract for SDK/CLI/MCP callers, while scenario Modules layer Forman `expect` inputs (`rpc://` dropdowns, cascading pickers, `mode: "edit"`) on top.

## 3a. Building Modules on top of Endpoints (Endpoints-first pattern)

In the same app version, create the Endpoint and its scenario module as separate components.
The module calls the Endpoint by its **static technical name**. It evaluates a single `input`
object in the module context. The same Endpoint can serve several modules, each with its own
form, interface and samples. See the [complete walkthrough](endpoint-module-e2e.md).

| Caller | How to implement it |
| --- | --- |
| Action | Use `endpoint` and `input`. Project the Endpoint result from `body` in the module. |
| Search | Request one page per call. Iterate the result and set the total limit and `pagination` on the module. |
| Universal REST | Map scenario fields into `arbitraryCall`. Return the envelope including the provider status. |
| Compound Action | Sequence steps in a module `api` array. Use `response.temp` and `condition` for dependencies. |
| RPC | Delegation is documented. Exercise the exact picker and connection in the target environment. |
| Polling trigger | Use its own Communication, trigger state and Epoch. Inline Endpoint calls are unavailable. |
| Instant trigger or webhook | Use the webhook and its lifecycle sections. Inline Endpoint calls are unavailable. |
| Connection check | Use independent validation Communication and `parameters.*`. Base does not apply during setup. |
| Another Endpoint | Nesting is unsupported. Move the sequence to the caller. |

Do not mix HTTP settings such as `url`, `method`, `headers`, `qs` or `body` with `endpoint`
in the same step. The [editor schema](editor-schemas/api.json) also supports the object form
`{ "name": "listProjects", "connection": "..." }` for a connection override. Bind and test
the intended account. Never expose a credential value or connection ID as a tool input.

The [Search example](../examples/app-examples/ohmyhost/modules/listProjects/api.imljson)
uses `pagination` as the JSON property. The schema definition is named `endpointPagination`.
The original page size survives subsequent calls because `mergeWithParent` is true.

```json
{
  "endpoint": "listProjects",
  "input": { "limit": 50 },
  "response": { "iterate": "{{body.items}}", "output": "{{item}}", "limit": "{{parameters.limit}}" },
  "pagination": {
    "mergeWithParent": true,
    "input": { "cursor": "{{body.next_cursor}}" },
    "condition": "{{!!body.next_cursor}}"
  }
}
```

Keep continuation metadata in the Endpoint result. Count page requests and compound steps
against the documented limit of 100 inline calls per execution. Never use IML to construct
the Endpoint name. Inline success exposes the result as `body` with a synthetic status of
200. For `arbitraryCall`, read the provider status from `body.statusCode`. A top-level array
with one entry unwraps to that entry and an empty array becomes `{}`. Use
`response.unwrap: false` to preserve the array or `response.iterate` to emit bundles.

[Make documents inline RPC calls](https://developers.make.com/custom-apps-documentation/app-components/endpoints#use-an-endpoint-from-a-module-or-rpc).
An earlier EU1 test of `make.sdk.rpcs.test` returned HTTP 424 with and without pagination.
If that happens, check the exact app version, Endpoint name and connection bindings. Retest
in the picker and use a Base-backed relative request if needed. The
[ohmyho.st example](../examples/app-examples/ohmyhost/README.md) demonstrates that fallback
and a conditional two-Endpoint export Action.

### Values, generic requests and transport

Treat inputs as literal data, not scenario-mapper expressions. Test omitted, null, empty text/containers,
`0` and `false` through the actual request mapping. In Forman's `fillDefaults: 'requiredOnly'` mode,
optional omission stays absent; usable defaults fill missing required values, but explicit required null
fails rather than receiving a default.[3] Verify the selected runner's behavior instead of assuming this
mode or the legacy fill behavior applies everywhere.

Keep compatibility handling field-specific. `ifempty` collapses omission, null and empty text; blanket
cleanup can erase an intentional PATCH clear.[4] An app-defined `stripEmpty` is not a universal platform
requirement. Any helper must exist before use and preserve the operation's valid values, including nested
containers, false/zero, dates and intentional clearing.

Use `arbitraryCall` with only `arbitraryCallHint` true. Include a required relative `url`
and `method`, optional `headers` and `qs`, and `body` of type `any`. Add help to all fields.
Return `statusCode`, `headers` and `body`. Its context documents the Base URL, a sample GET
path without query parameters and the API reference. Derive the prefix once from Base.
Constrain destinations, redirects, header names and query fields. Check that callers cannot
override credentials. Test both direct and module calls with actual request data types.
See the [restricted example](../examples/app-examples/ohmyhost/endpoints/arbitraryCall/api.imljson).

The current [binary data rules](https://developers.make.com/custom-apps-documentation/app-components/endpoints#binary-data)
require JSON transport. Use an actual provider-supported URL or encoded representation for
such operations, or leave them out of Endpoint coverage and document the limitation.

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
- Private SDK app addressing & visibility: team connections, hooks, `@makehq/endpoints-sdk`, `make.credentialRequests`, and scenario blueprints address custom apps as `app#<remoteName>`. Keep the parent app private. With approval, enable the intended Endpoints and modules individually. Verify the team installation, component visibility and actual execution separately.
- Icons: verify `setIcon` 512×512 PNG rendering via `getIcon` (Make maps dark pixels to white/opaque on `#000000` themes).
- Live E2E pattern: combine `@makehq/sdk` + `@makehq/endpoints-sdk` + `make.credentialRequests` for headless/interactive OAuth/API-key setup, live watch/webhook delivery checks, active scenario chains, and `make.sdk.rpcs.test`.

## Current-knowledge guide

Module-only apps may omit Endpoints. When a module delegates, its target becomes a required dependency. See
[optional Endpoints](../examples/current-knowledge/guides/optional-endpoints.md).

## Sources

[1] https://raw.githubusercontent.com/integromat/make-typescript-sdk/a21b6b60de71ca96341da76b5329eff83c9ebc2a/src/endpoints/sdk/endpoints.ts
[2] https://unpkg.com/@makehq/endpoints-sdk@0.18.0/README.md
[3] https://unpkg.com/@makehq/forman-schema@2.0.1/README.md
[4] https://developers.make.com/custom-apps-documentation/block-elements/iml.md
