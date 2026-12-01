export const journalAssetRoot = '/_journal-build';

export function scopedAssets(binding, prefix) {
  return {
    async fetch(request) {
      const url = new URL(request.url);
      url.pathname = prefix + url.pathname;
      const response = await binding.fetch(
        new Request(url, {
          method: request.method,
          headers: request.headers,
          redirect: 'manual',
        }),
      );
      const location = response.headers.get('Location');
      if (!location) return response;
      const redirect = new URL(location, url);
      if (redirect.origin !== url.origin || (redirect.pathname !== prefix && !redirect.pathname.startsWith(prefix + '/')))
        return response;
      redirect.pathname = `/${redirect.pathname.slice(prefix.length).replace(/^\/+/, '')}`;
      const headers = new Headers(response.headers);
      headers.set('Location', redirect.pathname + redirect.search + redirect.hash);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    },
  };
}
