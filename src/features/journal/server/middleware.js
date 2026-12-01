import { createRemoteJWKSet, jwtVerify } from 'jose';
import { journalAPI } from './api.js';
import { journalAssetRoot, scopedAssets } from './asset-path.js';
import { accessConfigured, login, logout, passwordReady, sessionOwner } from './session.js';

const origin = 'https://diary.lhrita.de5.net';
const pagesDomain = 'lhrita-diary.pages.dev';
const keySets = new Map();
const security = {
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-src 'self'; frame-ancestors 'self'; form-action 'self'",
};

export function privateRoute(pathname) {
  try {
    const decoded = decodeURIComponent(pathname)
      .toLowerCase()
      .replace(/\\/g, '/')
      .replace(/\/{2,}/g, '/');
    const normalized = new URL(decoded, origin).pathname;
    const reservedPrefix = /^(?:\/(?:zh|en|ja|ko))?\/(?:admin|editor|cms|api)(?:[/.?#;]|$)/;
    return reservedPrefix.test(decoded) || reservedPrefix.test(normalized);
  } catch {
    return true;
  }
}

async function accessOwner(request, env) {
  const { ACCESS_TEAM, ACCESS_AUD, OWNER_EMAIL } = env;
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
  if (
    !jwt ||
    jwt.length > 8192 ||
    !ACCESS_AUD ||
    !OWNER_EMAIL ||
    !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(ACCESS_TEAM ?? '')
  ) {
    return false;
  }
  const issuer = `https://${ACCESS_TEAM}`;
  try {
    if (!keySets.has(issuer)) keySets.set(issuer, createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer)));
    const { payload } = await jwtVerify(jwt, keySets.get(issuer), {
      issuer,
      audience: ACCESS_AUD,
      algorithms: ['RS256'],
      maxTokenAge: '24 hours',
      requiredClaims: ['exp', 'iat', 'sub', 'email'],
    });
    return (
      payload.type === 'app' &&
      typeof payload.email === 'string' &&
      payload.email.toLowerCase() === OWNER_EMAIL.trim().toLowerCase()
    );
  } catch {
    return false;
  }
}

const closed = () => new Response(null, { status: 404, headers: security });
const redirectLogin = () => new Response(null, { status: 303, headers: { ...security, Location: '/admin/login/' } });
function protect(response) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(security)) headers.set(name, value);
  return new Response(response.body, { status: response.status, headers });
}

export async function onRequest({ request, env, next }, assetPrefix = '') {
  const url = new URL(request.url);
  // Historical and preview assets are accessible only through the canonical deployment.
  if (url.hostname === pagesDomain || url.hostname.endsWith('.' + pagesDomain)) return closed();
  let path;
  try {
    path = decodeURIComponent(url.pathname)
      .toLowerCase()
      .replace(/\\/g, '/')
      .replace(/\/{2,}/g, '/');
  } catch {
    return closed();
  }
  if (path === journalAssetRoot || path.startsWith(journalAssetRoot + '/')) return closed();
  if (/%[a-f0-9]{2}|(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return closed();
  const read = ['GET', 'HEAD'].includes(request.method);
  const assets = assetPrefix ? scopedAssets(env.ASSETS, assetPrefix) : null;
  const staticResponse = () => (assets ? assets.fetch(request) : next());
  if (!privateRoute(url.pathname)) {
    if (assets && !read) {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' } });
    }
    const response = await staticResponse();
    const isHTML = response.headers.get('Content-Type')?.includes('text/html');
    const isMutableIndex = /(?:^|\/)(?:rss\.xml|sitemap[^/]*\.xml|journal-release\.json|pagefind-entry\.json)$/.test(path);
    if (!isHTML && !isMutableIndex && !path.startsWith('/img/journal/') && !path.startsWith('/pagefind/')) return response;
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
  if (url.origin !== origin || !/^\/admin(?:\/|$)/.test(url.pathname)) return closed();
  const { pathname } = url;
  if (passwordReady(env)) {
    if (read && ['/admin/login', '/admin/login/'].includes(pathname)) return protect(await staticResponse());
    if (request.method === 'POST' && pathname === '/admin/api/login') return protect(await login(request, env));
  }
  const owner = accessConfigured(env) ? await accessOwner(request, env) : await sessionOwner(request, env);
  if (!owner) {
    return read && passwordReady(env) && ['/admin', '/admin/'].includes(pathname) ? redirectLogin() : closed();
  }
  if (pathname === '/admin/api/logout' && request.method === 'POST') {
    try {
      return protect(await logout(request, env));
    } catch {
      return protect(Response.json({ error: '暂时无法退出' }, { status: 503 }));
    }
  }
  if (pathname.startsWith('/admin/api/')) return protect(await journalAPI(request, assets ? { ...env, ASSETS: assets } : env));
  if (read && ['/admin', '/admin/', '/admin/preview', '/admin/preview/'].includes(pathname))
    return protect(await staticResponse());
  return closed();
}
