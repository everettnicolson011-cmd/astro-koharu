import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { imageFormat } from '../src/features/journal/server/data.js';
import { onRequest } from '../src/features/journal/server/middleware.js';
import { publicArticle } from '../src/features/journal/server/publish.js';

const origin = 'https://diary.lhrita.de5.net';
const key = 'test-only-credential-'.repeat(3);
const source =
  '---\ntitle: 隔离日记\ndate: 2026-12-01\ntags: [写作]\ncategories: [日记]\ndraft: true\n---\n\n这一段仅用于测试。';
const syntheticPng = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=', 'base64'),
);
const schema = readFileSync(new URL('../migrations/0001_journal.sql', import.meta.url), 'utf8');

function database() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(schema);
  function prepare(query, args = []) {
    const stmt = sqlite.prepare(query);
    return {
      bind: (...values) => prepare(query, values),
      first: () => stmt.get(...args) ?? null,
      all: () => ({ results: stmt.all(...args) }),
      run: () => ({ meta: stmt.run(...args) }),
      one: () => (stmt.columns().length ? { results: stmt.all(...args) } : stmt.run(...args)),
    };
  }
  return {
    sqlite,
    prepare,
    batch(operations) {
      sqlite.exec('BEGIN');
      try {
        const output = operations.map((statement) => statement.one());
        sqlite.exec('COMMIT');
        return output;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

function app(t) {
  const db = database();
  t.after(() => db.sqlite.close());
  const env = { JOURNAL_DB: db, OWNER_KEY_SHA256: createHash('sha256').update(key).digest('hex') };
  const next = () => new Response('public or protected HTML');
  const query = (path, { method = 'GET', body, session, host = origin, requestOrigin = host } = {}) => {
    const raw = body instanceof Uint8Array;
    const headers = { Origin: requestOrigin, 'CF-Connecting-IP': '192.0.2.4' };
    if (session) headers.Cookie = session;
    if (body !== undefined) headers['Content-Type'] = raw ? 'image/png' : 'application/json';
    return onRequest({
      request: new Request(host + path, {
        method,
        headers,
        body: raw ? body : body === undefined ? undefined : JSON.stringify(body),
      }),
      next,
      env,
    });
  };
  return {
    env,
    query,
    async login() {
      const result = await query('/admin/api/login', { method: 'POST', body: { key } });
      assert.equal(result.status, 200);
      assert.match(result.headers.get('set-cookie'), /Secure; HttpOnly; SameSite=Strict/);
      return result.headers.get('set-cookie').split(';')[0];
    },
  };
}

test('owner session is mandatory across domains, routes, methods and API endpoints', async (t) => {
  const { env, query, login } = app(t);
  for (const path of [
    '/admin/preview/',
    '/editor/',
    '/en/editor/',
    '/api/editor/og',
    '/ja/admin/',
    '/admin/index.html',
    '/%61dmin/preview/',
    '/help/%2e%2e/en%2feditor/',
    '/ja//admin/',
    '/admin/api/backup',
  ]) {
    const result = await query(path);
    assert.equal(result.status, 404, path);
    assert.match(result.headers.get('cache-control'), /no-store/);
  }
  for (const path of ['/tags/API/', '/en/tags/API/', '/categories/admin/']) assert.equal((await query(path)).status, 200, path);
  assert.equal((await query('/admin')).status, 303);
  assert.equal((await query('/admin/login/')).status, 200);
  const crossSite = await query('/admin/api/login', {
    method: 'POST',
    requestOrigin: 'https://foreign.invalid',
    body: { key },
  });
  assert.equal(crossSite.status, 403);
  const session = await login();
  for (const host of ['https://lhrita-diary.pages.dev', 'https://abc.lhrita-diary.pages.dev']) {
    assert.equal((await query('/admin/', { host, session })).status, 404);
  }
  assert.equal((await query('/admin/preview/', { session })).status, 200);
  assert.equal((await query('/admin/api/logout', { method: 'POST', session, body: {} })).status, 200);
  assert.equal((await query('/admin/api/entries', { session })).status, 404);
  env.ADMIN_KEY_SHA256 = env.OWNER_KEY_SHA256;
  delete env.OWNER_KEY_SHA256;
  const prior = await login();
  assert.equal((await query('/admin/preview/', { session: prior })).status, 200);
  env.OWNER_KEY_SHA256 = createHash('sha256').update('test-only-replacement-key-'.repeat(3)).digest('hex');
  assert.equal((await query('/admin/preview/', { session: prior })).status, 404);
  env.ACCESS_TEAM = 'test.cloudflareaccess.com';
  assert.equal((await query('/admin/login/')).status, 404);
});

test('Pages only resolves public content from the current build asset paths', async () => {
  const prefix = '/_journal-build/current';
  const seen = [];
  const env = {
    ASSETS: {
      fetch(request) {
        const url = new URL(request.url);
        seen.push([url.pathname, request.method]);
        if (url.pathname.endsWith('/post/journal')) {
          return new Response(null, { status: 308, headers: { Location: prefix + '/post/journal/' } });
        }
        if (url.pathname.endsWith('/redirect-boundary')) {
          return new Response(null, { status: 308, headers: { Location: prefix + '//other.invalid/path?q=1#top' } });
        }
        return new Response('current build', { status: 404, headers: { 'Content-Type': 'text/html' } });
      },
    },
  };
  const query = (path, method = 'GET') =>
    onRequest({ request: new Request(origin + path, { method }), env, next: () => assert.fail('old cache') }, prefix);
  for (const path of [
    '/en/post/journal/withdrawn/',
    '/img/journal/withdrawn/example.webp',
    '/pagefind/index/previous.pf_index',
    '/en/rss.xml',
    '/sitemap-0.xml',
  ]) {
    const result = await query(path, 'HEAD');
    assert.equal(result.status, 404);
    assert.equal(result.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(seen.at(-1), [prefix + path, 'HEAD']);
  }
  const redirect = await query('/post/journal');
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('Location'), '/post/journal/');
  const normalized = new URL((await query('/redirect-boundary')).headers.get('Location'), origin);
  assert.equal(normalized.href, origin + '/other.invalid/path?q=1#top');
  const count = seen.length;
  for (const path of [
    '/_journal-build/old/admin/',
    '/%5Fjournal-build/old/post/journal/withdrawn/',
    '/%255Fjournal-build/old/img/journal/example.webp',
    '/folder%2F..%2F_journal-build/old/',
  ]) {
    assert.equal((await query(path)).status, 404);
  }
  assert.equal(seen.length, count);
});

test('published URLs cannot fall back to pre-versioned assets on unsupported methods', async () => {
  const request = new Request(origin + '/post/journal/withdrawn/', { method: 'POST' });
  const noAsset = () => assert.fail('static asset must not be queried');
  const response = await onRequest({ request, env: { ASSETS: { fetch: noAsset } }, next: noAsset }, '/_journal-build/current');
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('Allow'), 'GET, HEAD');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('Access verifies the signed owner, app, issuer, audience and expiry', async (t) => {
  const team = 'journal-test.cloudflareaccess.com';
  const issuer = `https://${team}`;
  const owner = 'owner@example.test';
  const audience = 'synthetic-app-audience';
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const signingKey = { ...(await exportJWK(publicKey)), kid: 'journal-test', alg: 'RS256' };
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), `${issuer}/cdn-cgi/access/certs`);
    return Response.json({ keys: [signingKey] });
  });
  const token = (claims = {}, overrides = {}) =>
    new SignJWT({ type: 'app', email: owner, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: signingKey.kid })
      .setIssuer(overrides.issuer ?? issuer)
      .setAudience(overrides.audience ?? audience)
      .setSubject('synthetic-user-id')
      .setIssuedAt()
      .setExpirationTime(overrides.expiry ?? '5m')
      .sign(overrides.key ?? privateKey);
  const query = async (jwt, host = origin) =>
    onRequest({
      request: new Request(`${host}/admin/preview/`, { headers: { 'Cf-Access-Jwt-Assertion': jwt } }),
      env: { ACCESS_TEAM: team, ACCESS_AUD: audience, OWNER_EMAIL: owner },
      next: () => new Response('protected shell'),
    });
  const valid = await token();
  assert.equal((await query(valid)).status, 200);
  assert.equal((await query(valid, 'https://lhrita-diary.pages.dev')).status, 404);
  const otherKey = (await generateKeyPair('RS256')).privateKey;
  const denied = await Promise.all([
    token({ email: 'visitor@example.test' }),
    token({ type: 'org' }),
    token({}, { issuer: 'https://elsewhere.cloudflareaccess.com' }),
    token({}, { audience: 'other-application' }),
    token({}, { expiry: Math.floor(Date.now() / 1000) - 10 }),
    token({}, { key: otherKey }),
  ]);
  for (const jwt of denied) assert.equal((await query(jwt)).status, 404);
  assert.equal(fetch.mock.callCount(), 1);
});

