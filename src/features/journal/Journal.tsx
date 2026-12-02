import ThemeToggle from '@components/theme/ThemeToggle';
import { type ChangeEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { EditorColophonGroup } from '../editor/colophon';
import EditorIcon from '../editor/components/EditorIcon';
import { createEditorSource } from '../editor/document';
import Editor, { type JournalPatch } from '../editor/Editor';
import { prepareJournalImage } from './image';
import { JournalConfirmation, JournalList, type JournalOperation, type JournalSummary, when } from './JournalPanels';
import { createEntry, type Entry, entryPath, imagePath, type Mode, request } from './journal-client';

interface Editing {
  row: Entry;
  source: string;
  mode: Mode;
  pending?: Promise<void>;
}
type Version = Pick<Entry, 'revision' | 'updated'>;

export default function Journal({ colophon }: { colophon: EditorColophonGroup[] }) {
  const [active, setActive] = useState<Entry | null>(null);
  const [mode, setMode] = useState<Mode>('draft');
  const [patch, setPatch] = useState<JournalPatch>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [entries, setEntries] = useState<JournalSummary[]>([]);
  const [query, setQuery] = useState('');
  const [trash, setTrash] = useState(false);
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const [listVersion, setListVersion] = useState(0);
  const [versions, setVersions] = useState<Version[]>([]);
  const [confirmation, setConfirmation] = useState<JournalOperation>();
  const state = useRef<Editing | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const working = useRef(false);
  const upload = useRef<HTMLInputElement>(null);
  const restore = useRef<HTMLInputElement>(null);
  const doc = useRef<HTMLInputElement>(null);
  const report = useCallback((failure: unknown) => {
    setError(failure instanceof Error ? failure.message : '操作暂时无法完成');
  }, []);
  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const item = state.current;
    if (!item || item.pending) return item?.pending;
    if (item.source === item.row.source && item.mode === item.row.mode) return;

    setStatus('正在保存…');
    const persist = async () => {
      while (item.source !== item.row.source || item.mode !== item.row.mode) {
        const { source, mode } = item;
        const { revision } = await request<{ revision: number }>(entryPath(item.row.id), 'PUT', {
          source,
          mode,
          revision: item.row.revision,
        });
        item.row = { ...item.row, source, mode, revision };
      }
      if (state.current === item) {
        setStatus('已同步');
        setError('');
      }
    };
    item.pending = persist()
      .catch((failure) => {
        setStatus('未同步');
        throw failure;
      })
      .finally(() => {
        item.pending = undefined;
      });
    await item.pending;
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      const item = state.current;
      if (item && (item.source !== item.row.source || item.mode !== item.row.mode || item.pending)) event.preventDefault();
    };
    const hidden = () => {
      if (document.hidden) void flush().catch(report);
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [flush, report]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Restore and recovery invalidate the current list without changing its filters.
  useEffect(() => {
    if (active) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        const params = new URLSearchParams({
          view: 'frontmatter',
          q: query,
          trash: trash ? '1' : '0',
          offset: String(page * 50),
        });
        void request<{ entries: JournalSummary[]; more: boolean }>('entries?' + params, 'GET', undefined, controller.signal)
          .then((result) => {
            if (!controller.signal.aborted) {
              setEntries(result.entries);
              setMore(result.more);
              setReady(true);
              setError('');
            }
          })
          .catch((failure) => {
            if (!controller.signal.aborted) report(failure);
          });
      },
      query ? 180 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [active, query, page, trash, listVersion, report]);
  const run = async (action: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      report(failure);
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const open = (row: Entry) => {
    state.current = { row, source: row.source, mode: row.mode };
    setActive(row);
    setPatch(undefined);
    setMode(row.mode);
    setStatus('已同步');
    setVersions([]);
  };
  const edit = useCallback(
    (source: string) => {
      if (!state.current || state.current.source === source) return;
      state.current.source = source;
      setStatus('等待同步');
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void flush().catch(report);
      }, 650);
    },
    [flush, report],
  );
  const create = async (source: string, mode: Mode = 'draft', copyFrom?: string) =>
    open(await createEntry(source, mode, copyFrom));
  const back = async () => {
    await flush();
    state.current = null;
    setActive(null);
  };
  const changeMode = (next: Mode) => {
    if (!state.current) return;
    state.current.mode = next;
    setMode(next);
    void flush().catch(report);
  };
  const applyOperation = (action: JournalOperation) =>
    void run(async () => {
      await flush();
      const item = state.current;
      if (!item) return;
      const path = entryPath(item.row.id);
      if (action === 'trash') {
        await request(path + '/trash', 'POST', { revision: item.row.revision });
        state.current = null;
        setActive(null);
        return;
      }
      try {
        const result = await request<Pick<Entry, 'publication' | 'operation' | 'operation_phase' | 'revision'>>(
          path + '/' + action,
          'POST',
          { revision: item.row.revision },
        );
        item.row = { ...item.row, ...result };
        setActive(item.row);
        setStatus(result.operation ? '' : action === 'publish' ? '已确认上线' : '已确认撤回');
      } catch (failure) {
        // Git may have accepted a request whose response was lost. Show its durable state.
        const latest = await request<Entry>(path).catch(() => null);
        if (latest?.source === item.row.source && latest?.mode === item.row.mode) {
          item.row = latest;
          setActive(latest);
        }
        throw failure;
      }
    });
  const uploadFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    const item = state.current;
    if (!file || !item) return;
    void run(async () => {
      const resized = await prepareJournalImage(file);
      const result = await request<{ id: string; url: string }>(entryPath(item.row.id) + '/media', 'POST', resized);
      item.row.media = [...item.row.media, { id: result.id, format: resized.type.split('/')[1] }];
      setActive({ ...item.row });
      setPatch({ kind: 'append', value: `![图片](${result.url})` });
    });
  };
  const importFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void run(async () => {
      await flush();
      const { importDocument } = await import('./import-document');
      await create(await importDocument(file));
    });
  };
  const restoreFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void run(async () => {
      if (file.size > 16 * 1024 * 1024) throw new Error('备份文件过大');
      await request('backup', 'POST', JSON.parse(await file.text()));
      setListVersion((value) => value + 1);
      setStatus('备份已恢复');
    });
  };
  const button = 'editor-button';
  const pending = active?.operation;
  const waiting = active?.operation_phase === 'deploy';
  return (
    <div className={active ? 'journal-layout journal-writing' : 'journal-layout'}>
      <header className="journal-bar">
        {active ? (
          <button type="button" className={button} disabled={busy} onClick={() => void run(back)}>
            <EditorIcon name="back" />
            全部文章
          </button>
        ) : (
          <a href="/" className="editor-brand">
            <span>lhrita</span>
            <small>日记</small>
          </a>
        )}
        <div className="journal-commands">
          <ThemeToggle locale="zh" />
          {active ? (
            <>
              <label className="journal-mode">
                可见性{' '}
                <select value={mode} disabled={busy || !!pending} onChange={(event) => changeMode(event.target.value as Mode)}>
                  <option value="draft">草稿</option>
                  <option value="private" disabled={!!active.publication}>
                    私密
                  </option>
                </select>
              </label>
              <button type="button" className={button} onClick={() => void run(flush)} disabled={busy || !!pending}>
                保存
              </button>
              <button
                type="button"
                className={button + 'editor-primary'}
                disabled={busy || mode === 'private'}
                onClick={() => (pending ? applyOperation(pending) : setConfirmation('publish'))}
              >
                {pending ? (waiting ? '检查部署' : '重试发布操作') : '发布'}
              </button>
              {((active.publication && !pending) || (pending === 'publish' && waiting)) && (
                <button type="button" className={button} disabled={busy} onClick={() => setConfirmation('withdraw')}>
                  撤回
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                className={button + 'editor-primary'}
                disabled={busy || !ready}
                onClick={() => void run(() => create(createEditorSource()))}
              >
                新建
              </button>
              <button type="button" className={button} disabled={busy || !ready} onClick={() => doc.current?.click()}>
                导入
              </button>
              <a className={button} href="/admin/api/backup">
                下载备份
              </a>
              <button type="button" className={button} disabled={busy || !ready} onClick={() => restore.current?.click()}>
                恢复备份
              </button>
            </>
          )}
          <button
            className={button}
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await flush();
                const { next } = await request<{ next: string }>('logout', 'POST', {});
                location.assign(next);
              })
            }
          >
            退出
          </button>
        </div>
      </header>

      <input ref={doc} hidden type="file" accept=".md,.markdown,.txt,.docx" onChange={importFile} />
      <input ref={restore} hidden type="file" accept=".json" onChange={restoreFile} />
      <input ref={upload} hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={uploadFile} />
      {error && (
        <div role="alert" className="journal-error">
          {error}
          {active && (
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => {
                if (state.current) {
                  const draft = state.current;
                  void run(() => create(draft.source, draft.mode, draft.row.id));
                }
              }}
            >
              另存草稿
            </button>
          )}
        </div>
      )}
      {active ? (
        <>
          <div className="journal-strip">
            <button type="button" className={button} disabled={busy || !!pending} onClick={() => upload.current?.click()}>
              加图片
            </button>
            {!!active.media.length && !pending && (
              <details>
                <summary>图片</summary>
                <div className="journal-menu">
                  {active.media.map((image) => (
                    <div className="journal-media" key={image.id}>
                      <img src={imagePath(image.id)} alt="" width="36" height="36" loading="lazy" />
                      <button
                        className={button}
                        type="button"
                        onClick={() => setPatch({ kind: 'append', value: `![图片](${imagePath(image.id)})` })}
                      >
                        插入
                      </button>
                      <button
                        className={button}
                        type="button"
                        onClick={() => setPatch({ kind: 'cover', value: imagePath(image.id) })}
                      >
                        设为封面
                      </button>
                      <button
                        className={button}
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await flush();
                            const item = state.current;
                            if (!item) return;
                            await request('media/' + image.id, 'DELETE', {});
                            item.row.media = item.row.media.filter(({ id }) => id !== image.id);
                            setActive({ ...item.row });
                          })
                        }
                      >
                        移除
                      </button>
                    </div>
                  ))}
                </div>
              </details>
            )}
            <details
              inert={!!pending}
              onToggle={(event) => {
                if (event.currentTarget.open)
                  void run(async () => {
                    await flush();
                    const result = await request<{ history: Version[] }>(entryPath(active.id) + '/history');
                    setVersions(result.history);
                  });
              }}
            >
              <summary>历史版本</summary>
              <div className="journal-menu">
                {!versions.length && <span>暂无旧版本</span>}
                {versions.map((version) => (
                  <button
                    key={version.revision}
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await flush();
                        const record = await request<Pick<Entry, 'source' | 'mode'>>(
                          entryPath(active.id) + '/history?revision=' + version.revision,
                        );
                        if (record.mode === 'private' && active.publication) throw new Error('请先撤回公开版本再恢复私密历史');
                        if (state.current) state.current.mode = record.mode;
                        setMode(record.mode);
                        edit(record.source);
                        setPatch({ kind: 'source', value: record.source });
                        await flush();
                      })
                    }
                  >
                    恢复 {when(version.updated)}
                  </button>
                ))}
              </div>
            </details>
            {!active.publication && !pending && (
              <button type="button" className={button} disabled={busy} onClick={() => setConfirmation('trash')}>
                移到回收站
              </button>
            )}
            {(pending || active.publication) && (
              <span className="text-muted-foreground text-sm">
                {pending
                  ? waiting
                    ? pending === 'publish'
                      ? '等待 Pages 上线'
                      : '等待 Pages 撤回'
                    : '发布结果待确认'
                  : '已有公开版本'}
              </span>
            )}
          </div>
          <div className="contents" inert={busy || !!pending}>
            <Editor
              key={active.id}
              colophon={colophon}
              journal={{ initialSource: active.source, status, onEdit: edit, patch }}
            />
          </div>
        </>
      ) : (
        <JournalList
          entries={entries}
          status={status}
          busy={busy}
          query={query}
          trash={trash}
          page={page}
          more={more}
          ready={ready}
          setQuery={(value) => {
            setPage(0);
            setQuery(value);
          }}
          setTrash={(value) => {
            setPage(0);
            setTrash(value);
          }}
          setPage={setPage}
          onOpen={(id) => void run(async () => open(await request<Entry>(entryPath(id))))}
          onRecover={(id, revision) =>
            void run(async () => {
              await request(`${entryPath(id)}/recover`, 'POST', { revision });
              setListVersion((value) => value + 1);
            })
          }
        />
      )}
      <JournalConfirmation confirmation={confirmation} onClose={() => setConfirmation(undefined)} onConfirm={applyOperation} />
    </div>
  );
}
