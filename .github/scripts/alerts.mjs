import { routineManifests } from './dependabot.mjs';
import { gitSha } from './release-command.mjs';

const day = 86400000;
const failed = (run) =>
  ['failure', 'timed_out', 'action_required', 'startup_failure'].includes(run?.conclusion);
const productionEvents = ['push', 'workflow_dispatch', 'repository_dispatch'];
const topics = {
  ci: 'Main checks failed before publication',
  release: 'Production publication failed or could not be verified',
  restore: 'Production restore incomplete',
  health: 'Live production check failed',
  automation: 'Dependency automation failed',
  dispatch: 'Automated merge needs production CI',
  digest: 'Dependency maintenance',
};

export async function maintenance(api, now, paused, repo) {
  const lines = [];
  for (const pr of await api('pulls?state=open&base=main&per_page=100')) {
    if (pr.user.login !== 'dependabot[bot]') continue;
    const age = now - Date.parse(pr.created_at);
    const reasons = [];
    if (!pr.head.ref.startsWith('dependabot/npm_and_yarn/')) reasons.push('manual review');
    else if (
      pr.head.repo?.full_name === repo &&
      pr.base.sha === (await api('commits/' + pr.head.sha)).parents[0]?.sha &&
      !(await routineManifests(api, pr.head.sha))
    )
      reasons.push('major or other non-routine npm change');
    const { workflow_runs: runs } = await api(
      'actions/workflows/ci.yml/runs?event=pull_request&branch=' +
        encodeURIComponent(pr.head.ref) +
        '&per_page=5'
    );
    const latest = runs[0];
    if (
      latest?.head_sha === pr.head.sha &&
      failed(latest) &&
      (failed(runs[1]) || latest.run_attempt > 1)
    )
      reasons.push('repeated CI failures');
    if (age >= 7 * day)
      reasons.push(paused ? 'open a week while merges paused' : 'blocked for at least a week');
    if (reasons.length) lines.push('#' + pr.number + ' — ' + reasons.join(', '));
  }
  return lines.sort();
}

// Only manage issues created by this workflow's bot. Re-read before retrying a lost POST.
export async function sync(api, issues, owner, key, detail, stamp) {
  const prefix = '<!-- spelling-ops:' + key + ' ';
  const issue = issues.find(
    (i) => !i.pull_request && i.user.login === 'github-actions[bot]' && i.body?.startsWith(prefix)
  );
  const open = issue?.state === 'open';
  const previous = Number(issue?.body.slice(prefix.length).split(' ')[0] ?? 0);
  if (stamp < previous || (!detail && !open) || (!open && stamp === previous)) return;
  const content = detail
    ? '@' + owner + '\n\n' + detail
    : 'Recovered. The latest check passed or the outstanding work cleared.\n\n' +
      issue.body.split('\n').slice(2).join('\n');
  if (open && detail && issue.body.endsWith('\n' + content)) return;
  const body = prefix + stamp + ' -->\n' + content;
  // Keep the first failed probe link during an ongoing outage on the same revision.
  if (open && key === 'health' && detail && issue.body.includes(detail.split('\n')[0])) return;
  if (!issue || (!open && key !== 'digest'))
    await api('issues', 'POST', { title: topics[key], body });
  else await api('issues/' + issue.number, 'PATCH', { state: detail ? 'open' : 'closed', body });
}

async function listIssues(api) {
  const issues = [];
  for (let page = 1; ; page++) {
    const batch = await api(
      'issues?state=all&creator=github-actions%5Bbot%5D&per_page=100&page=' + page
    );
    issues.push(...batch);
    if (batch.length < 100) return issues;
  }
}

export async function snapshot(api, repo, file) {
  const { workflow_runs: runs } = await api(
    'actions/workflows/' + file + '.yml/runs?branch=main&per_page=30'
  );
  const run = runs.find(
    (r) =>
      r.head_repository?.full_name === repo &&
      r.head_branch === 'main' &&
      (file === 'ci'
        ? productionEvents.includes(r.event)
        : file === 'release'
          ? r.event === 'workflow_dispatch'
          : ['workflow_dispatch', 'schedule', 'workflow_run'].includes(r.event)) &&
      !['skipped', 'cancelled'].includes(r.conclusion)
  );
  if (!run || run.status !== 'completed' || !gitSha.test(run.head_sha)) return;
  const { jobs } = await api(
    'actions/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs?per_page=100'
  );
  const steps = jobs.flatMap((j) => j.steps ?? []);
  return { ...run, jobs, steps, stamp: Date.parse(run.updated_at) };
}

const instructions = {
  ci: 'Publication did not start. Fix the failing checks and rerun CI on current main.',
  release:
    'Production may already have changed. Inspect the active Worker, binding and draft metadata before retrying CI on main.',
  restore:
    'Stop practice. Check D1 and active code before retrying. Repeating a rewind can lose writes.',
  health:
    'The app may be unavailable. Check Access and monitor credentials, then the live Worker and D1. Run Production availability again.',
  automation:
    'Inspect the merger and permissions. Pause automatic merges if necessary and retry on main.',
  dispatch: 'Check the merge and run CI manually on current main to resume publication.',
};