test('draft revisions, conflict protection, private media, backup and clean recovery', async (t) => {
  const a = app(t);
  const b = app(t);
  const one = await a.login();
  const two = await a.login();
  const id = crypto.randomUUID();
  const items = '/admin/api/entries';
  const path = items + '/' + id;
  const before = { id, source, mode: 'draft' };
  assert.equal((await a.query(items, { method: 'POST', body: before, session: one })).status, 201);
  const searched = await a.query(items + '?view=frontmatter&q=' + encodeURIComponent('仅用于测试'), { session: one });
  assert.equal(searched.status, 200);
  const [listed] = (await searched.json()).entries;
  assert.match(listed.summary, /^---\ntitle: 隔离日记[\s\S]*\n---\n$/);
  assert.doesNotMatch(listed.summary, /仅用于测试/);
  const [legacy] = (await (await a.query(items, { session: one })).json()).entries;
  assert.equal(legacy.summary, source);
  const sent = await a.query(path + '/media', { method: 'POST', body: syntheticPng, session: one });
  assert.equal(sent.status, 201);
  const { url } = await sent.json();
  assert.equal((await a.query(url)).status, 404);
  assert.equal((await a.query(url, { session: two })).status, 200);
  const updated = { source: source + '\n![图](' + url + ')', mode: 'private', revision: 1 };
  assert.equal((await a.query(path, { method: 'PUT', body: updated, session: one })).status, 200);
  assert.equal((await a.query(path, { method: 'PUT', body: updated, session: two })).status, 200);
  assert.equal((await a.query(path, { method: 'PUT', body: { ...updated, source }, session: two })).status, 409);
  assert.equal((await a.query(path + '/publish', { method: 'POST', body: { revision: 2 }, session: one })).status, 409);
  const history = await (await a.query(path + '/history?revision=1', { session: two })).json();
  assert.equal(history.source, source);
  assert.equal((await a.query(url, { method: 'DELETE', session: two, body: {} })).status, 409);
  const copied = await a.query(items, {
    method: 'POST',
    session: two,
    body: {
      id: crypto.randomUUID(),
      source: updated.source,
      mode: 'private',
      copyFrom: id,
    },
  });
  assert.equal(copied.status, 201);
  const draftCopy = await copied.json();
  assert.equal(draftCopy.media.length, 1);
  assert.doesNotMatch(draftCopy.source, new RegExp(draftCopy.media[0].id + '(?![)])'));
  assert.ok(draftCopy.source.endsWith('/' + draftCopy.media[0].id + ')'));
  assert.ok(!draftCopy.source.includes(url));
  assert.equal((await a.query('/admin/api/media/' + draftCopy.media[0].id, { session: two })).status, 200);
  const backup = '/admin/api/backup';
  const db = a.env.JOURNAL_DB;
  const originalBatch = db.batch;
  db.batch = (operations) => {
    db.sqlite.prepare("UPDATE journal_entries SET operation='publish', operation_phase='git', mode='draft' WHERE id=?").run(id);
    return originalBatch(operations);
  };
  assert.equal((await a.query(backup, { session: one })).status, 409);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM journal_restore_guard').get().n, 0);
  db.batch = originalBatch;
  db.sqlite.prepare("UPDATE journal_entries SET operation=NULL,operation_phase=NULL,mode='private' WHERE id=?").run(id);
  const snapshot = await (await a.query(backup, { session: one })).json();
  assert.equal(Object.hasOwn(snapshot, 'sessions'), false);
  const receiver = await b.login();
  const release = { commit: 'a'.repeat(40), posts: [id] };
  let deployed = release;
  let repoHead = release.commit;
  const publishedFile = { type: 'blob', path: 'src/content/blog/journal/' + id + '.md', sha: '1'.repeat(40) };
  let tree = [publishedFile];
  let deployedTree;
  b.env.JOURNAL_GITHUB_TOKEN = 'synthetic-git-token';
  b.env.ASSETS = { fetch: () => (deployed ? Response.json(deployed) : new Response(null, { status: 404 })) };
  t.mock.method(globalThis, 'fetch', async (input) => {
    const path = new URL(input).pathname;
    if (path.endsWith('/git/ref/heads/main')) return Response.json({ object: { sha: repoHead } });
    if (path.includes('/compare/')) return Response.json({ status: 'ahead' });
    if (path.includes('/git/trees/'))
      return Response.json({
        tree: path.endsWith('/' + repoHead) ? tree : (deployedTree ?? tree),
        truncated: false,
      });
    assert.fail(path);
  });
  const restore = () => b.query(backup, { session: receiver, method: 'POST', body: snapshot });
  assert.equal((await restore()).status, 409, 'a private backup cannot replace a live published article');
  deployed = null;
  assert.equal((await restore()).status, 503, 'cannot restore without confirming current deployment');
  deployed = { commit: release.commit, posts: [] };
  assert.equal((await restore()).status, 409, 'Git and the deployed inventory must agree');
  tree = [];
  assert.equal((await restore()).status, 200);
  assert.deepEqual(await (await b.query(backup, { session: receiver })).json(), snapshot);
  const c = app(t);
  c.env.JOURNAL_GITHUB_TOKEN = b.env.JOURNAL_GITHUB_TOKEN;
  c.env.ASSETS = b.env.ASSETS;
  const third = await c.login();
  const oldPublicBackup = structuredClone(snapshot);
  const oldPublic = oldPublicBackup.entries.find((item) => item.id === id);
  oldPublic.mode = 'draft';
  oldPublic.publication = '2'.repeat(40);
  deployed = release;
  repoHead = '3'.repeat(40);
  tree = [publishedFile];
  deployedTree = [{ ...publishedFile, sha: '4'.repeat(40) }];
  const restorePublished = () => c.query(backup, { session: third, method: 'POST', body: oldPublicBackup });
  assert.equal((await restorePublished()).status, 409, 'matching IDs are insufficient when Git and Pages blobs differ');
  deployed = { ...release, commit: repoHead };
  assert.equal((await restorePublished()).status, 200, 'the current public revision is recorded separately from restored text');
  const recovered = await (await c.query(path, { session: third })).json();
  assert.equal(recovered.publication, repoHead);
  assert.equal(recovered.source, oldPublic.source);
  assert.equal((await b.query(backup, { session: receiver, method: 'POST', body: snapshot })).status, 409);
  assert.equal((await a.query(path + '/trash', { session: one, method: 'POST', body: { revision: 2 } })).status, 200);
  assert.equal((await a.query(path + '/recover', { session: one, method: 'POST', body: { revision: 3 } })).status, 200);
});

