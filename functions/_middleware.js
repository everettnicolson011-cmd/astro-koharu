import { journalAssetPrefix } from '../.astro/journal-asset-prefix.mjs';
import { onRequest as handleRequest } from '../src/features/journal/server/middleware.js';

export function onRequest(context) {
  return handleRequest(context, journalAssetPrefix);
}
