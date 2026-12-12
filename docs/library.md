# Library & ocli

`ocli` manages ready-made CLIs. It is itself a CLI of this kind: [specs/ocli.openapi.json](../specs/ocli.openapi.json),
skill in [skills/ocli/](../skills/ocli/).

| Command | What |
| --- | --- |
| `ocli list` | The library's CLIs |
| `ocli add <item> [--as name] [--dir cli] [--skills-dir .agents/skills] [--force] [--no-package]` | Copies one into your project |
| `ocli lint <spec>` | Checks a `<binary>.openapi.json` against [SPEC.md](../SPEC.md) |
| `ocli reference <spec>` | Prints a document's commands as markdown |

## Add one

```bash
npx ocli add imagemagick           # or: --as img --dir tools --skills-dir .claude/skills
npm link                           # puts magick-cli on the PATH
magick-cli trim scan.png --fuzz 5 -o tight.png --json
```

`add` writes — the code is yours, change it freely:

```
cli/magick-cli/
  spec.ts                    the definition (the DSL)
  handlers.ts                the commands' code
  magick-cli.openapi.json    the contract
  bin.mjs                    the launcher (TypeScript through tsx)
.agents/skills/magick-cli/
  SKILL.md                   what it is for, recipes
  references/commands.md     every command, generated from the contract
```

## The items

| Item | Binary | What | Needs |
| --- | --- | --- | --- |
| `imagemagick` | `magick-cli` | `info`, `resize`, `crop`, `trim`, `pad`, `convert`, `overlay`, `grid`, `adjust`, `effect`, `transparent`, `compare` | ImageMagick 7 (`magick`, or `MAGICK_BINARY`) |
| `gimp` | `gimp-cli` | Import/export, image and layer edits, nested groups, masks, renders, batches, bundles, scripts, PDB; focused profiles | GIMP 3 (`gimp`, macOS GIMP.app, or `GIMP_BINARY`) |

## MCP servers as CLIs

Any MCP server becomes a library item: one command per tool, a typed flag per argument, secrets as `${env:NAME}`.

```bash
npm run new-item -- mytool --mcp-command "npx -y some-server"
npm run new-item -- mytool --mcp-url https://…
```

Or in code: `McpClient` (stdio and Streamable HTTP, no dependencies), `mcpCommands(tools)`, `mcpHandlers(server)`.