test('publication only rewrites deliberately referenced media owned by the article', () => {
  const article = crypto.randomUUID();
  const id = crypto.randomUUID();
  const other = crypto.randomUUID();
  const owned = [
    { id, format: 'webp' },
    { id: other, format: 'png' },
  ];
  const content = publicArticle(source + '\n![公开图](/admin/api/media/' + id + ')', article, owned);
  assert.deepEqual(content.files, [owned[0]]);
  assert.doesNotMatch(content.markdown, /draft:|\/admin\//);
  assert.match(content.markdown, /\/img\/journal\/.*\.webp/);
  const permalink = `\nlink: journal/${article}\n`;
  assert.ok(content.markdown.includes(permalink), 'published Markdown must pass the theme migration check');
  assert.ok(publicArticle(source.replace('隔离日记', '改名日记'), article, []).markdown.includes(permalink));
  assert.throws(() => publicArticle(source.replace('tags:', 'link: elsewhere\ntags:'), article, []), { status: 400 });
  assert.throws(() => publicArticle(source + '\n![私图](/admin/api/media/' + other + ')', article, [owned[0]]), {
    status: 400,
  });
  assert.throws(() => publicArticle(`${source}\n\n\`\`\`md\n![示例](/admin/api/media/${id})\n\`\`\``, article, owned), {
    status: 400,
  });
  assert.throws(() => publicArticle(source.replace('tags:', 'colophon: [42]\ntags:'), article, []), { status: 400 });
  for (const opening of [':::encrypted', ':::: encrypted', '\t:::  encrypted']) {
    assert.throws(() => publicArticle(source + '\n\n' + opening + '\n仅测试使用\n:::', article, []), { status: 400 });
  }
  for (const block of ['> :::encrypted\n> 不应公开\n> :::', '- :::encrypted\n  不应公开\n  :::']) {
    assert.throws(() => publicArticle(source + '\n\n' + block, article, []), { status: 400 });
  }
  assert.throws(() => publicArticle(source + '\n<script type="text/javascript">0</script>', article, []), { status: 400 });
});

test('image files need valid dimensions and complete PNG framing', () => {
  assert.equal(imageFormat(syntheticPng), 'png');
  assert.equal(imageFormat(syntheticPng.subarray(0, 33)), '');
  const damaged = syntheticPng.slice();
  damaged[43] ^= 1;
  assert.equal(imageFormat(damaged), '', 'corrupted image data must fail PNG CRC');
  const oversized = syntheticPng.slice();
  new DataView(oversized.buffer).setUint32(16, 999999);
  assert.equal(imageFormat(oversized), '');
});

test('Git response loss reserves visibility until the production deployment is verified', async (t) => {
  const a = app(t);
  a.env.JOURNAL_GITHUB_TOKEN = 'synthetic-git-token';
  const session = await a.login();
  const id = crypto.randomUUID();
  const entries = '/admin/api/entries';
  const entry = entries + '/' + id;
  const root = 'https://api.github.com/repos/everettnicolson011-cmd/astro-koharu';
  const before = 'a'.repeat(40);
  const published = 'e'.repeat(40);
  const withdrawn = 'f'.repeat(40);
  const changed = '7'.repeat(40);
  const readded = '8'.repeat(40);
  let head = before;
  let deployed = { commit: before, posts: [] };
  let tree = [];
  let changes = [];
  let lost = true;
  let failsBeforeCommit = true;
  let gitWrites = 0;
  const gitSnapshots = new Map();
  a.env.ASSETS = { fetch: () => Response.json(deployed) };
  t.mock.method(globalThis, 'fetch', async (input, opts) => {
    assert.ok(String(input).startsWith(root));
    const path = String(input).slice(root.length);
    const data = opts.body ? JSON.parse(opts.body) : null;
    if (path === '/git/ref/heads/main') {
      if (failsBeforeCommit) return new Response(null, { status: 502 });
      return Response.json({ object: { sha: head } });
    }
    if (path.startsWith('/compare/'))
      return Response.json({ status: path.includes(changed) || path.includes(readded) ? 'ahead' : 'behind' });
    if (path.startsWith('/git/trees/')) {
      const requested = path.split('/').at(-1).split('?')[0];
      const files = path.includes(changed)
        ? tree.map((row) => ({ ...row, sha: '0'.repeat(40) }))
        : (gitSnapshots.get(requested) ?? tree);
      return Response.json({ sha: 'b'.repeat(40), tree: files, truncated: false });
    }
    if (path === '/git/blobs') {
      assert.doesNotMatch(Buffer.from(data.content, 'base64').toString(), /draft:|\/admin\//);
      return Response.json({ sha: 'c'.repeat(40) });
    }
    if (path === '/git/trees') {
      changes = data.tree;
      assert.ok(changes.every((item) => item.path === 'src/content/blog/journal/' + id + '.md'));
      return Response.json({ sha: 'd'.repeat(40) });
    }
    if (path === '/git/commits') return Response.json({ sha: head === before ? published : withdrawn });
    if (path === '/git/refs/heads/main') {
      gitWrites++;
      assert.equal(data.force, false);
      head = data.sha;
      tree = changes.filter((item) => item.sha);
      gitSnapshots.set(head, tree);
      if (lost) {
        lost = false;
        throw new Error('Synthetic loss after GitHub accepted the update');
      }
      return Response.json({ object: { sha: head } });
    }
    assert.fail(path);
  });

  assert.equal((await a.query(entries, { method: 'POST', session, body: { id, source, mode: 'draft' } })).status, 201);
  const request = (action, revision) => a.query(entry + '/' + action, { method: 'POST', session, body: { revision } });
  const current = async () => (await a.query(entry, { session })).json();
  const makePrivate = (revision) => a.query(entry, { method: 'PUT', session, body: { revision, source, mode: 'private' } });

  assert.equal((await request('publish', 1)).status, 502);
  assert.equal((await current()).operation, null, 'no operation should pin the draft if Git head was never accessed');
  failsBeforeCommit = false;
  assert.equal((await request('publish', 1)).status, 503);
  assert.equal(head, published, 'the write was accepted');
  assert.equal((await current()).source, source);
  assert.equal((await current()).operation_phase, 'git');
  assert.equal((await makePrivate(1)).status, 409);
  assert.equal((await request('trash', 1)).status, 409);
  assert.equal((await (await request('publish', 1)).json()).operation_phase, 'deploy');
  assert.equal(gitWrites, 1, 'retry reconciles without writing a duplicate commit');
  assert.equal((await current()).publication, null);

  deployed = { commit: changed, posts: [id] };
  assert.equal(
    (await (await request('publish', 1)).json()).operation_phase,
    'deploy',
    'an edited descendant does not prove the approved revision',
  );
  deployed = { commit: published, posts: [id] };
  assert.equal((await (await request('publish', 1)).json()).publication, published);
  assert.equal((await current()).revision, 2);
  assert.equal((await makePrivate(1)).status, 409, 'a stale second device cannot change visibility');
  assert.equal((await request('trash', 2)).status, 409);

  assert.equal((await (await request('withdraw', 2)).json()).operation_phase, 'deploy');
  assert.equal((await current()).publication, published, 'the previous deployment is still public');
  assert.equal((await makePrivate(2)).status, 409);
  deployed = { commit: before, posts: [] };
  assert.equal(
    (await (await request('withdraw', 2)).json()).operation_phase,
    'deploy',
    'an older empty release is insufficient',
  );
  deployed = { commit: withdrawn, posts: [] };
  head = readded;
  tree = gitSnapshots.get(published);
  assert.equal((await (await request('withdraw', 2)).json()).operation_phase, 'deploy');
  assert.equal((await makePrivate(2)).status, 409, 'main would republish the article');
  head = withdrawn;
  tree = [];
  assert.equal((await (await request('withdraw', 2)).json()).publication, null);
  assert.equal((await makePrivate(3)).status, 200);
  assert.equal(tree.length, 0);
  assert.equal(gitWrites, 2);
});