export async function reconcile(api, env, now = Date.now()) {
  const repo = env.GITHUB_REPOSITORY;
  const owner = env.MENTIONS;
  if (!/^[a-z0-9-]{1,39}$/i.test(owner)) throw new Error('Invalid notification owner.');
  const issues = await listIssues(api);
  const outstanding = new Set(
    issues
      .filter(
        (i) => i.state === 'open' && !i.pull_request && i.user.login === 'github-actions[bot]'
      )
      .map((i) => i.body?.match(/^<!-- spelling-ops:(\w+) /)?.[1])
  );
  const update = async (key, detail, stamp) => {
    await sync(api, issues, owner, key, detail, stamp);
    if (detail) outstanding.add(key);
    else outstanding.delete(key);
  };
  const root = 'https://github.com/' + repo;
  const main = (await api('git/ref/heads/main')).object.sha;
  const ci = await snapshot(api, repo, 'ci');
  let releases;
  let successful;
  async function report(key, run, stage, sha = run.head_sha, stamp = run.stamp) {
    if (!stage) return update(key, null, stamp);
    releases ??= await api('releases?per_page=30').catch(() => []);
    successful ??= await api(
      'actions/workflows/ci.yml/runs?branch=main&status=success&per_page=100'
    )
      .then(
        ({ workflow_runs }) =>
          new Set(
            workflow_runs
              .filter(
                (r) => productionEvents.includes(r.event) && r.head_repository?.full_name === repo
              )
              .map((r) => r.head_sha)
          )
      )
      .catch(() => new Set());
    const good = releases.find(
      (r) =>
        !r.draft &&
        /^prod-[a-f0-9]{40}$/.test(r.tag_name) &&
        successful.has(r.tag_name.slice(5)) &&
        (key === 'ci' ||
          key === 'automation' ||
          key === 'dispatch' ||
          r.tag_name !== 'prod-' + sha) &&
        r.assets.some((a) => a.name === 'production.json') &&
        Date.parse(r.published_at) < Date.parse(run.created_at)
    );
    const tag = good
      ? '[' + good.tag_name + '](' + root + '/releases/tag/' + good.tag_name + ')'
      : 'unknown';
    return update(
      key,
      [
        'Stage **' + stage + '** · revision `' + sha + '`',
        '[Workflow attempt](' +
          root +
          '/actions/runs/' +
          run.id +
          '/attempts/' +
          run.run_attempt +
          ')',
        'Last CI-confirmed release before this run (verify before use) ' + tag,
        instructions[key] +
          ' [Recovery runbook](' +
          root +
          '/blob/main/docs/cloudflare-hosting.md#restore-a-production-release)',
      ].join('\n\n'),
      stamp
    );
  }

  const checks = [];
  function live(run) {
    const step = run.steps.find((s) => s.name === 'Check live production');
    if (step && (failed(step) || step.conclusion === 'success'))
      checks.push({ run, step, time: Date.parse(step.completed_at) || run.stamp });
    return step;
  }
  function stopped(run) {
    const marker = run.steps.find(
      (s) =>
        failed(s) &&
        /^Release stopped during (release metadata|deployment|deployment verification|D1 bookmark|database rewind|Worker restore)$/.test(
          s.name
        )
    );
    return marker?.name ?? 'release job';
  }
  if (ci?.head_sha === main) {
    const smoke = live(ci);
    const publish = ci.steps.find((s) => s.name === 'Publish or restore the release');
    const job = ci.jobs.find((j) => failed(j) && j.name.startsWith('Publish production release'));
    const preflight = ci.jobs.find(
      (j) => failed(j) && ['Project checks', 'Browser tests'].includes(j.name)
    );
    if (failed(ci) && !job && (!publish || publish.conclusion === 'skipped'))
      await report('ci', ci, preflight?.name ?? 'main CI');
    if (publish?.conclusion === 'success') await report('dispatch', ci, null);
    if ((publish && publish.conclusion !== 'skipped') || job) {
      await report('ci', ci, null);
      if (failed(ci) && !failed(smoke)) await report('release', ci, stopped(ci));
      else if (publish?.conclusion === 'success') await report('release', ci, null);
    }
  }
  const restore = await snapshot(api, repo, 'release');
  if (restore) {
    const smoke = live(restore);
    if (failed(restore) && !failed(smoke)) await report('restore', restore, stopped(restore));
    else if (
      restore.steps.some(
        (s) => s.name === 'Publish or restore the release' && s.conclusion === 'success'
      )
    )
      await report('restore', restore, null);
  }
  const probe = await snapshot(api, repo, 'availability');
  if (probe && !live(probe) && failed(probe))
    checks.push({ run: probe, step: probe, time: probe.stamp });
  const last = checks.sort((a, b) => b.time - a.time)[0];
  if (last)
    await report(
      'health',
      last.run,
      failed(last.step) ? 'production smoke check' : null,
      last.run.head_sha,
      last.time
    );

  const bot = await snapshot(api, repo, 'dependabot');
  if (bot) {
    const confirm = bot.steps.find((s) => /^Confirm production CI for [a-f0-9]{40}$/.test(s.name));
    const merged = confirm?.name.slice(-40);
    if (merged === main && failed(confirm) && ci?.head_sha !== main)
      await report('dispatch', bot, 'production CI dispatch', merged);
    if (failed(bot) && !failed(confirm))
      await report('automation', bot, 'merge and dispatch', merged ?? bot.head_sha);
    else if (bot.conclusion === 'success' && bot.jobs.some((j) => j.conclusion === 'success'))
      await report('automation', bot, null);
  }
  if (env.GITHUB_EVENT_NAME !== 'workflow_run') {
    const lines = await maintenance(api, now, env.PAUSED === 'true', repo);
    if (outstanding.has('automation') || outstanding.has('dispatch'))
      lines.push('Inspect [dependency automation](' + root + '/actions/workflows/dependabot.yml).');
    await update('digest', lines.join('\n'), now);
  }
}

if (import.meta.main) {
  const env = process.env;
  const api = async (path, method = 'GET', body) => {
    const res = await fetch('https://api.github.com/repos/' + env.GITHUB_REPOSITORY + '/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + env.GH_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error('GitHub API status ' + res.status);
    return res.json();
  };
  await reconcile(api, env);
}
