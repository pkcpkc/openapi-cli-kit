import { describe, expect, it } from 'vitest';
import { buildSpec } from '../../src/dsl.ts';
import { LIBRARY } from '../../src/library.ts';
import { toolCli } from '../../src/tool/spec.ts';
import { commands } from '../../src/runner/spec.ts';
import { createApp } from '../index.ts';

/**
 * Every command of every CLI in the kit must have a route: with no handlers wired, each one answers 500 “No handler”
 * (routing matched) — never the 404 of an unrouted path. This doubles as a conformance check of the documents.
 */

const defs = [toolCli, ...LIBRARY.map((item) => item.def)];

for (const def of defs) {
  const spec = buildSpec(def);
  describe(`${def.binary} routes`, () => {
    const app = createApp(spec, {});
    for (const command of commands(spec)) {
      it(`${command.method.toUpperCase()} ${command.path} (${command.op.operationId})`, async () => {
        const path = command.path.replace(/\{[^}]+\}/g, 'test');
        const res = await app.request(path, { method: command.method.toUpperCase() });
        const body = (await res.json()) as { error?: string };
        expect(body.error ?? '').not.toMatch(/^No operation for/);
      });
    }
  });
}
