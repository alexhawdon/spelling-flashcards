import { appendFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import manifest from '../../package.json' with { type: 'json' };
import lock from '../../package-lock.json' with { type: 'json' };
import { gitSha } from './release-command.mjs';

const bot = 'dependabot[bot]';
const stable = /^([1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function routineUpdate(before, after) {
  const from = stable.exec(before);
  const to = stable.exec(after);
  return (
    from &&
    to &&
    from[1] === to[1] &&
    (+to[2] > +from[2] || (to[2] === from[2] && +to[3] > +from[3]))
  );
}

// Inspect resolved direct versions even for lockfile-only and grouped updates.
function eligibleVersions(next, nextLock) {
  const expected = structuredClone(manifest);
  let updated = false;
  for (const section of ['dependencies', 'devDependencies']) {
    for (const [name, range] of Object.entries(manifest[section])) {
      const key = 'node_modules/' + name;
      const before = lock.packages[key].version;
      const after = nextLock.packages?.[key]?.version;
      if (before === after) continue;
      if (!routineUpdate(before, after)) return false;
      updated = true;
      // Preserve exact pins and caret ranges. Dependabot may leave an existing range alone.
      if (next[section]?.[name] !== range) {
        expected[section][name] = (range.startsWith('^') ? '^' : '') + after;
      }
    }
  }
  return updated && isDeepStrictEqual(expected, next);
}

async function eligible(api, pr, repo, base) {
  const head = pr.head.sha;
  if (
    pr.user.login !== bot ||
    pr.draft ||
    pr.state !== 'open' ||
    pr.base.ref !== 'main' ||
    pr.base.sha !== base ||
    pr.base.repo.full_name !== repo ||
    pr.head.repo?.full_name !== repo ||
    !pr.head.ref.startsWith('dependabot/npm_and_yarn/') ||
    !gitSha.test(head) ||
    pr.commits !== 1 ||
    pr.changed_files > 2 ||
    pr.mergeable_state !== 'clean'
  )
    return false;

  const commit = await api(`commits/${head}`);
  if (
    commit?.sha !== head ||
    commit.author?.login !== bot ||
    !commit.commit.verification.verified ||
    commit.parents.length !== 1 ||
    commit.parents[0].sha !== base
  )
    return false;

  const files = commit.files;
  if (
    files.length !== pr.changed_files ||
    !files.some((file) => file.filename === 'package-lock.json') ||
    !files.every(
      (file) =>
        file.status === 'modified' && ['package.json', 'package-lock.json'].includes(file.filename)
    )
  )
    return false;

  const { workflow_runs: runs } = await api(
    `actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=1`
  );
  const run = runs[0];
  if (
    run?.conclusion !== 'success' ||
    run.head_sha !== head ||
    run.head_repository?.full_name !== repo ||
    run.head_branch !== pr.head.ref ||
    run.actor.login !== bot
  )
    return false;

  return routineManifests(api, head);
}

export async function routineManifests(api, head) {
  if (!gitSha.test(head)) throw new Error('Invalid update revision.');
  const read = async (file) => {
    const { content } = await api(`contents/${file}?ref=${head}`);
    return JSON.parse(Buffer.from(content, 'base64').toString());
  };
  return eligibleVersions(await read('package.json'), await read('package-lock.json'));
}

export async function mergeRoutineUpdate(api, repo, base, record = async () => {}) {
  const pulls = await api('pulls?state=open&base=main&per_page=100');
  for (const pull of pulls) {
    if (pull.user.login !== bot || !pull.head.ref.startsWith('dependabot/npm_and_yarn/')) continue;
    const path = 'pulls/' + pull.number;
    const pr = await api(path);
    if (!(await eligible(api, pr, repo, base))) {
      console.log(`#${pull.number} is pending checks, out of date or needs review.`);
      continue;
    }

    // GitHub enforces main's required checks and rejects a changed PR head.
    const result = await api(path + '/merge', 'PUT', { sha: pr.head.sha, merge_method: 'squash' });
    if (!result.merged || !gitSha.test(result.sha)) throw new Error('Merge was not confirmed.');
    // GITHUB_TOKEN merges do not emit a push workflow. Use the normal main CI/release path.
    console.log(`Merged #${pull.number} at ${result.sha}. Requesting main CI.`);
    await record(result.sha);
    await api('dispatches', 'POST', {
      event_type: 'dependabot-merged',
      client_payload: { sha: result.sha },
    });
    return;
  }
}

export async function confirmDispatch(api, sha, wait = delay) {
  if (!gitSha.test(sha)) throw new Error('Invalid merge revision.');
  for (let i = 0; i < 12; i++) {
    const { workflow_runs: runs } = await api(
      'actions/workflows/ci.yml/runs?event=repository_dispatch&branch=main&head_sha=' + sha
    );
    if (runs.some((run) => run.head_sha === sha && run.conclusion !== 'cancelled')) return;
    if ((await api('git/ref/heads/main')).object.sha !== sha) return;
    await wait(10000);
  }
  throw new Error('No production CI run found for the merged revision.');
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: base, GH_TOKEN: token } = process.env;
  const api = async (path, method = 'GET', body) => {
    const response = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${method} ${path} returned ${response.status}`);
    if (response.status !== 204) return response.json();
  };
  if (process.argv[2] === 'confirm') await confirmDispatch(api, process.env.MERGED_SHA);
  else
    await mergeRoutineUpdate(api, repo, base, (sha) =>
      appendFile(process.env.GITHUB_OUTPUT, 'merged=' + sha + '\n')
    );
}
