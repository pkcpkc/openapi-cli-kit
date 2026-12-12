import { CliError } from '../src/runner/errors.ts';
import type { HandlerResult } from '../src/runner/run.ts';
import { responseFor, type CliSpec, type Command } from '../src/runner/spec.ts';

/**
 * A handler's outcome as an HTTP response: the status the handler returned, its body as JSON (the CLI's `--json` form;
 * `result.text` when the client asked for `text/plain`). A `CliError` is the same `{error, status, hint?, …}` body the
 * CLI prints with `--json`, on its matching HTTP status — exit codes play no part here.
 */

export interface HttpOutcome {
  status: number;
  contentType: string;
  body: string;
}

const json = (o: Omit<HttpOutcome, 'contentType' | 'body'> & { body: unknown }): HttpOutcome => ({ ...o, contentType: 'application/json', body: JSON.stringify(o.body) });

/** A thrown value as the CLI's failure: a `CliError` (also one from another copy of the kit, which `instanceof` misses), anything else a 500. */
function failureOf(err: unknown): { status: number; message: string; hint?: string; detail?: Record<string, unknown> } {
  if (err instanceof CliError) return err;
  if (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string' && typeof (err as { status?: unknown }).status === 'number') {
    return err as { status: number; message: string; hint?: string; detail?: Record<string, unknown> };
  }
  return new CliError(500, err instanceof Error ? err.message : String(err));
}

/** A failure as the CLI's `--json` error body: `{error, status, hint?, …detail}`. Anything unexpected is a 500. */
export function errorOutcome(err: unknown): HttpOutcome {
  const failure = failureOf(err);
  return json({ status: failure.status, body: { error: failure.message, status: failure.status, ...(failure.hint ? { hint: failure.hint } : {}), ...(failure.detail ?? {}) } });
}

/** The result of an operation: `asText` serves its plain-text form (`text/plain`) when the client asked for it. */
export function resultOutcome(spec: CliSpec, command: Command, result: HandlerResult, asText = false): HttpOutcome {
  const status = result.status ?? 200;
  const response = responseFor(spec, command.op, status);
  const mediaTypes = Object.keys(response?.content ?? {});
  if (asText && result.text !== undefined) return { status, contentType: 'text/plain; charset=utf-8', body: result.text };
  const mediaType = mediaTypes.find((m) => m.includes('json')) ?? mediaTypes[0] ?? 'application/json';
  if (!mediaType.includes('json') && typeof result.body === 'string') return { status, contentType: mediaType, body: result.body };
  return json({ status, body: result.body });
}
