import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import { parseDocument, stringify } from 'yaml';
import { hasEncryptedBlock } from '../../../lib/content/encrypted-block.js';
import { encode, fail, isoDate, uuid } from './data.js';

const repository = 'everettnicolson011-cmd/astro-koharu';
const base = `https://api.github.com/repos/${repository}`;
const privateImage = /^\/admin\/api\/media\/([0-9a-f-]{36})$/;
const markdownParser = unified().use(remarkParse);
const fields = new Set([
  'title',
  'date',
  'updated',
  'draft',
  'description',
  'cover',
  'tags',
  'categories',
  'subtitle',
  'catalog',
  'sticky',
  'tocNumbering',
  'excludeFromSummary',
  'math',
  'quiz',
  'keywords',
  'colophon',
]);
const articleSlug = (entry) => `journal/${entry}`;
const sourcePath = (entry) => `src/content/blog/${articleSlug(entry)}.md`;
const mediaPath = (entry, file) => `public/img/journal/${entry}/${file.id}.${file.format}`;

function checkedFrontmatter(source) {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n([\s\S]*)$/.exec(source);
  if (!match || match[1].length > 8192) fail(400, '发布前请填写文章属性和正文');
  const yaml = parseDocument(match[1], { schema: 'core', uniqueKeys: true });
  if (yaml.errors.length || yaml.warnings.length) fail(400, '文章属性格式无效');
  let data;
  try {
    data = yaml.toJS({ maxAliasCount: 0 });
  } catch {
    fail(400, '文章属性不支持 YAML 别名');
  }
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    typeof data.title !== 'string' ||
    !data.title.trim() ||
    data.title.length > 200 ||
    !isoDate(data.date) ||
    (data.updated !== undefined && !isoDate(data.updated))
  )
    fail(400, '标题或日期无效');
  if (Object.keys(data).some((key) => !fields.has(key)) || hasEncryptedBlock(match[2]) || /<\/?[a-z][^>]*>/i.test(match[2])) {
    fail(400, '公开版本不能包含密码、自定义链接或原始 HTML');
  }
  for (const key of ['description', 'subtitle', 'cover']) {
    if (data[key] !== undefined && typeof data[key] !== 'string') fail(400, '文章属性格式无效');
  }
  for (const key of ['tags', 'keywords', 'categories']) {
    const value = data[key];
    const strings = (list) => Array.isArray(list) && list.every((x) => typeof x === 'string' && x.length <= 80);
    if (value !== undefined && !strings(value) && !(key === 'categories' && Array.isArray(value) && value.every(strings)))
      fail(400, '分类或标签格式无效');
  }
  for (const key of ['catalog', 'sticky', 'tocNumbering', 'excludeFromSummary', 'math', 'quiz']) {
    if (data[key] !== undefined && typeof data[key] !== 'boolean') fail(400, '文章选项格式无效');
  }
  if (data.colophon !== undefined) {
    const placement = (value) => ['meta', 'banner', 'seal', 'card'].includes(value);
    const validMark = (mark) => {
      if (typeof mark === 'string') return true;
      if (!mark || typeof mark !== 'object' || Array.isArray(mark)) return false;
      if (mark.note !== undefined && typeof mark.note !== 'string') return false;
      if (typeof mark.id === 'string') return true;
      return (
        typeof mark.icon === 'string' &&
        typeof mark.label === 'string' &&
        (mark.description === undefined || typeof mark.description === 'string') &&
        (mark.tone === undefined || ['muted', 'accent', 'warn'].includes(mark.tone)) &&
        (mark.placement === undefined ||
          placement(mark.placement) ||
          (Array.isArray(mark.placement) && mark.placement.every(placement)))
      );
    };
    if (!Array.isArray(data.colophon) || !data.colophon.every(validMark)) fail(400, '文章落款格式无效');
  }
  delete data.draft;
  return { data, body: match[2] };
}

