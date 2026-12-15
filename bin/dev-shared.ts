import { createServer } from 'node:http';
import { buffer } from 'node:stream/consumers';
import { startSharedWorker } from './local-shared-worker.ts';

const hostname = process.env.SPELLING_DEV_HOST ?? '127.0.0.1';
const port = Number(process.env.SPELLING_DEV_PORT ?? '4174');
const origin = `http://${hostname}:${port}`;
const worker = await startSharedWorker({ storagePath: '.cloudflare/state/shared-preview' });
const testIdentity = await worker.signIn('local-parent', worker.audience, '24h');

const server = createServer(async (request, response) => {
  try {
    const method = request.method;
    const headers = new Headers();
    for (const [name, values] of Object.entries(request.headersDistinct)) {
      for (const value of values ?? []) headers.append(name, value);
    }
    for (const [name, value] of Object.entries(testIdentity)) headers.set(name, value);

    const browserOrigin = request.headers.host ? `http://${request.headers.host}` : origin;
    const target = new URL(request.url ?? '/', browserOrigin);
    const result = await worker.dispatchFetch(target, {
      method,
      headers: Object.fromEntries(headers),
      body: method === 'GET' || method === 'HEAD' ? undefined : await buffer(request),
    });
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch (error) {
    console.error(error);
    response.writeHead(500);
    response.end();
  }
});
server.listen(port, hostname, () => console.log(`Shared practice is running at ${origin}`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close();
    void worker.close();
  });
}
