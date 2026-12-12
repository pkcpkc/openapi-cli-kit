import { CliError } from '../src/runner/errors.ts';
import { coerce, finalizeFlags, usageLine } from '../src/runner/argv.ts';
import type { Command, Parameter } from '../src/runner/spec.ts';

/**
 * An HTTP request as the runner's `HandlerInput` arguments: path parameters become the positional args, query-string
 * parameters the flags (by name without their dashes — `?size=512x512` is `--size 512x512`). Coercion, defaults, required
 * checks and error messages are the CLI's own (`src/runner/argv.ts`), so both runners reject the same input the same way.
 */

const flagKey = (p: Parameter) => p.name.replace(/^-+/, '');

/** The path parameters as the command's positional arguments, in `x-cli-position` order. */
export function pathArgs(command: Command, params: Record<string, string | undefined>, cwd: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const p of command.positionals) {
    const raw = params[p.name];
    if (raw === undefined) throw new CliError(400, `Missing <${p.name}> (${usageLine(command)})`);
    args[p.name] = coerce(p, raw, cwd);
  }
  return args;
}

/** The query parameters as the command's flags: repeated keys fill array flags, a bare key (`?force`) is `true`, the last value of a repeated single flag wins (as on argv). Unknown names are usage errors. */
export function queryFlags(command: Command, search: URLSearchParams, cwd: string): Record<string, unknown> {
  const byKey = new Map(command.flags.map((f) => [flagKey(f), f]));
  const known = command.flags.map((f) => f.name).join(', ');
  const raw = new Map<string, string[]>();
  for (const [key, value] of search.entries()) {
    const name = key.replace(/^-+/, '');
    if (!byKey.has(name)) throw new CliError(400, `Unknown query parameter "${key}" for "${command.words.join(' ')}"${known ? ` (its flags are ${known})` : ''}`);
    raw.set(name, [...(raw.get(name) ?? []), value]);
  }
  const flags: Record<string, unknown> = {};
  for (const [name, values] of raw) {
    const param = byKey.get(name)!;
    const last = values[values.length - 1];
    if (param.schema.type === 'array') flags[name] = values.map((v) => coerce(param, v, cwd));
    else if (param.schema.type === 'boolean') flags[name] = last === '' ? true : coerce(param, last, cwd);
    else flags[name] = coerce(param, last, cwd);
  }
  finalizeFlags(command, flags);
  return flags;
}

/** A request body's text up to `maxBytes`; more is a usage error (400 — the spec declares no 413). */
export async function readBody(req: Request, maxBytes: number): Promise<string> {
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new CliError(400, `The request body is larger than ${maxBytes} bytes`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}
