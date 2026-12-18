# Policy and trace formats

Work in the [prepared copy](../../references/app-factory.md#try-it-in-a-scratch-directory). Use [the synthetic records API](../examples/records.yaml), [its reviewed policy](../examples/records.policy.json) and [independent exchanges](../examples/records.traces.yaml) together.

```sh
node scripts/factory.mjs --openapi examples/records.yaml --policy examples/records.policy.json --fixtures examples/records.traces.yaml --out /tmp/records-preview --strict
```

## Policy

- `name` gives the local slug. `effects` maps each exact operation ID to `read`, `create`, `update` or `delete`. An unclassified operation stays disabled. Check effects in the provider documentation. A GET can trigger a real-world action.
- For authenticated apps, `probe.operation` selects a separately reviewed, non-billable GET without required arguments. `probe.field` is a documented top-level identity field on that response. Check whether an anonymous caller receives the same field. Never pick an account route that returns credential material. An absent protected test leaves the connection incomplete and the report open.
- `generic` is an explicit list of permitted read operation IDs returning HTTP 200 on static paths. The generic Endpoint accepts a relative path from this set and GET. Keep `headers`, `qs` and `body` empty. This restricted template never forwards extra caller-supplied values. Without approved routes the generic pair remains open and the draft is incomplete.
- `reference` can identify the provider's public HTTPS documentation in the generic Endpoint context. Use a URL without credentials, a query or a fragment. Check the context and supply a current documentation reference before handoff.
- `fields` lists ambiguous names that are provider JSON fields in this API, not credentials. Only `key` is accepted. It is admitted in request bodies and responses, never as a query, header or path parameter. Any other entry fails with `POLICY_FIELD`.
- `samples` optionally maps an operation ID to a synthetic response payload. Use no personal data, tokens, credentials or private IDs. Samples ship with the generated modules. All operations stay drafts.
- The stable Endpoint ID matches the module ID except for `arbitraryCall` and `makeApiCall`. Endpoint inputs use named JSON schemas. Each scenario module sends `endpoint` and `input`. A regular Endpoint returns the original JSON. The module maps an object to its fields and wraps a scalar or an untyped result under `data`. Top-level arrays require a separate check of Make's inline unwrapping. The generic Endpoint returns `statusCode`, filtered `headers` and `body`. See [the Endpoint contract](../../references/sdk-endpoints.md#values-generic-requests-and-transport).

## Fixture contract

Use a YAML or JSON array of synthetic cases. The fixture file is private input. Reports store hashes, counts and diagnostic codes. Do not supply real credentials, production traces, cookies or private customer responses.

| Field | Meaning |
| --- | --- |
| operation | Exact Endpoint ID, `arbitraryCall` or `$connection` |
| input | Object of logical values. For example, a header `X-Locale` becomes input `X_Locale`. Omit missing optional fields. |
| request | Independently observed or transcribed `method`, full `url` without query, optional `headers`, `query` and JSON `body`. Compare query values as strings, headers case-insensitively and JSON bodies with types intact. Include Content-Type for JSON bodies. |
| response | Integer `status` and either parsed `body` or one JSON string in `raw`. Optional response `headers` exercise filtering. |
| expect | For a regular operation, `{statusCode, data}` asserts the provider status and original JSON in the test. For a `204` operation, omit the response body and expect `{statusCode: 204}`. For a generic call, assert `{statusCode, headers, body}`. Use `{authorized: true}` for a successful validation fixture or `{error: true}` for rejection. |
| expectBundles | For a list operation, specify the exact array of module bundles separately. A list without hits produces `[]`. An untyped item becomes `{data: item}`. |

Use the literal synthetic value `TEST_KEY` for keys or tokens and `TEST_USER` for Basic usernames. The Basic header is the base64 encoding of `TEST_USER:TEST_KEY`. Never use the actual API key. Check at least one success and one rejection for every emitted operation and the connection. Add missing optional values, empty lists, a single record, false, zero, special characters, 200 responses with business errors, quotas and denied scopes. The simulated connection case runs independently. Where a probe is missing, synthetic direct calls may still check a mapping, and the connection remains unresolved.

## Real npm example

```sh
node scripts/factory.mjs --npm '@oregister/n8n-nodes-openregister@0.1.1' --integrity 'sha512-Gd6uNTykWWyvgAvSIB+u0wV3/XqVLH2LmvolQYnW5iC9Fx6OAtUDioI/jFdf8jKj0oeyxuaRjH8fYvr+77Mhug==' --policy examples/openregister.policy.json --fixtures examples/openregister.traces.yaml --out /tmp/openregister-review
```

All five named requests can be compared with independent synthetic projections. Three use n8n's [rootProperty behavior](https://github.com/n8n-io/n8n/blob/master/packages/core/src/execution-engine/routing-node.ts). The vendor documents arrays for [holdings](https://docs.openregister.de/endpoint/company-holdings.md), [owners](https://docs.openregister.de/endpoint/company-owners.md) and [search results](https://docs.openregister.de/endpoint/autocomplete-company.md). The policy's `lists` map records those exact fields. The Endpoint preserves the provider JSON. The module emits one bundle per element. A list fixture must separately include `expectBundles`. Test empty, singleton and multiple results as well as a mismatched field. The adapter only accepts a single literal root property, and requires evidence that it is an array. A scalar root property needs separate handling. Inspect the configurable origin and the unanswered connection check. The [company request](https://docs.openregister.de/endpoint/company.md) consumes credits. This example fetches only the pinned package from npm. Its examples use synthetic responses and the report stays open.

## Limits

Local JSON pointers, fixed HTTPS origins, one authentication scheme per app, Bearer, Basic, API key in header or query, scalar parameters, JSON object bodies, required JSON arrays of objects sent as one `body` input and `204` write responses without content are supported within the tested subset. Keep OAuth renewal, signing, XML, files, conditional inputs, dynamic pickers, webhooks, pagination and multi-request operations in specialist review. Unsupported or incomplete operations must stay visible. A form, schema or sanitized log cannot verify a provider's runtime behavior.
