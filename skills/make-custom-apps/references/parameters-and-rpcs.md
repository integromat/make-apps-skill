# Parameters and RPCs

Load this reference when defining module inputs, output interfaces, dropdowns,
search buttons, or dynamic fields. Use [modules-and-pagination.md](modules-and-pagination.md)
for emitted bundles and [iml-functions.md](iml-functions.md) for transformations.

## Route fields to the correct component

| Surface | Purpose |
| --- | --- |
| Connection parameters | Credentials and account configuration collected when creating a connection. |
| Static parameters | Trigger configuration; there is no preceding bundle to map. |
| Mappable parameters | Action/search inputs entered literally or mapped from earlier modules. |
| Interface | The schema of each emitted output bundle, not an input form. |
| Samples | A representative output object, not another field-definition array. |

Follow the dedicated Static parameters guide: use the static tab for triggers and
leave it empty for non-trigger inputs. Do not interpret a local `parameters` file
as a JavaScript preprocessing stage. File names and export keys depend on the editor.
Refresh the scenario after changing mappable fields or interfaces before diagnosing
an apparent stale schema as a failed deployment.

Sources: [Static parameters](https://developers.make.com/custom-apps-documentation/component-blocks/parameters.md),
[Mappable parameters](https://developers.make.com/custom-apps-documentation/component-blocks/mappable-parameters.md),
[Interface](https://developers.make.com/custom-apps-documentation/component-blocks/interface.md),
[Samples](https://developers.make.com/custom-apps-documentation/component-blocks/samples.md).

## Define types and validation deliberately

- Keep stable machine-readable `name` values separate from human-readable labels.
- Use Make types such as `text`, `number`, `integer`, `uinteger`, `boolean`, `date`,
  `collection`, `array`, and `buffer`; do not translate JSON Schema types mechanically.
- Keep opaque identifiers as text unless the provider requires a numeric value.
  A numeric-looking identifier can have leading zeros or exceed safe integer precision.
- Use `required`, defaults, and optional fields according to the provider operation.
  Creation and partial update rarely need identical required-field rules.
- Text supports **`validate.pattern`, `validate.min`, and `validate.max`**.
  Numeric, integer, and unsigned-integer fields support **`validate.min` and `validate.max`**.
- Put regex and range constraints inside `validate`, not JSON Schema-style top-level
  `pattern`, `minimum`, or `maximum`. Anchor a regex when validating the whole string.

Documented text-validation fragment:

```json
{
  "name": "validated",
  "type": "text",
  "label": "Validated string",
  "validate": {"pattern": "^[A-Z ]+$", "min": 10, "max": 32}
}
```

Numeric-validation fragment:

```json
{
  "name": "thinking",
  "type": "integer",
  "label": "Input a number from 1 to 10",
  "validate": {"min": 1, "max": 10}
}
```

These demonstrate SDK syntax, not constraints to impose on every provider field.

Sources: [Text](https://developers.make.com/custom-apps-documentation/block-elements/parameters/text.md),
[Number](https://developers.make.com/custom-apps-documentation/block-elements/parameters/number.md),
[Integer and Uinteger](https://developers.make.com/custom-apps-documentation/block-elements/parameters/integer-uinteger.md).

## Collections, arrays, and intentional empty values

Define a collection's `spec` as an array of named fields. For an array of primitive
values, use an object `spec`, such as `{"type":"text"}`. For collections, Make documents
both an array of named field definitions and `spec: {type: "collection", spec: [...]}`
(with an optional collection label). Preserve a valid existing form; match the payload nesting.
Array length constraints use `validate.minItems` and `validate.maxItems`.

Preserve `false` and `0`. Prefer direct parameter mapping over truthiness-based
omission. Distinguish absent values from explicit `null`, an empty string, or an
empty array: those may intentionally clear a field. Do not run a generic
"remove empty" transform over every update request.

For selects, keep `label` separate from the API's `value`; retain the identifier's
actual type. Use `spec` only for an intentional value conversion. A mapping toggle
and static option validation are different concerns; check `mode`, `dynamic`, and
`validate` behavior rather than assuming all typed or mapped values are equivalent.

Sources: [Collection](https://developers.make.com/custom-apps-documentation/block-elements/parameters/collection.md),
[Array](https://developers.make.com/custom-apps-documentation/block-elements/parameters/array.md),
[Select](https://developers.make.com/custom-apps-documentation/block-elements/parameters/select.md),
[Handling empty inputs](https://developers.make.com/custom-apps-documentation/best-practices/input-parameters/processing-of-input-parameters.md#handling-arrays-nulls-and-empty-strings).

## Form quality (UX guidance, not schema rules)

These points make a form readable. They are recommendations from the public
[mappable parameters](https://developers.make.com/custom-apps-documentation/best-practices/input-parameters/mappable-parameters)
and [parameter hints](https://developers.make.com/custom-apps-documentation/best-practices/naming-conventions/input-parameters/parameter-hints)
pages plus authoring judgment (option descriptions below are judgment only). A layout or
wording deviation is advice to raise, not a validation failure. A wrong type that loses a
value or contradicts documented provider behavior is a different matter: see "Accurate
types". An existing app's parameter names and types should not change in place without
checking what saved scenarios already map.

- **Order.** Required parameters first, then conditionally required, then optional. A
  logical group overrides that order: a start and an end, or the parts of one address,
  stay together even when their required status differs. Put `advanced` parameters at the
  bottom. In a search or list module, `Limit` is the last parameter.
- **Conditionally required fields.** Do not mark a field `required: true` at the top level
  when the provider requires it only in some states ("only when Type is Custom"): the flag
  would demand it in every state. Where the form supports it, place the field in the
  structure that is only active for that case (a selected branch or nested fields, or fields
  supplied by a condition-aware RPC) and keep `required: true` there, where it is true. Where
  there is no such structure, leave the flag off and say it in the help text ("Required when
  Type is Custom."), so the user does not learn it from a failed run. Do not invent
  conditional syntax.
- **Array wording.** Three labels name three things: the array `label` is the whole list
  (`Attendees`), an item `spec.label` is one entry (`Attendee`), and `labels.add`
  replaces the add button text (`Add attendee`). Keep them coherent. An item label needs
  the collection form `spec: {"type": "collection", "label": "Attendee", "spec": [...]}`;
  the documented array-of-fields form has no item label.
- **Option descriptions (inferred UX guidance).** The public Select and mappable-parameters
  pages give no option-description guidance, so do not cite them for it. When choices differ
  in meaning that a bare label cannot carry and the authoring or editor schema in use
  accepts `option.description`, give each option its own `description` and verify the
  section is accepted and read back. Otherwise explain the choices in the field's help text.
  Do not assume the field for an RPC's `{label, value}` output.
- **Accurate types.** Declare the type the value really is: `date` for a date-time,
  `number` or `integer` for numbers, `boolean` for flags, `text` for opaque identifiers.
  The exception is a value that is only a date (`2026-10-29`) or only a time of day
  (`14:30`): it is not a date-time, so declare it `text` and state the exact format in
  the help text. A `date` parameter would offer and produce a full date-time. Choosing a
  more accurate type for a value that already works is advice. A type the schema rejects,
  one that loses or alters the value, or one that contradicts documented provider behavior
  is a defect when evidence shows it.

Guides: [labels and visibility](../examples/current-knowledge/guides/labels-visibility.md),
[selectors and mode](../examples/current-knowledge/guides/selectors-mode.md),
[interfaces and required flags](../examples/current-knowledge/guides/interfaces-required.md).

## Dynamic options RPCs

RPCs execute during scenario configuration, not as substitutes for action execution.
Bind each RPC to the same connection or connection list as its calling module (and add
`altConnection` when an RPC picker such as a project list is shared with a module on a
secondary connection). Keep the connection compatible even when the RPC returns static options.

[Make documents inline Endpoint calls from RPCs](https://developers.make.com/custom-apps-documentation/app-components/endpoints#use-an-endpoint-from-a-module-or-rpc).
Use a static sibling `endpoint` name and a single `input` object. An RPC still owns
its option labels, values and result limit. Keep `rpc://` selectors on the module
form. The Endpoint receives the selected value as a declared input.

**EU1 observation.** In the [ohmyho.st example](../examples/app-examples/ohmyhost/README.md),
`make.sdk.rpcs.test` returned HTTP 424 (`Endpoint not found`) on `eu1.make.com`
with and without pagination. Test the picker in the target environment. If the
error persists after checking the app version, exact Endpoint name, visibility
and connection, use the same provider operation via a Base-inherited relative
HTTP request in the RPC. Remove the delegation fields from that request.
Retest the RPC and the actual dropdown separately.

Use a select's `"options": "rpc://getUsers"` for a bounded list. Return an array
of `{label, value}` objects through iteration and output. A standard response fragment is:

```json
{
  "response": {
    "limit": 500,
    "iterate": "{{body.users}}",
    "output": {"label": "{{item.name}}", "value": "{{item.id}}"}
  }
}
```

Choose the real array path and a useful bounded limit; do not fetch an entire
account merely to open a dropdown. Prefer a search button when provider-side
search exists and the available records cannot fit a practical options list.
Use `mode: "edit"` for mappable identifier selectors in Get, Update, and Delete
modules; the RPC guide requires it. Search/List and Create follow hierarchy-based
recommendations (see the selectors guide), and the user can still choose a value.
The form accepts five `mode` values: `edit` and `map` open the mappable field,
`choose`, `chose`, and `pick` open the picker. `chose` is an accepted legacy
spelling, not a typo, so do not report it or ask for a change; only a value
outside these five is a defect.

Sources: [RPC connection contract](https://developers.make.com/custom-apps-documentation/app-components/rpcs.md),
[Dynamic options](https://developers.make.com/custom-apps-documentation/app-components/rpcs/dynamic-options-rpc.md),
[RPC usability and limits](https://developers.make.com/custom-apps-documentation/best-practices/remote-procedure-calls.md).

## Dependent options, fields, and interfaces

- Use `options.store` together with `options.nested` for dependent selects.
  The selected parent field is available through `parameters.<name>` in the child RPC.
- Let module parameters flow to linked RPCs; use documented RPC query parameters
  for additional fixed context rather than interpolating arbitrary unsupported syntax.
- Filter on the provider when possible. The documented `iterate.container` plus
  `iterate.condition` form can filter returned options when server filtering is unavailable.
- For dynamic fields, return Make parameter definitions with `name`, `type`, and
  appropriate labels, not `{label, value}` options or raw provider schema objects.
- Reference a fields RPC in the mappable-parameter array, alone or alongside fixed
  fields. Translate provider `string` into Make `text` rather than forwarding it.
- For a dynamic **output** interface, intentionally reference the schema RPC from
  Interface. Do not add input dropdown options to ordinary output fields by accident.
- For an instant trigger's dynamic interface, use the documented `webhook.*`
  context for webhook data, rather than assuming incoming `payload` is present at edit time.
- Dynamic sample RPCs return one sample object; set `response.limit: 1` when iterating.

Sources: [Dynamic fields](https://developers.make.com/custom-apps-documentation/app-components/rpcs/dynamic-fields-rpc.md),
[Dynamic interface](https://developers.make.com/custom-apps-documentation/component-blocks/interface.md#dynamic-interface-using-rpc),
[Dynamic samples](https://developers.make.com/custom-apps-documentation/app-components/rpcs/dynamic-sample-rpc.md).

## Current-knowledge guides

Open the guide for the question at hand; each carries sources, applicability, exceptions and
authored synthetic correct/incorrect fixtures (static teaching material, not runtime proof).

- Selector mode, dependent options, options vs schema RPCs:
  [selectors and mode](../examples/current-knowledge/guides/selectors-mode.md).
- RPC limit, page size and one-based pages (a recommendation, not a provider cap):
  [RPC page budgets](../examples/current-knowledge/guides/rpc-page-budgets.md).
- Required flags, interface drift, falsy values:
  [interfaces and required flags](../examples/current-knowledge/guides/interfaces-required.md).
- Labels and field visibility (cosmetic wording vs behavior), array label vs item label vs
  `labels.add`, field order:
  [labels and visibility](../examples/current-knowledge/guides/labels-visibility.md).
- Options, fields and sample RPCs; metadata-driven schemas:
  [dynamic data and files](../examples/current-knowledge/guides/dynamic-data-and-files.md).
- Omit, clear and set, and what an interface does and does not convert:
  [outputs, empty values and updates](../examples/current-knowledge/guides/outputs-empty-values-updates.md).

## Verification gate

- Resolve every `rpc://` reference and custom helper against a defined component.
- Verify empty, single, and large option sets, parent changes, expired credentials,
  duplicate labels, identifier types, and manual/mapped entry.
- Assert dynamic fields and interfaces use supported types and unique stable names.
- Check output schemas against real bundle shape, including dates, nested arrays,
  optional fields, and file semantics. A sample is not proof of all possible fields.
- Keep fixture data synthetic or sanitized. Report UI/RPC execution separately
  from static JSON checks; an upload alone does not prove the selector opens.
