# Arbitrary call

Use this Endpoint for an authorized JSON request to `https://app.ohmyho.st` when a dedicated operation does not cover the task. The attached connection supplies authentication. Check the [ohmyho.st API reference](https://ohmyho.st/api/openapi.json) for the route, permissions and side effects.

For a read-only request with no query parameters, use `GET /v1/projects`.

```json
{
  "url": "/v1/projects",
  "method": "GET"
}
```

This example accepts GET, POST, PUT and DELETE. Paths must start with `/v1/` and use letters, digits, hyphens or underscores in each segment. Use the separate `qs` collection for `limit`, `cursor`, `search` or `environment`. Only `idempotency-key` and `if-match` are accepted in the optional headers. Check the provider's requirements for each route. No redirects are followed.

Pass a typed JSON value in `body` only when the operation accepts one. Successful results include the provider's `statusCode`, selected response `headers` and `body`. Treat the result as private. Writes can change or delete data, and retrying an operation can have additional effects.
