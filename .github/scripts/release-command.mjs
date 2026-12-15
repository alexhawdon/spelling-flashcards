import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const gitSha = /^[0-9a-f]{40}$/;
export const versionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const execute = promisify(execFile);
const cf = fileURLToPath(new URL('../../node_modules/.bin/cf', import.meta.url));

export async function command(executable, args, options) {
  if (executable === 'cf') {
    return (await execute(process.execPath, [cf, ...args], options)).stdout;
  }
  return (await execute(executable, args, options)).stdout;
}

export function githubEnvironment(env) {
  return {
    PATH: env.PATH,
    HOME: env.HOME,
    XDG_STATE_HOME: env.XDG_STATE_HOME,
    GH_TOKEN: env.GH_TOKEN,
  };
}

export function publisherEnvironment(env) {
  return {
    PATH: env.PATH,
    CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID,
    CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN,
    CF_SEND_TELEMETRY: 'false',
  };
}
