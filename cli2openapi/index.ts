/**
 * cli2openapi: serve a CLI's OpenAPI document as REST, with the same handlers as its command-line runner, the pure
 * OpenAPI document at `/openapi.json` and Swagger UI at `/docs`.
 */
export { createApp, serve, type RunningServer, type ServeOptions } from './server.ts';
export { pureSpec } from './pure.ts';
export { pathArgs, queryFlags, readBody } from './request.ts';
export { errorOutcome, resultOutcome, type HttpOutcome } from './response.ts';
export { docsHtml, swaggerAsset, swaggerAssetsDir } from './docs.ts';
