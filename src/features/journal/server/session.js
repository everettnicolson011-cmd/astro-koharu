import { readJSON } from './data.js';

const name = '__Host-lhrita_admin';
const hours = 12 * 60 * 60;
const digest = async (value) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
const cookie = (token, age) => `${name}=${token}; Max-Age=${age}; Secure; HttpOnly; SameSite=Strict; Path=/`;
const tokenFrom = (request) =>
  new RegExp('(?:^|;\\s*)' + name + '=([0-9a-f]{64})(?:;|$)').exec(request.headers.get('Cookie') ?? '')?.[1];
const ownerVerifier = (env) => env.OWNER_KEY_SHA256 ?? env.ADMIN_KEY_SHA256 ?? '';
const sessionHash = (token, env) => digest(token + ':' + ownerVerifier(env));
const keyReady = (env) => /^[0-9a-f]{64}$/.test(ownerVerifier(env)) && !!env.JOURNAL_DB;

export const accessConfigured = (env) => !!(env.ACCESS_TEAM || env.ACCESS_AUD || env.OWNER_EMAIL);
export const passwordReady = (env) => !accessConfigured(env) && keyReady(env);

export async function sessionOwner(request, env) {
  const token = tokenFrom(request);
  if (!token || !passwordReady(env)) return false;
  try {
    return !!(await env.JOURNAL_DB.prepare('SELECT 1 FROM journal_sessions WHERE token=? AND expires>?')
      .bind(await sessionHash(token, env), Date.now())
      .first());
  } catch {
    return false;
  }
}

export async function login(request, env) {
  if (request.headers.get('Origin') !== new URL(request.url).origin || !passwordReady(env)) {
    return Response.json({ error: '无法登录' }, { status: 403 });
  }
  try {
    const db = env.JOURNAL_DB;
    const time = Date.now();
    const window = Math.floor(time / 600000);
    const ip = await digest(request.headers.get('CF-Connecting-IP') ?? 'unknown');
    const entry = await db
      .prepare(
        'INSERT INTO journal_login_attempts VALUES(?,?,1) ON CONFLICT(address,window) DO UPDATE SET attempts=attempts+1 WHERE attempts<8 RETURNING attempts',
      )
      .bind(ip, window)
      .first();
    if (!entry) return Response.json({ error: '请求过多，请稍后再试' }, { status: 429 });
    const data = await readJSON(request, 2048);
    const key = data?.key;
    if (typeof key !== 'string' || key.length < 32 || key.length > 128)
      return Response.json({ error: '登录密钥无效' }, { status: 401 });
    const hash = await digest(key);
    const expected = ownerVerifier(env);
    let difference = 0;
    for (let index = 0; index < hash.length; index++) difference |= hash.charCodeAt(index) ^ expected.charCodeAt(index);
    if (difference) return Response.json({ error: '登录密钥无效' }, { status: 401 });
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const previous = tokenFrom(request);
    await db.batch([
      db
        .prepare('DELETE FROM journal_sessions WHERE expires<=? OR token=?')
        .bind(time, previous ? await sessionHash(previous, env) : ''),
      db.prepare('DELETE FROM journal_login_attempts WHERE window<? OR address=?').bind(window - 12, ip),
      db.prepare('INSERT INTO journal_sessions VALUES (?,?)').bind(await sessionHash(token, env), time + hours * 1000),
    ]);
    return Response.json({ ok: true }, { headers: { 'Set-Cookie': cookie(token, hours) } });
  } catch (error) {
    return Response.json({ error: '暂时无法登录' }, { status: error.status ?? 503 });
  }
}

export async function logout(request, env) {
  if (request.headers.get('Origin') !== new URL(request.url).origin) {
    return Response.json({ error: '不允许跨站修改' }, { status: 403 });
  }
  if (accessConfigured(env)) return Response.json({ next: '/cdn-cgi/access/logout' });
  const token = tokenFrom(request);
  if (token)
    await env.JOURNAL_DB.prepare('DELETE FROM journal_sessions WHERE token=?')
      .bind(await sessionHash(token, env))
      .run();
  return Response.json({ next: '/admin/login/' }, { headers: { 'Set-Cookie': cookie('', 0) } });
}
