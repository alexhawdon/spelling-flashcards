import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { checkpointTarget } from '../../hosting-targets.ts';
import { gitSha } from '../../worker/checkpoint-contract.ts';
import { candidate, githubApi } from './preview.mjs';
import { command } from './release-command.mjs';
import { validateBuildOutput } from './validate-build.mjs';

const artifactIdPattern = /^[1-9][0-9]*$/;
const archivePath = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)*\/?$/;

export async function checkedRehearsal(artifactId, mode, env, run) {
  const { GITHUB_SHA: revision, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: runAttempt } = env;
  if (
    !artifactIdPattern.test(artifactId ?? '') ||
    !artifactIdPattern.test(runId ?? '') ||
    !artifactIdPattern.test(runAttempt ?? '') ||
    !gitSha.test(revision ?? '') ||
    (mode !== 'rehearsal' && mode !== 'rehearsal-bootstrap')
  ) {
    throw new Error('Expected a checked rehearsal revision, run attempt and artifact ID.');
  }
  const { json, archive } = githubApi(env, run);
  const repository = await json('');
  const selection = { runId, runAttempt, rehearsal: mode };
  const checked = await candidate(json, repository, selection);
  if (
    checked?.artifact_id !== artifactId ||
    checked.revision !== revision ||
    !/^sha256:[0-9a-f]{64}$/.test(checked.digest ?? '')
  ) {
    throw new Error('Could not confirm the checked rehearsal artifact and digest.');
  }
  const { digest, number } = checked;

  return {
    async current() {
      const current = await candidate(json, repository, { ...selection, number });
      return (
        current?.artifact_id === artifactId &&
        current.revision === revision &&
        current.digest === digest
      );
    },
    async stage(directory) {
      const contents = await archive(artifactId);
      if (`sha256:${createHash('sha256').update(contents).digest('hex')}` !== digest) {
        throw new Error('The downloaded rehearsal artifact does not match the checked digest.');
      }

      const archiveDir = await mkdtemp(join(tmpdir(), 'spelling-rehearsal-archive-'));
      try {
        const zip = join(archiveDir, 'artifact.zip');
        await writeFile(zip, contents);
        const unzip = (args, options) =>
          run('unzip', [...args, zip, ...options], {
            env: { PATH: env.PATH },
            encoding: 'buffer',
            maxBuffer: 16 * 1024 * 1024,
          });
        const paths = (await unzip(['-Z1'], [])).toString().trimEnd().split('\n');
        if (
          new Set(paths).size !== paths.length ||
          !paths.every((path) => archivePath.test(path))
        ) {
          throw new Error('The rehearsal archive contains an invalid path.');
        }
        const target = checkpointTarget(`shared-${mode}`, env);
        await mkdir(directory);
        try {
          const output = join(directory, '.cloudflare', 'output', 'v1');
          for (const path of paths.filter((entry) => !entry.endsWith('/'))) {
            const file = join(output, path);
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, await unzip(['-p'], [path]), { flag: 'wx' });
          }
          await validateBuildOutput(directory, target);
        } catch (error) {
          await rm(directory, { recursive: true, force: true });
          throw error;
        }
      } finally {
        await rm(archiveDir, { recursive: true, force: true });
      }
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [mode, artifactId, directory] = process.argv.slice(2);
  try {
    if (mode !== 'rehearsal-bootstrap' || !directory) {
      throw new Error('Expected rehearsal-bootstrap <artifact ID> <new staging directory>.');
    }
    const checked = await checkedRehearsal(artifactId, mode, process.env, command);
    await checked.stage(resolve(directory));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
