import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSpec, type CliDef } from '../src/dsl.ts';
import { loadSpec } from '../src/runner/spec.ts';
import type { Handlers } from '../src/runner/run.ts';
import { CliError } from '../src/runner/errors.ts';
import { createApp, serve, type RunningServer } from '../src/serve/index.ts';
import { pureSpec } from '../src/serve/pure.ts';

/** A small CLI: reads, writes with a body, one path parameter, a required flag, an enum and an array. */
const def: CliDef = {
  binary: 'demo-cli',
  version: '1.0.0',
  summary: 'A demo CLI served as REST.',
  description: 'Tests the HTTP runner: paths, query flags, bodies and error shapes.',
  examples: ['demo-cli list --json'],
  schemas: {},
  ops: [
    {
      id: 'list',
      cmd: 'list',
      method: 'get',
      summary: 'Everything',
      result: { description: 'The items', schema: { type: 'object', properties: { name: { type: 'string' } } }, list: true },
    },
    {
      id: 'get',
      cmd: 'get',
      method: 'get',
      summary: 'One item by name',
      args: [{ name: 'name', description: 'The item' }],
      flags: [{ name: '--verbose', short: '-v', description: 'More detail', schema: { type: 'boolean', default: false } }],
      result: { description: 'The item' },
    },
    {
      id: 'create',
      cmd: 'create',
      method: 'post',
      summary: 'Add an item from the body',
      body: { mediaType: 'application/json', description: 'The item', required: true },
      flags: [{ name: '--mode', description: 'How', schema: { enum: ['fast', 'slow'], default: 'fast' } }, { name: '--tag', description: 'Repeated', schema: { type: 'array', items: { type: 'string' } } }],
      result: { description: 'What was created' },
    },
    {
      id: 'needs',
      cmd: 'needs',
      method: 'get',
      summary: 'A command with a required flag',
      flags: [{ name: '--reason', description: 'Why', required: true }],
      result: { description: 'Done' },
    },
  ],
};

const spec = buildSpec(def);

const handlers: Handlers = {
  list: async () => ({ body: [{ name: 'a' }, { name: 'b' }], text: 'a\nb\n' }),
  get: async ({ args, flags }) => {
    if (args.name === 'gone') throw new CliError(404, `No item ${args.name}`, 'list shows them');
    return { body: { name: args.name, verbose: flags.verbose }, text: `${args.name}\n` };
  },
  create: async ({ body, flags }) => ({ body: { ...(body as object), mode: flags.mode, tags: flags.tag ?? [] } }),
  needs: async () => ({ body: { done: true } }),
};

describe('pureSpec', () => {
  it('strips every x-cli key and keeps the rest', () => {
    const pure = pureSpec(spec) as Record<string, unknown>;
    expect(pure['x-cli']).toBeUndefined();
    const raw = JSON.stringify(pure);
    expect(raw).not.toContain('x-cli');
    expect((pure.paths as object)).toBeTruthy();
    expect(((pure.components as { schemas: Record<string, unknown> }).schemas).Error).toBeTruthy();
    // the original is untouched
    expect(spec['x-cli'].binary).toBe('demo-cli');
    expect(JSON.stringify(spec)).toContain('x-cli-exit-code');
  });

  it('keeps the kit\'s own document valid OpenAPI after stripping', () => {
    const ocli = loadSpec(new URL('../specs/ocli.openapi.json', import.meta.url));
    const pure = pureSpec(ocli);
    expect(pure.openapi).toBe('3.1.0');
    expect(Object.keys(pure.paths).length).toBeGreaterThan(0);
    const cliKeys = (node: unknown): boolean => {
      if (Array.isArray(node)) return node.some(cliKeys);
      if (node && typeof node === 'object') {
        return Object.entries(node).some(([key, value]) => key.startsWith('x-cli') || cliKeys(value));
      }
      return false;
    };
    expect(cliKeys(pure)).toBe(false);
  });
});

