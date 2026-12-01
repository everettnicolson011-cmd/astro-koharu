import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { journalAssetRoot } from './server/asset-path.js';

const generatedModule = new URL('../../../.astro/journal-asset-prefix.mjs', import.meta.url);
const cloudflareFiles = new Set(['_headers', '_redirects', '_routes.json', '_worker.js']);

export default function journalPagesBuild() {
  return {
    name: 'lhrita-journal-pages',
    hooks: {
      async 'astro:build:done'({ dir }) {
        let prefix = '';
        if (process.env.CF_PAGES || process.env.CF_PAGES_COMMIT_SHA) {
          if (!/^[a-f0-9]{40}$/.test(process.env.CF_PAGES_COMMIT_SHA ?? '')) {
            throw new Error('Cloudflare Pages build is missing its commit SHA');
          }
          const output = fileURLToPath(dir);
          const entries = await readdir(output);
          if (entries.includes(journalAssetRoot.slice(1))) throw new Error('Reserved journal asset directory already exists');
          prefix = `${journalAssetRoot}/${randomUUID()}`;
          const target = join(output, prefix.slice(1));
          await mkdir(target, { recursive: true });
          await Promise.all(
            entries.filter((name) => !cloudflareFiles.has(name)).map((name) => rename(join(output, name), join(target, name))),
          );
        }
        await mkdir(new URL('./', generatedModule), { recursive: true });
        await writeFile(generatedModule, `export const journalAssetPrefix = ${JSON.stringify(prefix)};\n`);
      },
    },
  };
}
