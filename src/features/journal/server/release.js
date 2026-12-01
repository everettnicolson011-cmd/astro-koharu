import { change, fail, uuid } from './data.js';
import { containsCommit, githubAPI, matchesArticle, prepareCommit, publicArticle, readTree, sameFiles } from './publish.js';

const sha = /^[a-f0-9]{40}$/;
const articlePath = /^src\/content\/blog\/journal\/([^/]+)\.md$/;
const imagePath = /^public\/img\/journal\/([^/]+)\//;
const publicationPaths = (tree) =>
  new Map(
    tree
      .filter(
        ({ path, type }) => type === 'blob' && (uuid.test(articlePath.exec(path)?.[1]) || uuid.test(imagePath.exec(path)?.[1])),
      )
      .map((item) => [item.path, item]),
  );
const readHead = async (git) => {
  const head = (await git('/git/ref/heads/main')).object.sha;
  if (!sha.test(head)) fail(502, '无法核对 GitHub 分支状态');
  return head;
};

export async function publishedEntries(env, origin) {
  const release = await readProduction(env, origin);
  if (!release) fail(503, '暂时无法确认正式站的发布状态');
  const git = githubAPI(env.JOURNAL_GITHUB_TOKEN);
  const head = await readHead(git);
  if (!(await containsCommit(git, release.commit, head))) fail(409, '正式站与 GitHub 的版本不同步');
  const { tree } = await readTree(git, head);
  if (head !== release.commit) {
    const deployment = await readTree(git, release.commit);
    if (!sameFiles(publicationPaths(tree), publicationPaths(deployment.tree))) fail(409, '请等公开版本同步后再恢复');
  }
  const visible = new Set(release.posts);
  const missingFromGit = new Set(visible);
  for (const { path, type } of tree) {
    if (type !== 'blob') continue;
    const article = articlePath.exec(path)?.[1];
    const image = imagePath.exec(path)?.[1];
    if (article && uuid.test(article)) missingFromGit.delete(article);
    if ((article && uuid.test(article) && !visible.has(article)) || (image && uuid.test(image) && !visible.has(image)))
      fail(409, '请等公开版本同步后再恢复');
  }
  if (missingFromGit.size) fail(409, '请等公开版本同步后再恢复');
  return release;
}

export async function advanceRelease({ sql, env, origin, row, action, revision }) {
  if (row.revision !== revision) fail(409, '文章已更新，请重新打开');
  if (row.mode !== 'draft' || row.deleted) fail(409, '当前文章不可公开发布');
  const canWithdraw = row.operation === 'publish' && row.operation_phase === 'deploy' && action === 'withdraw';
  if (row.operation && action !== row.operation && !canWithdraw) fail(409, '请先核对上一次发布操作');
  if (!row.operation && action === 'withdraw' && !row.publication) fail(409, '没有可撤回的公开版本');

  const git = githubAPI(env.JOURNAL_GITHUB_TOKEN);
  const { id } = row;
  const lease = crypto.randomUUID();
  const now = Date.now();
  const acquired = await sql(
    'UPDATE journal_entries SET lease=?,lease_until=? WHERE id=? AND revision=? AND mode=? AND deleted=0 AND operation IS ? AND operation_phase IS ? AND operation_commit IS ? AND lease_until<=?',
    lease,
    now + 60000,
    id,
    revision,
    'draft',
    row.operation,
    row.operation_phase,
    row.operation_commit,
    now,
  ).run();
  if (!change(acquired)) fail(409, '文章有更新或正在处理，请稍后再试');

  const phase = canWithdraw ? null : row.operation_phase;
  let target = canWithdraw ? null : row.operation_commit;
  let parent = canWithdraw ? null : row.operation_parent;
  const saveOperation = async (nextPhase, commit, base) => {
    const result = await sql(
      'UPDATE journal_entries SET operation=?,operation_phase=?,operation_commit=?,operation_parent=? WHERE id=? AND lease=?',
      action,
      nextPhase,
      commit,
      base,
      id,
      lease,
    ).run();
    if (!change(result)) fail(409, '发布状态未同步，请重试');
  };
  try {
    if (phase !== 'deploy') {
      const head = await readHead(git);
      if (!target || (head !== parent && !(await containsCommit(git, target, head)))) {
        const article = action === 'publish' ? await articleFiles(sql, row) : null;
        target = await prepareCommit(git, head, id, article);
        parent = head;
        if (!sha.test(target)) fail(502, '无法核对 GitHub 提交');
        await saveOperation('git', target, parent);
      }
      if (head === parent && target !== head) {
        await git('/git/refs/heads/main', 'PATCH', { sha: target, force: false });
      }
      await saveOperation('deploy', target, parent);
    }

    const release = await readProduction(env, origin);
    const visible = release?.posts.includes(id);
    const waiting = { publication: row.publication, operation: action, operation_phase: 'deploy', revision };
    if (!release || visible !== (action === 'publish') || !(await containsCommit(git, target, release.commit))) return waiting;
    const head = await readHead(git);
    if (!(await containsCommit(git, target, head)) || !(await matchesArticle(git, target, [release.commit, head], id)))
      return waiting;

    const publication = action === 'publish' ? target : null;
    const completed = await sql(
      'UPDATE journal_entries SET publication=?,operation=NULL,operation_phase=NULL,operation_commit=NULL,operation_parent=NULL,revision=revision+1 WHERE id=? AND lease=?',
      publication,
      id,
      lease,
    ).run();
    if (!change(completed)) fail(409, '发布状态未同步，请重试');
    return { publication, operation: null, operation_phase: null, revision: revision + 1 };
  } finally {
    await sql('UPDATE journal_entries SET lease=NULL,lease_until=0 WHERE id=? AND lease=?', id, lease).run();
  }
}

async function articleFiles(sql, row) {
  const { results } = await sql('SELECT id, format FROM journal_media WHERE entry=?', row.id).all();
  const article = publicArticle(row.source, row.id, results);
  if (article.files.length > 12) fail(400, '一次最多发布 12 张图片');
  for (const file of article.files) {
    const image = await sql('SELECT data FROM journal_media WHERE id=? AND entry=?', file.id, row.id).first();
    if (!image) fail(409, '无法读取图片，请重新发布');
    file.data = image.data;
  }
  return article;
}

async function readProduction(env, origin) {
  try {
    const response = await env.ASSETS.fetch(new Request(new URL('/journal-release.json', origin)));
    if (!response.ok) return null;
    const marker = await response.json();
    return sha.test(marker.commit) && Array.isArray(marker.posts) && marker.posts.every((id) => uuid.test(id)) ? marker : null;
  } catch {
    return null;
  }
}
