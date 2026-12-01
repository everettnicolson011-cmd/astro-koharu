import type { JournalSummary } from './JournalPanels';

export type Mode = 'draft' | 'private';
export interface Entry extends Omit<JournalSummary, 'summary'> {
  source: string;
  media: { id: string; format: string }[];
}

const apiPath = '/admin/api/';
export const imagePath = (id: string) => apiPath + 'media/' + id;
export const entryPath = (id: string) => 'entries/' + id;

export async function request<T = { ok: true }>(
  path: string,
  method = 'GET',
  value?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const raw = value instanceof File;
  const body = value === undefined ? undefined : raw ? value : JSON.stringify(value);
  const response = await fetch(apiPath + path, {
    method,
    cache: 'no-store',
    signal,
    ...(body === undefined
      ? {}
      : {
          body,
          headers: { 'Content-Type': raw ? value.type : 'application/json' },
          keepalive: typeof body === 'string' && new TextEncoder().encode(body).length <= 48000,
        }),
  });
  if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('登录已过期，请重新打开写作室');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? '操作失败');
  return result;
}

export async function createEntry(source: string, mode: Mode, copyFrom?: string): Promise<Entry> {
  const id = crypto.randomUUID();
  const result = await request<Pick<Entry, 'revision' | 'source' | 'media'>>('entries', 'POST', { id, source, mode, copyFrom });
  return {
    id,
    ...result,
    mode,
    updated: new Date().toISOString(),
    deleted: 0,
    publication: null,
    operation: null,
    operation_phase: null,
  };
}
