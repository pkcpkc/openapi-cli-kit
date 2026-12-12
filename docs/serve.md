# Serve a CLI as REST

The same document and the same handlers behind HTTP. No translation: the CLI mapping *is* the REST mapping.

| The document says | On the wire |
| --- | --- |
| path `/item/get/{id}` | `GET /item/get/a1` |
| query flag `--size 512x512` | `?size=512x512` (repeated keys fill arrays) |
| request body (stdin) | the HTTP body |
| `CliError(404, …, hint)` | `404 {"error":…,"status":404,"hint":…}` |
| exit codes, streams, `--json` | play no part — REST is always the JSON form |

```mermaid
flowchart LR
  S["tool.openapi.json"] --> R["CLI runner<br/>(argv, exit codes)"]
  S --> H["HTTP server<br/>src/serve"]
  W["handlers.ts"] --> R & H
  H --> D["/openapi.json<br/>pure OpenAPI, x-cli-* stripped"]
  H --> U["/docs<br/>Swagger UI"]
```

## Serve it

```ts
import { serve } from 'openapi-cli-kit/serve';

const server = await serve(new URL('./tool.openapi.json', import.meta.url), handlers(), { port: 8787 });
```

```bash
curl localhost:8787/item/get/a1
curl -X POST localhost:8787/item/run/a1?timeout=60s
open localhost:8787/docs        # Swagger UI over the pure document
```

Or with the launcher, over an entry module exporting `{ spec, handlers }`:

```bash
cli2openapi cli/tool/entry.ts --port 8787 [--host 127.0.0.1] [--cors] [--token TOKEN] [--log]
```

## Endpoints

| Route | What |
| --- | --- |
| every command | one route per operation, method and path as documented |
| `GET /openapi.json` | the pure document (`x-cli-*` stripped) |
| `GET /openapi.cli.json` | the full document (hide with `pureOnly`) |
| `GET /docs` | Swagger UI |
| `GET /health` | `{ok, title, version}` |

## Options (`ServeOptions`)

| Option | Default | What |
| --- | --- | --- |
| `port` / `host` | `8787` / `127.0.0.1` | where it listens |
| `token` | off | command routes need `Authorization: Bearer <token>` |
| `cors` | off | permissive CORS headers |
| `maxBodyBytes` | 10 MiB | bigger bodies: 400 |
| `pureOnly` | off | hide `/openapi.cli.json` |
| `log` | off | one line per request on stderr |
| `cwd` | process's | what `format: path` values resolve against |

**Security:** it binds `127.0.0.1` by default because it executes the tool locally — it is not an auth boundary. Put
`--token` or a proxy in front when it must leave the machine.

Design notes: [serve-plan.md](serve-plan.md).
