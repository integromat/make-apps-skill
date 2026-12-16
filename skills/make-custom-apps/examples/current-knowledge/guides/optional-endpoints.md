# Optional Endpoints

Back to the [knowledge index](../README.md).

A module-only app can be complete without SDK Endpoints. Add them when the task
calls for reusable operations. An Endpoint can serve direct SDK and AI callers
and also back one or more scenario modules. Creating an Endpoint does not create
a module. Scenario users add the separately defined module to their flow.

## Choose a design

| App design | What to build |
| --- | --- |
| Modules call the provider directly | Keep their existing HTTP contracts. No Endpoint is required simply to support a scenario. |
| The app exposes SDK Endpoints | Give each regular Endpoint one provider request. Include the required [`arbitraryCall` Endpoint](https://developers.make.com/custom-apps-documentation/app-components/endpoints#arbitrary-call-endpoint) with a relative `url`, `method`, `headers`, `qs` and `body`. |
| A scenario should use one of those Endpoints | Create an Action, Search or Universal module. Its Communication section calls a sibling Endpoint by static name with one `input` object. Bind compatible connections and define the scenario form, interface and samples separately. |

[Make's Endpoint guide](https://developers.make.com/custom-apps-documentation/app-components/endpoints)
documents the provider contract and inline calls. For hands-on examples, see
[Building Modules on top of Endpoints](../../../references/sdk-endpoints.md#3a-building-modules-on-top-of-endpoints-endpoints-first-pattern)
and the [ohmyho.st example](../../app-examples/ohmyhost/README.md).

## Map the inputs

Declare each input by name in the Endpoint's `inputParameters` section. Its
request IML reads `parameters.FIELD`. For example, a module can rename a
user-facing field when it calls the Endpoint. This is a module Communication
fragment for a hypothetical `getRecord` Endpoint.

```json
{
  "endpoint": "getRecord",
  "input": { "recordId": "{{parameters.selectedRecord}}" },
  "response": { "output": "{{body}}" }
}
```

The module defines `selectedRecord` in its mappable fields. The Endpoint
declares `recordId` and uses `{{parameters.recordId}}` in its request.
A direct caller passes a literal object such as `{"recordId":"r-42"}`.
Keep dropdowns, mapping expressions and other form behavior in the module.
For searches, preserve the provider's page metadata in the Endpoint and drive
pagination in the [module](../../../references/modules-and-pagination.md#endpoint-backed-modules-endpoints-first-pattern).

## Rationale

Review requirements depend on the requested app design. A module that calls
an Endpoint depends on that Endpoint. Check the target, inputs, outputs and
visibility before changing it. An independent module-only app has no such
dependency. The availability of additional provider routes does not establish
a requirement to expose them all. See [Approval gating](../../../references/review-and-qa.md#2a-approval-gating).

## Pitfalls

* Assuming an Endpoint appears in the scenario builder automatically.
* Combining HTTP directives with `endpoint` on the same step or calling
  another Endpoint from inside an Endpoint.
* Using `inputParameters.name` in request IML or reading an undeclared field.
* Allowing a free-form absolute destination or passing caller-controlled
  authentication headers to the provider. Keep authorization in Base and
  restrict the generic call to the intended service. See
  [universal modules and scopes](universal-modules-and-scopes.md).
* Inferring a missing provider capability solely from an incomplete
  specification. Record an [evidence gap](compatibility-evidence.md).

## Exceptions and applicability

* The requirement for `arbitraryCall` starts when an app defines Endpoints.
  A separate **Make an API Call** module is a scenario design choice.
* [Make's inline call rules](https://developers.make.com/custom-apps-documentation/app-components/endpoints#use-an-endpoint-from-a-module-or-rpc)
  exclude triggers and webhooks. They allow RPCs. See the [RPC troubleshooting
  guidance](../../../references/parameters-and-rpcs.md#dynamic-options-rpcs) for
  the HTTP 424 observed during one EU1 test.

## Evidence and limits

Make documents Endpoint validation and execution. This repository's synthetic
fixture tests a narrower rule. `CK-ENDPOINT-OPTIONAL` keeps the standalone
recipe optional for apps with ordinary modules. `CK-ENDPOINT-INPUT` checks
that inputs read by request IML are declared and use the correct namespace.
Neither check runs Make. Exercise the Endpoint directly and run the scenario
module separately, then compare the expected bundle with the actual output.

## Fixtures

The `optional` and `endpoint` wrapper keys in these fixtures belong to the
local checker. Upload the individual sections when authoring an app.

* [Correct](../recipes/optional-endpoint/correct.json) declares `recordId`
  and `expand` and reads both through `parameters`.
* [Marked required](../recipes/optional-endpoint/incorrect/marked-required.json)
  violates `CK-ENDPOINT-OPTIONAL` by requiring this recipe for module-only apps.
* [Undeclared input](../recipes/optional-endpoint/incorrect/undeclared-input.json)
  violates `CK-ENDPOINT-INPUT` by reading `parameters.recordKey` without a declaration.

## Sources

* [Make custom apps documentation](https://developers.make.com/custom-apps-documentation)
* [Endpoints](https://developers.make.com/custom-apps-documentation/app-components/endpoints)
* [Make TypeScript SDK](https://developers.make.com/make-sdk/make-typescript-sdk)
* [SDK Endpoints reference of this skill](../../../references/sdk-endpoints.md)
* [Module communication schema](../../../references/editor-schemas/api.json)
