// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
// Read-only external MCP discovery diagnostic. No credentials, writes, or mail tools.
import { pathToFileURL } from 'node:url';

export function discoveryUrls(endpoint: string) {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname === '/' || url.pathname.endsWith('/')) throw new Error('Expected an HTTPS MCP endpoint without query or fragment');
  return {
    resource: url.href,
    pathMetadata: url.origin + '/.well-known/oauth-protected-resource' + url.pathname,
    rootMetadata: url.origin + '/.well-known/oauth-protected-resource',
  };
}

type Fetcher = typeof fetch;
async function request(fetcher: Fetcher, url: string, method: 'GET' | 'POST') {
  return fetcher(url, {
    method, redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: method === 'POST'
      ? { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
      : { accept: 'application/json' },
    ...(method === 'POST' ? { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'mail-manager-discovery-check', version: '1' } } }) } : {}),
  });
}

async function metadata(fetcher: Fetcher, url: string, resource: string) {
  try {
    const res = await request(fetcher, url, 'GET');
    if (res.status !== 200 || !res.headers.get('content-type')?.toLowerCase().includes('application/json')) {
      await res.body?.cancel();
      return { status: res.status, valid: false };
    }
    // Bound the bytes read from the untrusted metadata response.
    const reader = res.body?.getReader();
    if (!reader) return { status: res.status, valid: false };
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let count = 0, body = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        count += value.byteLength;
        if (count > 65536) return { status: res.status, valid: false };
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
      const data = JSON.parse(body);
      const valid = data?.resource === resource && Array.isArray(data.authorization_servers) &&
        data.authorization_servers.length > 0 && data.authorization_servers.every((issuer: unknown) => {
          if (typeof issuer !== 'string') return false;
          try { const u = new URL(issuer); return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash; }
          catch { return false; }
        });
      return { status: res.status, valid: Boolean(valid) };
    } finally { await reader.cancel().catch(() => {}); }
  } catch { return { status: null, valid: false }; }
}

export async function inspectPublicMcp(endpoint: string, fetcher: Fetcher = fetch) {
  const urls = discoveryUrls(endpoint);
  const [challenge, path, root] = await Promise.all([
    (async () => {
      try {
        const res = await request(fetcher, urls.resource, 'POST');
        const auth = res.headers.get('www-authenticate') ?? '';
        const match = /(?:^|[,\s])resource_metadata="([^"]+)"/i.exec(auth);
        const target = match?.[1];
        await res.body?.cancel();
        return { status: res.status, bearer: /^Bearer(?:\s|$)/i.test(auth),
          metadataTarget: target === urls.pathMetadata ? 'path' : target === urls.rootMetadata ? 'root' : null };
      } catch { return { status: null, bearer: false, metadataTarget: null }; }
    })(),
    metadata(fetcher, urls.pathMetadata, urls.resource),
    metadata(fetcher, urls.rootMetadata, urls.resource),
  ]);
  const advertised = challenge.metadataTarget === 'path' ? path : challenge.metadataTarget === 'root' ? root : null;
  return { challenge, pathMetadata: path, rootMetadata: root,
    oauthDiscoveryReady: challenge.status === 401 && challenge.bearer && advertised?.valid === true,
    authenticatedMcpTested: false, sendingTested: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node ops/check-public-mcp.ts HTTPS_MCP_ENDPOINT');
    const result = await inspectPublicMcp(process.argv[2]!);
    console.log(JSON.stringify(result, null, 2));
    if (!result.oauthDiscoveryReady) process.exitCode = 1;
  } catch { console.error('Invalid endpoint or diagnostic arguments.'); process.exitCode = 2; }
}
