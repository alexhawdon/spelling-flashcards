import { setTimeout as delay } from 'node:timers/promises';
import { practicePath, wordsPath } from '../../src/shared-practice-contract.ts';

export async function smoke(env, request = fetch) {
  const { SUBDOMAIN, ACCESS_ISSUER, CLIENT_ID, CLIENT_SECRET } = env;
  if (
    !/^[a-z0-9-]+$/.test(SUBDOMAIN ?? '') ||
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(ACCESS_ISSUER ?? '') ||
    !CLIENT_ID ||
    !CLIENT_SECRET
  )
    throw new Error('Monitor configuration');
  const origin = 'https://spelling-flashcards.' + SUBDOMAIN + '.workers.dev';
  const headers = { 'CF-Access-Client-Id': CLIENT_ID, 'CF-Access-Client-Secret': CLIENT_SECRET };
  // Never follow a redirect with the service headers, even on the same host.
  const get = (path, authenticated = true) =>
    request(origin + path, {
      method: 'GET',
      headers: authenticated ? headers : {},
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
  let stage = 'Access interception';
  try {
    for (const path of ['/', practicePath, wordsPath]) {
      const res = await get(path, false);
      if (
        ![302, 303, 307].includes(res.status) ||
        !res.headers.get('location')?.startsWith(ACCESS_ISSUER + '/cdn-cgi/access/login/')
      )
        throw new Error();
      await res.body?.cancel();
    }
    const read = async (path, type) => {
      const res = await get(path);
      if (res.status !== 200 || !type.test(res.headers.get('content-type') ?? ''))
        throw new Error();
      const body = await res.text();
      if (!body.trim()) throw new Error();
      return body;
    };
    stage = 'Authenticated app shell';
    const html = await read('/', /^text\/html\b/);
    if (
      !html.includes('<title>Spelling Flashcards</title>') ||
      !html.includes('href="/manifest.webmanifest"')
    )
      throw new Error();
    stage = 'Frontend assets';
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[\w-]+\.(js|css))"/g)];
    if (!assets.some((m) => m[2] === 'js') || !assets.some((m) => m[2] === 'css'))
      throw new Error();
    for (const [, path, ext] of assets)
      await read(path, ext === 'js' ? /^(application|text)\/javascript\b/ : /^text\/css\b/);
    if (
      JSON.parse(await read('/manifest.webmanifest', /^application\/(manifest\+)?json\b/)).name !==
      'Spelling Flashcards'
    )
      throw new Error();
    for (const path of [practicePath, wordsPath]) {
      stage = path === practicePath ? 'Practice read' : 'Word list read';
      if ((await read(path, /^application\/json\b/)) !== '{"ok":true}') throw new Error();
    }
  } catch {
    // HTTP exceptions can contain response text, URLs or headers.
    throw new Error(stage);
  }
}

if (import.meta.main) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await smoke(process.env);
      break;
    } catch (error) {
      if (attempt === 3) {
        console.error('Production check failed at ' + error.message);
        process.exitCode = 1;
      } else await delay(15000);
    }
  }
}
