import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const cf = fileURLToPath(new URL('../../node_modules/.bin/cf', import.meta.url));

export async function command(executable, args, options) {
  if (executable === 'cf') {
    return (await execute(process.execPath, [cf, ...args], options)).stdout;
  }
  return (await execute(executable, args, options)).stdout;
}

export function publisherEnvironment(env) {
  return {
    PATH: env.PATH,
    CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID,
    CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN,
    CF_SEND_TELEMETRY: 'false',
  };
}
