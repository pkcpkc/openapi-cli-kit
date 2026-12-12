# Write a CLI

Five files: the definition, the handlers, a build script, a launcher, a test.

```
cli/tool/
  spec.ts       the commands (the DSL) — the contract starts here
  handlers.ts   the commands' code — the only logic you write
  build.ts      writes tool.openapi.json + the skill's references/commands.md
  bin.mjs       the launcher (TypeScript through tsx)
```

## 1. The definition

```ts
// cli/tool/spec.ts
import type { CliDef } from 'openapi-cli-kit';

export const cli: CliDef = {
  binary: 'tool',
  version: '1.0.0',
  summary: 'Items, read and run.',
  description: 'Gets items and runs them.',
  examples: ['tool item get a1 --json | jq .name'],
  schemas: {},
  ops: [
    { id: 'get', cmd: 'item get', method: 'get', summary: 'One item', args: [{ name: 'id', description: 'Its id' }], result: { description: 'The item' } },
    { id: 'run', cmd: 'item run', method: 'post', summary: 'Run an item', args: [{ name: 'id', description: 'Its id' }], job: { timeout: '10m' }, result: { description: 'Its result' } },
  ],
};
```

The DSL fills in [SPEC.md](../SPEC.md)'s conventions: paths from the words and arguments, `--json` on every command,
the standard outcomes and exit codes, `--no-wait`/`--timeout` for commands that queue work (`job`) or wait long
(`slow`). Word the standard outcomes your own way (`responses`), or replace the shared `Task`/`Error` schema
(`schemas`).

## 2. The handlers

```ts
// cli/tool/handlers.ts
import { CliError, type Handlers } from 'openapi-cli-kit';

export const handlers = (): Handlers => ({
  get: async ({ args }) => {
    const item = await findItem(args.id);
    if (!item) throw new CliError(404, `No item ${args.id}`, 'tool item ls lists them');
    return { body: item, text: `${item.name}\n` };
  },
  run: async ({ args, flags }) => ({ body: await runItem(args.id, flags.timeout) }),
});
```

`body` is the `--json` output; `text` is what people read. A `CliError` is the failure: status, message, hint.

## 3. Build, launch, test

```ts
// cli/build.ts — writes the document and the skill's references/commands.md
import { writeCli, type CliEntry } from 'openapi-cli-kit';
writeCli({ def: cli, handlers, specFile: 'cli/tool/tool.openapi.json', skillDir: '.agents/skills/tool' });
```

```js
#!/usr/bin/env node
// cli/tool/bin.mjs
import { register } from 'tsx/esm/api';
register();
const { runProcess } = await import('openapi-cli-kit');
const { handlers } = await import('./handlers.ts');
await runProcess(new URL('./tool.openapi.json', import.meta.url), handlers());
```

```ts
// tests/tool.test.ts — the spec is current, lints clean, every command has a handler
import { cliProblems } from 'openapi-cli-kit';
it('is in step', () => expect(cliProblems(tool)).toEqual([]));
```

```bash
node cli/tool/bin.mjs item get a1 --json
```

## Focused profiles

A profile is a smaller OpenAPI view of the same CLI (operation IDs selected from one definition) — less schema for an
agent to load. Not a permission boundary; the launcher always uses the full spec.

```mermaid
flowchart LR
  D["definition<br/>ops + profiles"] --> G["build / ocli add"]
  G --> F["full OpenAPI"] --> L["launcher<br/>(all commands)"]
  G --> P["profile OpenAPI<br/>+ skill references"]
  A["agent"] -->|loads one profile| P
  A -->|runs| L
```

GIMP is the reference: `gimp-cli` has `image`, `layers`, `pdb` and `script` profiles. Add a profile only when the
task crosses categories.
