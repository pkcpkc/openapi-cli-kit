#!/usr/bin/env node
// cli2openapi: serve a CLI's OpenAPI document as REST.
//
// Usage: cli2openapi <entry> [--port 8787] [--host 127.0.0.1] [--cors] [--token TOKEN] [--log]
//
// The entry module (js, or ts through tsx) exports { spec, handlers }: the CLI's document (a CliSpec object or the
// path of its <binary>.openapi.json) and its handlers — the very ones runProcess takes. Example:
//
//   export const spec = new URL('./magick-cli.openapi.json', import.meta.url);
//   export const handlers = () => import('./handlers.ts').then((m) => m.handlers());
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) return true;
  args.splice(i, 2);
  return value;
};
const entry = args.find((a) => !a.startsWith('--'));
if (!entry) {
  console.error('usage: cli2openapi <entry.mjs|entry.ts> [--port 8787] [--host 127.0.0.1] [--cors] [--token TOKEN] [--log]\nThe entry module exports { spec, handlers }.');
  process.exit(1);
}
if (entry.endsWith('.ts')) {
  try {
    const { register } = await import('tsx/esm/api');
    register();
  } catch {
    console.error('hint: TypeScript entries need tsx — npm install tsx');
    process.exit(1);
  }
}
const { serve } = await import('../dist/cli2openapi/index.js');
const { pathToFileURL } = await import('node:url');
const { resolve } = await import('node:path');
const mod = await import(pathToFileURL(resolve(process.cwd(), entry)).href);
const spec = typeof mod.spec === 'string' ? pathToFileURL(resolve(process.cwd(), mod.spec)) : mod.spec;
const handlers = typeof mod.handlers === 'function' ? await mod.handlers() : mod.handlers;
const server = await serve(spec, handlers, {
  port: Number(flag('port', 8787)),
  host: String(flag('host', '127.0.0.1')),
  cors: Boolean(flag('cors', false)),
  token: flag('token') === true ? undefined : flag('token'),
  log: Boolean(flag('log', false)),
});
console.log(`${server.url} — docs at ${server.url}/docs, contract at ${server.url}/openapi.json`);
