import { decode, entryInput, fail, imageFormat, isoDate, maxBackup, maxImage, readJSON, uuid } from './data.js';

const backupCapacity =
  'SELECT EXISTS(SELECT 1 FROM journal_entries WHERE operation IS NOT NULL OR lease_until>?) AS pending, ' +
  'coalesce((SELECT sum(length(CAST(json_quote(source) AS BLOB))+256) FROM journal_entries),0) + ' +
  'coalesce((SELECT sum(length(CAST(json_quote(source) AS BLOB))+128) FROM journal_versions),0) + ' +
  'coalesce((SELECT sum(length(data)+128) FROM journal_media),0) AS bytes';

export async function exportJournal(db) {
  const limit = maxBackup - 1024;
  try {
    // The guard's CHECK(n = 0) rejects unsafe snapshots inside the same D1 transaction that reads them.
    const [, entries, history, media] = await db.batch([
      db
        .prepare(
          'INSERT INTO journal_restore_guard SELECT CASE WHEN pending OR bytes>? THEN 1 ELSE 0 END FROM (' +
            backupCapacity +
            ')',
        )
        .bind(limit, Date.now()),
      db.prepare('SELECT id, source, mode, revision, updated, deleted, publication FROM journal_entries ORDER BY id'),
      db.prepare('SELECT entry, revision, source, mode, updated FROM journal_versions ORDER BY entry, revision'),
      db.prepare('SELECT id, entry, format, data FROM journal_media ORDER BY id'),
      db.prepare('DELETE FROM journal_restore_guard'),
    ]);
    return { version: 1, entries: entries.results, history: history.results, media: media.results };
  } catch (error) {
    const capacity = await db.prepare(backupCapacity).bind(Date.now()).first();
    if (capacity.pending) fail(409, '请先确认待处理的发布操作，再导出备份');
    if (capacity.bytes > limit) fail(413, '备份超出在线容量，请从 D1 导出 SQL');
    throw error;
  }
}

export async function restoreJournal(db, request, getPublished) {
  const backup = await readJSON(request, maxBackup);
  if (!backup || backup.version !== 1 || !['entries', 'history', 'media'].every((key) => Array.isArray(backup[key]))) {
    fail(400, '备份格式无效');
  }
  const ids = new Map();
  const revision = (value) => Number.isSafeInteger(value) && value > 0;
  const isText = (item) => entryInput(item) && isoDate(item.updated) && revision(item.revision);
  for (const entry of backup.entries) {
    if (
      !isText(entry) ||
      !uuid.test(entry.id) ||
      ids.has(entry.id) ||
      ![0, 1].includes(entry.deleted) ||
      (entry.publication !== null && (entry.mode !== 'draft' || entry.deleted || !/^[0-9a-f]{40}$/.test(entry.publication)))
    ) {
      fail(400, '备份中的文章无效');
    }
    ids.set(entry.id, entry.revision);
  }
  const savedPublications = new Set(backup.entries.filter(({ publication }) => publication !== null).map(({ id }) => id));
  if (await db.prepare('SELECT 1 FROM journal_entries LIMIT 1').first()) fail(409, '恢复需要使用空日记库');
  const { posts: published, commit } = await getPublished();
  if (published.length !== savedPublications.size || published.some((id) => !savedPublications.has(id))) {
    fail(409, '备份的公开记录与正式站不同，请核对公开版本后再恢复');
  }
  for (const entry of backup.entries) if (entry.publication !== null) entry.publication = commit;
  const versions = new Set();
  for (const item of backup.history) {
    const key = item?.entry + ':' + item?.revision;
    if (!isText(item) || !ids.has(item.entry) || item.revision >= ids.get(item.entry) || versions.has(key)) {
      fail(400, '备份中的历史版本无效');
    }
    versions.add(key);
  }
  const media = new Set();
  for (const item of backup.media) {
    if (
      !item ||
      !uuid.test(item.id) ||
      !ids.has(item.entry) ||
      media.has(item.id) ||
      typeof item.data !== 'string' ||
      item.data.length > Math.ceil(maxImage / 3) * 4
    )
      fail(400, '备份中的图片无效');
    let format = '';
    try {
      format = imageFormat(decode(item.data));
    } catch {}
    if (!format || format !== item.format) fail(400, '备份中的图片格式无效');
    media.add(item.id);
  }
  const operations = [
    db.prepare(
      'INSERT INTO journal_restore_guard SELECT (SELECT count(*) FROM journal_entries) + (SELECT count(*) FROM journal_versions) + (SELECT count(*) FROM journal_media)',
    ),
  ];
  const add = (list, query, keys) => {
    let chunk = [];
    let size = 0;
    const flush = () => {
      if (chunk.length) operations.push(db.prepare(query).bind('[' + chunk.join(',') + ']'));
      chunk = [];
      size = 0;
    };
    for (const item of list) {
      const values = JSON.stringify(keys.map((key) => item[key]));
      const bytes = new TextEncoder().encode(values).length + 1;
      if (size + bytes > 950000) flush();
      chunk.push(values);
      size += bytes;
    }
    flush();
  };
  add(
    backup.entries,
    'INSERT INTO journal_entries(id,source,mode,revision,updated,deleted,publication) SELECT value->>0,value->>1,value->>2,value->>3,value->>4,value->>5,value->>6 FROM json_each(?)',
    ['id', 'source', 'mode', 'revision', 'updated', 'deleted', 'publication'],
  );
  add(
    backup.history,
    'INSERT INTO journal_versions SELECT value->>0,value->>1,value->>2,value->>3,value->>4 FROM json_each(?)',
    ['entry', 'revision', 'source', 'mode', 'updated'],
  );
  add(backup.media, 'INSERT INTO journal_media SELECT value->>0,value->>1,value->>2,value->>3 FROM json_each(?)', [
    'id',
    'entry',
    'format',
    'data',
  ]);
  operations.push(db.prepare('DELETE FROM journal_restore_guard'));
  if (operations.length > 40) fail(413, '备份超出一次性恢复容量');
  try {
    await db.batch(operations);
  } catch {
    fail(409, '无法恢复备份，请确认目标库为空');
  }
}
