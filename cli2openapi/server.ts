import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { serve as listen } from '@hono/node-server';
import { parseBody, type Handlers, type Io } from '../src/runner/run.ts';
import { CliError } from '../src/runner/errors.ts';
import { loadSpec, commands, type CliSpec } from '../src/runner/spec.ts';
import { docsHtml, swaggerAsset, swaggerAssetsDir } from './docs.ts';
import { pureSpec } from './pure.ts';
import { pathArgs, queryFlags, readBody } from './request.ts';
import { errorOutcome, resultOutcome, type HttpOutcome } from './response.ts';

/**
 * Serves a CLI's OpenAPI document as REST: one route per command (the spec's paths, methods and parameters as they
 * are), the same handlers behind it, and the document itself at `/openapi.json` (pure OpenAPI, `x-cli-*` stripped)
 * with Swagger UI at `/docs`. The CLI runner and the HTTP runner share coercion, handlers and error shapes, so the
 * two surfaces cannot drift.
 */

export interface ServeOptions {
  /** Default 8787; `0` picks a free port (tests). */
  port?: number;
  /** Default `127.0.0.1`: this executes the tool locally, so it stays on the machine unless asked otherwise. */
  host?: string;
  /** Permissive CORS headers; default off. */
  cors?: boolean;
  /** Serve only the pure document, hiding `/openapi.cli.json`; default off. */
  pureOnly?: boolean;
  /** Request bodies above this many bytes are refused (400); default 10 MiB. */
  maxBodyBytes?: number;
  /** When set, command routes require `Authorization: Bearer <token>` (docs and health stay open). */
  token?: string;
  /** Log one line per request to stderr; default off. */
  log?: boolean;
  /** The working folder `format: path` values resolve against; default the process's. */
  cwd?: string;
}

export interface RunningServer {
  /** Where to reach it (`http://127.0.0.1:<port>`; `0.0.0.0` reports as localhost). */
  url: string;
  port: number;
  app: Hono;
  close: () => Promise<void>;
}

const DEFAULT_MAX_BODY = 10 * 1024 * 1024;

/** `/item/get/{id}` as Hono's `/item/get/:id`. */
const toHonoPath = (p: string) => p.replace(/\{[^}]+\}/g, (slot) => `:${slot.slice(1, -1)}`);

const response = (o: HttpOutcome) => new Response(o.body, { status: o.status, headers: { 'content-type': o.contentType } });

/** The app without a listener (tests use `app.request()`); `serve()` puts it on a port. */
export function createApp(spec: CliSpec, handlers: Handlers, options: ServeOptions = {}): Hono {
  const cwd = options.cwd ?? process.cwd();
  const maxBody = options.maxBodyBytes ?? DEFAULT_MAX_BODY;
  const app = new Hono();
  if (options.cors) app.use('*', cors());

  const guard = (route: (c: Context) => Promise<Response>) => async (c: Context): Promise<Response> => {
    if (options.token && c.req.header('authorization') !== `Bearer ${options.token}`) {
      return response(errorOutcome(new CliError(401, 'Unauthorized', 'Send the token as Authorization: Bearer <token>')));
    }
    return route(c);
  };

  app.get('/health', (c) => c.json({ ok: true, title: spec.info.title, version: spec.info.version }));
  app.get('/openapi.json', (c) => c.body(JSON.stringify(pureSpec(spec)), 200, { 'content-type': 'application/json' }));
  if (!options.pureOnly) app.get('/openapi.cli.json', (c) => c.body(JSON.stringify(spec), 200, { 'content-type': 'application/json' }));

  const assets = swaggerAssetsDir();
  app.get('/docs', (c) => c.body(docsHtml(spec.info.title, assets !== null), 200, { 'content-type': 'text/html; charset=utf-8' }));
  if (assets) {
    for (const file of ['swagger-ui.css', 'swagger-ui-bundle.js'] as const) {
      app.get(`/docs/${file}`, (c) => {
        const asset = swaggerAsset(assets, file);
        return c.body(new Uint8Array(asset.body), 200, { 'content-type': asset.contentType });
      });
    }
  }

  for (const command of commands(spec)) {
    const handler = handlers[command.op.operationId];
    app.on(command.method.toUpperCase(), toHonoPath(command.path), guard(async (c) => {
      const started = Date.now();
      let outcome: HttpOutcome;
      try {
        if (!handler) throw new CliError(500, `No handler for ${command.op.operationId}`);
        const args = pathArgs(command, c.req.param(), cwd);
        const flags = queryFlags(command, new URL(c.req.url).searchParams, cwd);
        let body: unknown;
        const requestBody = command.op.requestBody;
        if (requestBody) {
          const text = await readBody(c.req.raw, maxBody);
          if (!text.trim()) {
            if (requestBody.required) throw new CliError(400, `Send ${requestBody.description ?? 'the input'} as the request body`);
          } else {
            body = parseBody(text, Object.keys(requestBody.content)[0]);
          }
        }
        const captured = { out: '', err: '' };
        const io: Io = {
          stdout: (text) => void (captured.out += text),
          stderr: (text) => void (captured.err += text),
          readStdin: async () => null,
          cwd,
          env: process.env,
        };
        const result = await handler({ args, flags, body, io, command });
        const accept = c.req.header('accept') ?? '';
        const wantsText = /text\/plain/.test(accept) && !/application\/json/.test(accept);
        outcome = resultOutcome(spec, command, wantsText ? { ...result, text: result.text ?? captured.out } : result, wantsText);
      } catch (err) {
        outcome = errorOutcome(err);
      }
      if (options.log) process.stderr.write(`${c.req.method} ${new URL(c.req.url).pathname} → ${outcome.status} (${Date.now() - started}ms)\n`);
      return response(outcome);
    }));
  }

  app.notFound((c) => response(errorOutcome(new CliError(404, `No operation for ${c.req.method} ${new URL(c.req.url).pathname}`, `GET /openapi.json lists them`))));
  app.onError((err) => response(errorOutcome(err)));
  return app;
}

/**
 * Serves a CLI over REST: its spec (a `<binary>.openapi.json` file, or the document) and its handlers — the very
 * ones `runProcess` takes. Returns where it listens and how to stop it.
 */
export async function serve(spec: string | URL | CliSpec, handlers: Handlers, options: ServeOptions = {}): Promise<RunningServer> {
  const doc = typeof spec === 'string' || spec instanceof URL ? loadSpec(spec) : spec;
  const app = createApp(doc, handlers, options);
  const port = options.port ?? 8787;
  const host = options.host ?? '127.0.0.1';
  const server = listen({ fetch: app.fetch, port, hostname: host });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  return {
    url: `http://${host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host}:${actualPort}`,
    port: actualPort,
    app,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}
