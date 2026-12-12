# src/serve — serve a CLI's OpenAPI document as REST

**Goal:** take any `x-cli` document (`<binary>.openapi.json`) and serve it as a plain REST API — real HTTP routes
bound to the same handlers as the CLI, plus a pure OpenAPI 3.1 document and Swagger UI at `/docs`. The HTTP surface
is *not* a new contract: it is the same document read its natural way.

## 1. Why this is mostly a mapping problem, not a translation problem

The CLI spec is already valid OpenAPI 3.1. Every `x-cli-*` rule has a direct HTTP counterpart, so the server reuses
the document 1:1 — no intermediate model, no code generation:

| CLI document | REST server |
| --- | --- |
| `paths` literal segments (subcommand words) | URL path, unchanged (`/item/get/{id}` → `GET /item/get/:id`) |
| templated segments + `x-cli-position` | path parameters (order is validation-only, URLs don't care) |
| `in: query` flags (`--kebab-case`, `x-cli-short`) | query-string parameters by name; the short alias is CLI-only and dropped from the pure doc |
| `requestBody` (stdin) | HTTP request body, parsed by its media type (same `parseBody` logic as the runner) |
| HTTP method (`get` = reads only) | the wire method — already aligned by design |
| responses + `x-cli-exit-code` | the HTTP status — exit codes are ignored by the server, kept for the CLI |
| `x-cli-stream` (stdout/stderr) | ignored; failures are simply the 4xx/5xx response body `{error, status, hint}` |
| `--json` / `x-cli-when-flag` | ignored; REST is always the JSON form (200 → JSON body) |
| `--no-wait` flag + `202` outcome | unchanged: client passes `?no-wait=true`, gets `202 {tasks}`; a later `get` polls it |
| `--timeout` flag | unchanged query param; or an optional server-side cap via config |

Result: **one spec, two runners** (`runCli` for argv, the new HTTP runner for requests), and Swagger UI works
against any OpenAPI tooling with zero custom work because the served document *is* the CLI's contract.

## 2. What "pure OpenAPI" means here

Two documents are served:

- `GET /openapi.json` — the spec with all `x-cli-*` keys stripped (a mechanical deep-strip of
  `/^x-cli-/` at operation, parameter, and response level; the root `x-cli` object is kept out since it's CLI-only).
  Everything else — schemas, examples, standard responses — is untouched. This document validates against plain
  OpenAPI 3.1 tooling (Swagger UI, Redoc, codegen).
- The `x-cli` original stays available at `GET /openapi.cli.json` for tooling that wants the CLI metadata.

Stripping is ~15 lines over the already-parsed `CliSpec`; no second source of truth.

## 3. Architecture

```
src/serve/
  server.ts     createApp(spec, handlers, options) → HTTP app, serve() → listener
  request.ts    HTTP request → HandlerInput  (param coercion, body parse)
  response.ts   HandlerResult / CliError → HTTP outcome
  pure.ts       strip x-cli-* → the served document
  docs.ts       /docs (Swagger UI), /openapi.json, /openapi.cli.json, /health
tests/serve.test.ts, tests/serve-conformance.test.ts — vitest against a real server on an ephemeral port
```

Wiring into the existing kit:

- Reuse `loadSpec`, `commands()`, `deref`, `responseFor` from `src/runner/spec.ts`.
- Reuse `Handler`, `HandlerInput`, `HandlerResult`, `CliError` from `src/runner/run.ts` — **handlers are written
  once and work on both runners**. The only refactor: handlers must not assume `io` writes output (the HTTP runner
  passes an in-memory `Io` that captures nothing; success output comes from `HandlerResult.body`, errors from
  `CliError.status/message/hint`). Audit the library handlers for direct `io.stdout` use — those get a tiny shim
  (an `Io` whose `stdout`/`stderr` append to a buffer the server turns into `text`).
- Reuse `coerce`/`parseDuration` semantics from `src/runner/argv.ts` for query-param coercion.

### Request → HandlerInput

1. Match `req.method` + URL against the spec's paths (literal segments first, then `{name}` slots — same rules as
   `findCommand`, but exact match instead of prefix). Unknown path/method → 404 `{error}`.
2. Path params: `decodeURIComponent`, coerce per schema (`integer`/`number`/`boolean`/`enum`/`pattern`), missing or
   invalid → 400 with the same message style as `parseArgs`.
3. Query params: name-matched (kebab-case). Repeated keys → `type: array` collection; absent → schema `default`;
   `required: true` missing → 400. Unknown query params → 400 (agents get a hint: "unknown flag --xyz").
4. Body: parse per `requestBody.content` media type (`application/json` or text). Required-but-empty → 400.
5. Build `HandlerInput { args, flags, body, io: capturingIo, command }` and call the handler by `operationId`.

### HandlerResult / CliError → HTTP Response

- Success: the status the handler returned (default 200), body = `HandlerResult.body` as JSON; `Content-Type` from
  the response's media type. `text` is dropped (REST is JSON) but optionally served as `text/plain` under
  `Accept: text/plain` — free feature, useful for curl humans.
- `CliError`: `{error, status, hint?, ...detail}` — exactly the CLI's `--json` failure shape, with the matching
  HTTP status (the spec's exit-code table already maps these: 400/404/409/503/500/504).
- Undeclared status: follow `exitCode()`'s rule inverted — the HTTP status is what the handler returned; log a lint
  warning if the operation doesn't declare it.

## 4. Libraries (established, minimal)

| Need | Pick | Why |
| --- | --- | --- |
| HTTP server + routing | **Hono** (`hono` + `@hono/node-server`) | tiny, typed, runs on Node/Bun/Deno/edge; the kit is zero-dep so a small dep budget matters. Alternative: Fastify if the ecosystem maturity is preferred — same design either way, one adapter file differs. |
| Swagger UI at `/docs` | **swagger-ui-dist** (served statically) or the official CDN snippet | renders any OpenAPI 3.1 doc; zero backend coupling since we serve the document itself. |
| Param validation | reuse kit's own `coerce` + JSON Schema via **Ajv 8** (3.1-native) only if schema-level validation is wanted beyond what `coerce` gives | Ajv is the de-facto standard; optional, since `parseArgs` logic already covers CLI cases. |
| Doc validation (dev/test) | **@readme/openapi-parser** or `spectral` in CI, not at runtime | verify the pure doc really is valid OpenAPI 3.1 on every build. |

Decision: Hono + swagger-ui-dist as the default; keep the HTTP layer behind `createServer()` so swapping in Fastify
or bare `node:http` stays a one-file change. If the zero-dep constraint wins in review, fall back to `node:http`
(~80 more lines of routing/coercion glue) — the plan's shape does not change.

## 5. Surface & config

```ts
serve(specFile | CliSpec, handlers, {
  port?: number,            // default 8787
  host?: string,            // default 127.0.0.1 — local-first like the CLI; 0.0.0.0 opt-in
  cors?: boolean,           // default off; on = permissive (documented) or explicit origin list
  maxBodyBytes?: number,    // default 10 MiB; reject larger with 400
  pureOnly?: boolean,       // hide /openapi.cli.json
})
```

Also shipped as a CLI subcommand so any library CLI gets it for free:

```bash
magick-cli serve --port 8787        # serves the same handlers over HTTP
```

`ocli` itself gets `ocli serve specs/ocli.openapi.json`. Health check: `GET /health` → `{ok, version}`.

## 6. Security posture (explicit, documented)

- Binds to `127.0.0.1` by default: this executes the tool locally; it is not an auth boundary (same wording as the
  kit's profiles section).
- Optional bearer-token middleware (`Authorization: Bearer` vs env var) — one small file, off by default.
- `GET` operations are safe to auto-answer; mutating methods (post/put/patch/delete) already exist in the spec and
  map straight through. No extra gating beyond the token; the CLI contract already encodes which methods read.
- Request logging (method, path, status, ms) to stderr, opt-in via `--log`.

## 7. Milestones

1. **M1 — pure document + docs** (`pure.ts`, `docs.ts`): strip extensions, serve `/openapi.json`,
   `/openapi.cli.json`, `/docs`, `/health`. No handlers yet — Swagger UI is live against a library spec (imagemagick)
   on day one. Validates the "pure OpenAPI" claim early.
2. **M2 — request runner** (`request.ts`, `response.ts`): full param coercion + body parse + handler dispatch,
   reusing kit internals. Integration tests in vitest with `fetch` against an ephemeral port, covering: every
   imagemagick/ocli command, 400s (bad type, missing required, unknown flag), 404, body media types, repeated
   array flags, `duration`/`path` formats.
3. **M3 — packaging**: `serve` subcommand wired into `src/tool/main.ts` and library launchers; export
   `createServer`/`serve` from `src/index.ts`; README section + SPEC.md cross-reference ("the same document can be
   served over REST; see src/serve/").
4. **M4 — hardening**: body limit, token middleware, CORS option, request log; a `tests/server.test.ts` matrix run
   over *every* spec in `specs/` and `library/*/`, asserting each operation round-trips (this doubles as a spec
   conformance suite: any operation the server can't route is a lint failure).
5. **M5 — stretch**: `202` task semantics helpers (server-side task store so `?no-wait` works without the caller
   polling a second server); OpenAPI-generation *from* arbitrary CLIs is explicitly out of scope (this kit's whole
   premise is the spec comes first).

## 8. Test strategy

- Unit: pure-strip golden tests (snapshot of stripped imagemagick doc), coercion table (query values → args/flags,
  mirroring existing `argv.ts` tests), error-shape tests (`CliError` → body).
- Integration: boot server per spec, `fetch` each command from `commands(spec)`, assert status ∈ declared responses
  and JSON body matches `components.schemas` where declared.
- CI: validate the served pure doc with an OpenAPI parser before the server test (M1 gate).

## 9. Open questions (decide at M1)

- Hono vs Fastify vs node:http — default Hono; revisit if dep policy says zero.
- Swagger UI: bundled `swagger-ui-dist` (~+2 MB) vs CDN `<script>` (offline-hostile). Default: bundled, since the
  kit already ships files.
- Should `serve` respect focused profiles (SPEC §5) to expose only a subset of operations? Cheap win: filter
  `commands()` by profile before routing/serving. Leaning yes, behind `{profile?: string}`.
