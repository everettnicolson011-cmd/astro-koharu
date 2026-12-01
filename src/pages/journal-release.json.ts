import { getCollection } from 'astro:content';
import type { APIRoute } from 'astro';
import { uuid } from '../features/journal/server/data.js';

export const GET: APIRoute = async () => {
  const articles = await getCollection('blog', ({ id, data }) => id.startsWith('journal/') && !data.draft);
  const posts = articles
    .map(({ id }) => id.slice('journal/'.length))
    .filter((id) => uuid.test(id))
    .sort();
  return Response.json({ commit: process.env.CF_PAGES_COMMIT_SHA ?? null, posts });
};
