import { useEffect, useRef } from 'react';
import { documentTitle } from '../editor/document';

export interface JournalSummary {
  id: string;
  revision: number;
  mode: 'draft' | 'private';
  updated: string;
  deleted: 0 | 1;
  publication: string | null;
  operation: Exclude<JournalOperation, 'trash'> | null;
  operation_phase: 'git' | 'deploy' | null;
  summary: string;
}

export type JournalOperation = 'publish' | 'withdraw' | 'trash';
export const when = (value: string) => new Date(value).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const button = 'editor-button';

interface ListProps {
  entries: JournalSummary[];
  status: string;
  busy: boolean;
  query: string;
  trash: boolean;
  page: number;
  more: boolean;
  ready: boolean;
  setQuery: (query: string) => void;
  setTrash: (trash: boolean) => void;
  setPage: (page: number) => void;
  onOpen: (id: string) => void;
  onRecover: (id: string, revision: number) => void;
}

export function JournalList({
  entries,
  status,
  busy,
  query,
  trash,
  page,
  more,
  ready,
  setQuery,
  setTrash,
  setPage,
  onOpen,
  onRecover,
}: ListProps) {
  return (
    <main className="journal-index">
      <h1>文章</h1>
      <div className="journal-list-tools">
        <label className="sr-only" htmlFor="journal-query">
          搜索文章
        </label>
        <input
          id="journal-query"
          type="search"
          placeholder="搜索标题或正文"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="button" className={button} aria-pressed={trash} onClick={() => setTrash(!trash)}>
          {trash ? '返回文章' : '回收站'}
        </button>
      </div>
      {status && <output className="text-muted-foreground">{status}</output>}
      <ul className="journal-list">
        {entries.map((entry) => (
          <li key={entry.id}>
            {entry.deleted ? (
              <>
                <span>{documentTitle(entry.summary)}</span>
                <button type="button" className={button} disabled={busy} onClick={() => onRecover(entry.id, entry.revision)}>
                  恢复
                </button>
              </>
            ) : (
              <button type="button" disabled={busy} onClick={() => onOpen(entry.id)}>
                <span>{documentTitle(entry.summary)}</span>
                <small>
                  {entry.operation
                    ? entry.operation === 'publish'
                      ? '发布中'
                      : '撤回中'
                    : entry.publication
                      ? '已发布'
                      : entry.mode === 'private'
                        ? '私密'
                        : '草稿'}{' '}
                  · {when(entry.updated)}
                </small>
              </button>
            )}
          </li>
        ))}
      </ul>
      {ready && entries.length === 0 && (
        <p className="text-muted-foreground">{query ? '未找到文章' : trash ? '回收站为空' : '还没有文章'}</p>
      )}
      {(page > 0 || more) && (
        <nav className="journal-commands" aria-label="分页">
          <button className={button} disabled={page === 0} type="button" onClick={() => setPage(page - 1)}>
            上一页
          </button>
          <button className={button} disabled={!more} type="button" onClick={() => setPage(page + 1)}>
            下一页
          </button>
        </nav>
      )}
    </main>
  );
}

interface ConfirmationProps {
  confirmation?: JournalOperation;
  onClose: () => void;
  onConfirm: (action: JournalOperation) => void;
}

export function JournalConfirmation({ confirmation, onClose, onConfirm }: ConfirmationProps) {
  const confirmationDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (confirmation && !confirmationDialog.current?.open) confirmationDialog.current?.showModal();
  }, [confirmation]);

  return (
    <dialog ref={confirmationDialog} className="journal-confirm" onClose={onClose}>
      {confirmation && (
        <>
          <h2>
            {confirmation === 'publish' ? '发布到公开网站？' : confirmation === 'withdraw' ? '撤回公开版本？' : '移到回收站？'}
          </h2>
          {confirmation !== 'trash' && (
            <p>
              {confirmation === 'publish' ? '正文和引用图片会写入公开仓库。' : '站点重建后移除公开页面。'} 已发布内容仍可能留在
              Git 历史或他人的副本中。
            </p>
          )}
          <div className="journal-commands">
            <button type="button" className={button} onClick={() => confirmationDialog.current?.close()}>
              取消
            </button>
            <button
              type="button"
              className={button + 'editor-primary'}
              onClick={() => {
                const action = confirmation;
                confirmationDialog.current?.close();
                onConfirm(action);
              }}
            >
              确认
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