describe('createApp', () => {
  const app = createApp(spec, handlers);
  const get = (path: string, init?: RequestInit) => app.request(path, init);

  it('serves health and both documents', async () => {
    expect(await (await get('/health')).json()).toMatchObject({ ok: true, title: 'demo-cli' });
    const pure = await (await get('/openapi.json')).json();
    expect(pure['x-cli']).toBeUndefined();
    const cli = await (await get('/openapi.cli.json')).json();
    expect(cli['x-cli'].binary).toBe('demo-cli');
  });

  it('serves Swagger UI at /docs', async () => {
    const res = await get('/docs');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('SwaggerUIBundle');
    expect(html).toContain('/openapi.json');
  });

  it('routes a GET command and applies flag defaults', async () => {
    const res = await get('/list?json=true');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ name: 'a' }, { name: 'b' }]);
  });

  it('passes path parameters and boolean query flags', async () => {
    const res = await get('/get/panel?verbose');
    expect(await res.json()).toEqual({ name: 'panel', verbose: true });
  });

  it('maps a CliError to its status and the JSON error shape', async () => {
    const res = await get('/get/gone');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'No item gone', status: 404, hint: 'list shows them' });
  });

  it('rejects unknown query parameters as usage errors', async () => {
    const res = await get('/get/x?nope=1');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('Unknown query parameter "nope"');
  });

  it('coerces query values and collects repeated array flags', async () => {
    const res = await get('/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'new' }),
    });
    expect(await res.json()).toMatchObject({ name: 'new', mode: 'fast', tags: [] });

    const flagged = await get('/create?mode=slow&tag=a&tag=b', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"name":"tagged"}',
    });
    expect(await flagged.json()).toMatchObject({ mode: 'slow', tags: ['a', 'b'] });

    const bad = await get('/create?mode=sideways', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toContain('must be one of');
  });

  it('requires a body when the operation declares one', async () => {
    const res = await get('/create', { method: 'POST' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('request body');
  });

  it('requires declared flags', async () => {
    const res = await get('/needs');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('--reason is required');
  });

  it('answers unknown paths with the CLI error shape', async () => {
    const res = await get('/nothing/here');
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: 'No operation for GET /nothing/here', status: 404 });
  });

  it('maps a failure from another copy of the kit by its own status', async () => {
    const app = createApp(spec, { list: async () => { throw Object.assign(new Error('elsewhere'), { status: 409, hint: 'wait' }); } });
    const res = await app.request('/list');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'elsewhere', status: 409, hint: 'wait' });
  });

  it('serves the plain-text form when asked', async () => {
    const res = await get('/list', { headers: { accept: 'text/plain' } });
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(await res.text()).toBe('a\nb\n');
  });
});

describe('serve', () => {
  let server: RunningServer;
  beforeAll(async () => {
    server = await serve(spec, handlers, { port: 0 });
  });
  afterAll(async () => {
    await server.close();
  });

  it('listens and answers over real HTTP', async () => {
    expect(server.port).toBeGreaterThan(0);
    const res = await fetch(`${server.url}/get/panel`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: 'panel', verbose: false });
  });

  it('guards command routes with a token when asked', async () => {
    const guarded = await serve(spec, handlers, { port: 0, token: 'sekrit' });
    try {
      const open = await fetch(`${guarded.url}/list`);
      expect(open.status).toBe(401);
      const withToken = await fetch(`${guarded.url}/list`, { headers: { authorization: 'Bearer sekrit' } });
      expect(withToken.status).toBe(200);
    } finally {
      await guarded.close();
    }
  });

  it('hides the CLI document when pureOnly', async () => {
    const pure = await serve(spec, handlers, { port: 0, pureOnly: true });
    try {
      expect((await fetch(`${pure.url}/openapi.cli.json`)).status).toBe(404);
      expect((await fetch(`${pure.url}/openapi.json`)).status).toBe(200);
    } finally {
      await pure.close();
    }
  });
});
