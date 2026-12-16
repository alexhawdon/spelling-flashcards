import assert from 'node:assert/strict';
import { test } from 'node:test';
import { smoke } from './smoke.mjs';

const env = {
  CLIENT_ID: 'test',
  CLIENT_SECRET: 'private',
  SUBDOMAIN: 'example',
  ACCESS_ISSUER: 'https://example.cloudflareaccess.com',
};
const html =
  '<title>Spelling Flashcards</title><link href="/manifest.webmanifest"><script src="/assets/main.js"></script><link href="/assets/main.css">';
const routes = {
  '/': [html, 'text/html'],
  '/assets/main.js': ['js', 'text/javascript'],
  '/assets/main.css': ['css', 'text/css'],
  '/manifest.webmanifest': ['{"name":"Spelling Flashcards"}', 'application/manifest+json'],
  '/api/practice': ['{"ok":true}', 'application/json'],
  '/api/practice/words': ['{"ok":true}', 'application/json'],
};
function fixture(fail) {
  const calls = [];
  const request = async (url, options) => {
    const { origin, pathname } = new URL(url);
    assert.equal(origin, 'https://spelling-flashcards.example.workers.dev');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    const auth = Object.keys(options.headers).length > 0;
    const key = (auth ? 'signed' : 'anonymous') + pathname;
    calls.push(key);
    if (key === fail?.key) return fail.response();
    if (!auth) return Response.redirect(env.ACCESS_ISSUER + '/cdn-cgi/access/login/example');
    assert.equal(options.headers['CF-Access-Client-Secret'], env.CLIENT_SECRET);
    const [body, type] = routes[pathname];
    return new Response(body, { headers: { 'Content-Type': type } });
  };
  return { calls, request };
}

test('read only, no redirects, check protection before sending credentials', async () => {
  const { request, calls } = fixture();
  await smoke(env, request);
  assert.deepEqual(calls, [
    'anonymous/',
    'anonymous/api/practice',
    'anonymous/api/practice/words',
    ...Object.keys(routes).map((path) => 'signed' + path),
  ]);
});
test('missing credentials, unexpected redirects, exposed paths, missing assets and invalid D1 replies fail safely', async () => {
  await assert.rejects(
    smoke({ ...env, CLIENT_SECRET: '' }, async () => assert.fail()),
    /configuration/
  );
  for (const [key, response, stage] of [
    ['anonymous/', () => new Response('private'), /Access/],
    ['anonymous/api/practice', () => Response.redirect('https://other.invalid/'), /Access/],
    ['signed/', () => Response.redirect(env.ACCESS_ISSUER), /app shell/],
    [
      'signed/',
      () => new Response(html.replace('.js', '.bad'), { headers: { 'Content-Type': 'text/html' } }),
      /assets/,
    ],
    ['signed/assets/main.css', () => new Response('private', { status: 404 }), /assets/],
    [
      'signed/assets/main.js',
      () => new Response(html, { headers: { 'Content-Type': 'text/html' } }),
      /assets/,
    ],
    ['signed/manifest.webmanifest', () => new Response('private'), /assets/],
    [
      'signed/api/practice',
      () => {
        throw new Error('private');
      },
      /Practice/,
    ],
    [
      'signed/api/practice/words',
      () => Response.json({ ok: true, words: ['private'] }),
      /Word list/,
    ],
  ]) {
    const { request, calls } = fixture({ key, response });
    await assert.rejects(
      smoke(env, request),
      (error) => stage.test(error.message) && !error.message.includes('private')
    );
    assert.equal(calls.at(-1), key);
  }
});
