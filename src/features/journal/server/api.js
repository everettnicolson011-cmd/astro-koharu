import { editorFrontmatterSource } from '../../editor/document.ts';
import { exportJournal, restoreJournal } from './backup.js';
import { change, decode, encode, entryInput, fail, imageFormat, maxImage, mime, readBytes, readJSON, uuid } from './data.js';
import { advanceRelease, publishedEntries } from './release.js';

const json = (body, status = 200, headers) => Response.json(body, { status, headers });
const now = () => new Date().toISOString();
const entryFields = 'id, source, mode, revision, updated, deleted, publication, operation, operation_phase';

async function run(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.slice('/admin/api/'.length).split('/');
  const { method } = request;
  if (!['GET', 'HEAD'].includes(method) && request.headers.get('Origin') !== url.origin) fail(403, '不允许跨站修改');
  const db = env.JOURNAL_DB;
  if (!db) fail(503, '日记库尚未连接');
  const sql = (text, ...args) => db.prepare(text).bind(...args);
  if (path.length === 1 && path[0] === 'session' && method === 'GET') return json({ ready: true });
  if (path.length === 1 && path[0] === 'backup') {
    if (method === 'GET') {
      return json(await exportJournal(db), 200, { 'Content-Disposition': 'attachment; filename="lhrita-journal.json"' });
    }
    if (method === 'POST') {
      await restoreJournal(db, request, () => publishedEntries(env, url.origin));
      return json({ ok: true });
    }
  }

  const [resource, id, action, extra] = path;
  if (resource === 'media' && path.length === 2 && uuid.test(id) && ['GET', 'HEAD'].includes(method)) {
    const image = await sql('SELECT format, data FROM journal_media WHERE id=?', id).first();
    if (!image) fail(404, '图片不存在');
    return new Response(method === 'HEAD' ? null : decode(image.data), { headers: { 'Content-Type': mime[image.format] } });
  }
  if (resource === 'media' && path.length === 2 && uuid.test(id) && method === 'DELETE') {
    const reference = '/admin/api/media/' + id;
    const deleted = await sql(
      `DELETE FROM journal_media WHERE id=? AND
      EXISTS(SELECT 1 FROM journal_entries WHERE id=entry AND lease_until<=? AND operation IS NULL AND instr(source,?)=0) AND
      NOT EXISTS(SELECT 1 FROM journal_versions WHERE entry=journal_media.entry AND instr(source,?)>0)`,
      id,
      Date.now(),
      reference,
      reference,
    ).run();
    if (!change(deleted)) fail(409, '图片仍被正文或历史版本引用，或文章正在发布');
    return json({ ok: true });
  }
  if (resource !== 'entries' || extra !== undefined || (id && !uuid.test(id))) fail(404, '找不到页面');

  if (!id && path.length !== 1) fail(404, '找不到页面');
  if (!id && method === 'GET') {
    const query = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
    const offset = Math.max(0, Math.min(100000, Number.parseInt(url.searchParams.get('offset') ?? '', 10) || 0));
    const result = await sql(
      "SELECT id, substr(source,1,8400) AS summary, mode, revision, updated, deleted, publication, operation, operation_phase FROM journal_entries WHERE deleted=? AND (?='' OR instr(lower(source),lower(?))>0) ORDER BY updated DESC, id LIMIT 51 OFFSET ?",
      url.searchParams.get('trash') === '1' ? 1 : 0,
      query,
      query,
      offset,
    ).all();
    const entries = result.results.slice(0, 50);
    return json({
      entries:
        url.searchParams.get('view') === 'frontmatter'
          ? entries.map((entry) => ({ ...entry, summary: editorFrontmatterSource(entry.summary) }))
          : entries,
      more: result.results.length > 50,
    });
  }
  if (!id && method === 'POST') {
    const data = await readJSON(request);
    if (!entryInput(data) || !uuid.test(data.id ?? '')) fail(400, '草稿格式无效');
    let source = data.source;
    const copies = [];
    const media = [];
    if (data.copyFrom !== undefined) {
      if (!uuid.test(data.copyFrom)) fail(400, '原文章编号无效');
      const original = await sql('SELECT id FROM journal_entries WHERE id=?', data.copyFrom).first();
      if (!original) fail(404, '原文章不存在');
      const { results } = await sql('SELECT id,format FROM journal_media WHERE entry=?', original.id).all();
      for (const file of results) {
        const oldURL = '/admin/api/media/' + file.id;
        if (!source.includes(oldURL)) continue;
        const id = crypto.randomUUID();
        source = source.replaceAll(oldURL, '/admin/api/media/' + id);
        media.push({ id, format: file.format });
        copies.push(
          sql(
            'INSERT INTO journal_media(id,entry,format,data) VALUES(?,?,?,(SELECT data FROM journal_media WHERE id=? AND entry=?))',
            id,
            data.id,
            file.format,
            file.id,
            original.id,
          ),
        );
      }
    }
    const insert = sql(
      'INSERT INTO journal_entries(id,source,mode,updated) VALUES(?,?,?,?)',
      data.id,
      source,
      data.mode,
      now(),
    );
    try {
      await db.batch([insert, ...copies]);
    } catch {
      fail(409, '无法另存草稿，原稿仍保留');
    }
    return json({ id: data.id, source, media, revision: 1 }, 201);
  }
  if (!id) fail(405, '操作不支持');

  const row = await sql(
    'SELECT ' + entryFields + ',operation_commit,operation_parent FROM journal_entries WHERE id=?',
    id,
  ).first();
  if (!row) fail(404, '文章不存在');
  if (!action && method === 'GET') {
    const { results } = await sql('SELECT id, format FROM journal_media WHERE entry=? ORDER BY id', id).all();
    const { operation_commit, operation_parent, ...visible } = row;
    return json({ ...visible, media: results });
  }
  if (action === 'history' && method === 'GET') {
    const rev = Number(url.searchParams.get('revision'));
    if (rev) {
      const version = await sql('SELECT * FROM journal_versions WHERE entry=? AND revision=?', id, rev).first();
      if (!version) fail(404, '历史版本不存在');
      return json(version);
    }
    const { results } = await sql(
      'SELECT revision,updated,mode FROM journal_versions WHERE entry=? ORDER BY revision DESC',
      id,
    ).all();
    return json({ history: results });
  }
  if (action === 'media' && method === 'POST' && !row.deleted) {
    const bytes = await readBytes(request, maxImage);
    const format = imageFormat(bytes);
    if (!format || request.headers.get('Content-Type') !== mime[format]) fail(415, '请选择 JPG、PNG 或 WebP');
    const mediaId = crypto.randomUUID();
    const result = await sql(
      'INSERT INTO journal_media(id,entry,format,data) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM journal_entries WHERE id=? AND deleted=0 AND operation IS NULL AND lease_until<=?) AND (SELECT count(*) FROM journal_media WHERE entry=?)<24',
      mediaId,
      id,
      format,
      encode(bytes),
      id,
      Date.now(),
      id,
    ).run();
    if (!change(result)) fail(409, '图片数量已达上限，或文章正在发布');
    return json({ id: mediaId, url: '/admin/api/media/' + mediaId }, 201);
  }
  if (!action && method === 'PUT' && !row.deleted) {
    const data = await readJSON(request);
    if (!entryInput(data) || !Number.isSafeInteger(data.revision)) fail(400, '草稿格式无效');
    if (data.source === row.source && data.mode === row.mode) return json({ revision: row.revision });
    if (row.revision !== data.revision) fail(409, '其他设备已保存更新，当前文字仍在编辑器中');
    if (row.operation || (row.publication && data.mode === 'private')) fail(409, '请先确认发布状态或撤回公开版本');
    const result = await sql(
      "UPDATE journal_entries SET source=?,mode=?,revision=revision+1,updated=? WHERE id=? AND revision=? AND deleted=0 AND lease_until<=? AND operation IS NULL AND (?<>'private' OR publication IS NULL)",
      data.source,
      data.mode,
      now(),
      id,
      data.revision,
      Date.now(),
      data.mode,
    ).run();
    if (!change(result)) fail(409, '文章正在发布或已由其他设备更新');
    return json({ revision: data.revision + 1 });
  }
  if (['trash', 'recover'].includes(action) && method === 'POST') {
    const { revision } = (await readJSON(request, 1024)) ?? {};
    if (!Number.isSafeInteger(revision)) fail(400, '版本无效');
    if (row.operation || (action === 'trash' && row.publication)) fail(409, '请先确认发布状态或撤回公开文章');
    const deleted = Number(action === 'trash');
    const result = await sql(
      'UPDATE journal_entries SET deleted=?,revision=revision+1,updated=? WHERE id=? AND revision=? AND deleted<>? AND lease_until<=? AND operation IS NULL AND publication IS NULL',
      deleted,
      now(),
      id,
      revision,
      deleted,
      Date.now(),
    ).run();
    if (!change(result)) fail(409, '文章正在发布或已由其他设备更新');
    return json({ revision: revision + 1 });
  }
  if (['publish', 'withdraw'].includes(action) && method === 'POST' && !row.deleted) {
    const { revision } = (await readJSON(request, 1024)) ?? {};
    return json(await advanceRelease({ sql, env, origin: url.origin, row, action, revision }));
  }
  fail(405, '操作不支持');
}

export async function journalAPI(request, env) {
  try {
    return await run(request, env);
  } catch (error) {
    return error.status
      ? json({ error: error.message }, error.status)
      : json({ error: '操作暂时未完成，已保存的草稿仍保留' }, 503);
  }
}
