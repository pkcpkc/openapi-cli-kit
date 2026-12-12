# Changelog

All notable changes are listed here. The project follows [semantic versioning](https://semver.org).

## Unreleased

- **serve** (`src/serve`): an OpenAPI document served as REST (`openapi-cli-kit/serve`, and the `cli2openapi` launcher):
  one route per command with the CLI's own handlers, coercion and error shapes; the pure OpenAPI document (`x-cli-*`
  stripped) at `/openapi.json`, Swagger UI at `/docs`; `127.0.0.1` by default, optional bearer token, CORS and
  request log. Backed by Hono and swagger-ui-dist; the design is in [docs/serve-plan.md](docs/serve-plan.md).
- The runner exports `finalizeFlags` and `parseBody`, now shared by the CLI and HTTP runners.
- The README is an overview; the detail docs live in [docs/](docs/) (write-a-cli, library, serve, api).

## 0.3.0

- GIMP: `batch` runs several image and layer operations on one load and one save, each entry checked against its
  command's schema; a failure writes nothing and names the entry.
- GIMP: new layer commands `duplicate`, `replace`, `scale`, `crop`, `resize`, `mask-set`, `mask-remove`, `render`,
  `mask-render` and `copy`, `layers set --offset` and `--composite`, and `image canvas` (the canvas size without scaling).
- GIMP: `layers list` reports each item's `id` and `filters`, and the file's `modified` time.
- GIMP: commands that change a project may write it onto itself, through a temporary file.
- GIMP: the image and layer operations live in `python/helpers.py` (`OPERATIONS`); a single command is a batch of one.
- The profile index (`references/profiles.md`) drops a summary's closing punctuation before its `;`, so a summary
  ending in a period no longer reads `.;`.

## 0.2.0

- Add GIMP as a library CLI alongside ImageMagick, with image, layers, PDB and script profiles.
- Add profile-specific OpenAPI contracts and references; move image effects into the image profile.
- Improve library item scaffolding and prerequisite detection.
- Extract shared profile artifact generation and tighten package manifest typing.

## 0.1.0

- The specification (SPEC.md v0.1) and the `x-cli-*` extension schema.
- The runner: argument parsing, help, `--json`, exit codes.
- The DSL (`buildSpec`), with standard outcomes and schemas that each CLI can override.
- The project helpers: `writeCli`, `cliProblems`, `runProcess`.
- The `ocli` command: `list`, `add`, `lint`, `reference`.
- The library's first item, `imagemagick`: ImageMagick 7 as twelve typed commands, with its agent skill.
- The `gimp` library item: common-format image import/export, editable nested layer groups, masks, layer bundles, text, filters and runtime PDB discovery, with its agent skill.
- Focused OpenAPI profiles generated from one CLI definition, with profile-specific references and GIMP Python script execution.
- GIMP handlers split by runtime and command domain, with shared Python helpers as a checked `.py` module.
- MCP servers as library items: `McpClient` (stdio, Streamable HTTP), `mcpCommands`, `mcpHandlers`.
- `npm run new-item` and the Claude Code slash commands `/new-item` and `/mcp-to-item`.
- The command is called `ocli`.