export function publicArticle(source, entry, available) {
  if (!uuid.test(entry)) fail(400, '文章编号无效');
  const { data, body } = checkedFrontmatter(source);
  data.link = articleSlug(entry);
  const byId = new Map(available.map((file) => [file.id, file]));
  const used = new Map();
  const promote = (path) => {
    const id = privateImage.exec(path)?.[1];
    if (!id) return path;
    const image = byId.get(id);
    if (!image) fail(400, '文章引用了其他日记或已移除的私密图片');
    used.set(id, image);
    return '/' + mediaPath(entry, image).slice('public/'.length);
  };
  if (data.cover) data.cover = promote(data.cover);
  let text = body;
  if (body.includes('/admin/api/media/')) {
    const edits = [];
    visit(markdownParser.parse(body), 'image', ({ url, position }) => {
      if (!privateImage.test(url)) return;
      const start = position.start.offset;
      const end = position.end.offset;
      const original = body.slice(start, end);
      const delimiter = original.lastIndexOf(`](${url}`);
      if (delimiter !== -1) edits.push([start + delimiter + 2, url.length, promote(url)]);
    });
    for (const [start, length, replacement] of edits.reverse()) {
      text = text.slice(0, start) + replacement + text.slice(start + length);
    }
  }
  const markdown = `---\n${stringify(data)}---\n${text}`;
  let normalized = markdown;
  for (let i = 0; i < 2; i++) {
    normalized = normalized.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
  if (/[/\\]admin(?:[/\\]|$)|\/api\/journal|\.cloudflareaccess\.com/i.test(normalized)) {
    fail(400, '公开版本包含管理地址。请使用图片操作插入本站图片');
  }
  return { files: [...used.values()], markdown };
}

export function githubAPI(token) {
  if (!token) fail(503, '发布连接尚未配置，草稿已保留');
  const signal = AbortSignal.timeout(40000);
  return async (endpoint, method = 'GET', body) => {
    const response = await fetch(base + endpoint, {
      method,
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'lhrita-diary',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) fail(response.status === 409 || response.status === 422 ? 409 : 502, 'GitHub 更新失败，草稿已保留');
    return response.json();
  };
}

export async function containsCommit(api, older, newer) {
  if (older === newer) return true;
  const result = await api(`/compare/${older}...${newer}?per_page=1`);
  return result.status === 'ahead' || result.status === 'identical';
}

export async function readTree(api, sha) {
  const result = await api(`/git/trees/${sha}?recursive=1`);
  if (result.truncated) fail(503, '仓库文件过多，无法核对发布目录');
  return result;
}

function articlePaths(tree, entry) {
  return new Map(
    tree
      .filter(
        ({ path, type }) => type === 'blob' && (path === sourcePath(entry) || path.startsWith(`public/img/journal/${entry}/`)),
      )
      .map((item) => [item.path, item]),
  );
}

export function sameFiles(a, b) {
  return (
    a.size === b.size &&
    [...a].every(([path, item]) => {
      const other = b.get(path);
      return other && other.sha === item.sha && other.mode === item.mode;
    })
  );
}

export async function matchesArticle(api, expected, versions, entry) {
  const otherVersions = [...new Set(versions)].filter((sha) => sha !== expected);
  if (!otherVersions.length) return true;
  const [target, ...others] = await Promise.all([expected, ...otherVersions].map((sha) => readTree(api, sha)));
  const paths = articlePaths(target.tree, entry);
  return others.every((version) => sameFiles(paths, articlePaths(version.tree, entry)));
}

export async function prepareCommit(api, sha, entry, article) {
  const tree = await readTree(api, sha);
  const paths = articlePaths(tree.tree, entry);
  const entries = [];
  const kept = new Set();

  const blob = async (path, content) => {
    kept.add(path);
    const data = await api('/git/blobs', 'POST', { content, encoding: 'base64' });
    if (paths.get(path)?.sha !== data.sha) entries.push({ path, mode: '100644', type: 'blob', sha: data.sha });
  };
  if (article) {
    await blob(sourcePath(entry), encode(new TextEncoder().encode(article.markdown)));
    for (const file of article.files) await blob(mediaPath(entry, file), file.data);
  }
  for (const [path, item] of paths) {
    if (!kept.has(path) && item.type === 'blob') entries.push({ path, mode: '100644', type: 'blob', sha: null });
  }
  if (!entries.length) return sha;
  const nextTree = await api('/git/trees', 'POST', { base_tree: tree.sha, tree: entries });
  const commit = await api('/git/commits', 'POST', {
    message: article ? 'Publish diary entry' : 'Withdraw diary entry',
    tree: nextTree.sha,
    parents: [sha],
  });
  return commit.sha;
}
