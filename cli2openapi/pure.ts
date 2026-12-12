import type { CliSpec } from '../src/runner/spec.ts';

/**
 * The spec as pure OpenAPI 3.1: every `x-cli-*` key removed (the root `x-cli` too — it names the binary, which is a CLI
 * concern). A deep copy; the original document is untouched. What remains — paths, parameters, request bodies, responses,
 * schemas — is the contract any OpenAPI tooling can read.
 */
export function pureSpec(spec: CliSpec): Omit<CliSpec, 'x-cli'> {
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    if (node && typeof node === 'object') {
      return Object.fromEntries(
        Object.entries(node as Record<string, unknown>)
          .filter(([key]) => !key.startsWith('x-cli'))
          .map(([key, value]) => [key, strip(value)])
      );
    }
    return node;
  };
  const { openapi, info, paths, components } = strip(spec) as { openapi: string; info: CliSpec['info']; paths: CliSpec['paths']; components?: CliSpec['components'] };
  return { openapi, info, paths, ...(components ? { components } : {}) };
}
