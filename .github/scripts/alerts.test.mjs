import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reconcile, sync, maintenance } from './alerts.mjs';
import { confirmDispatch } from './dependabot.mjs';
import manifest from '../../package.json' with { type: 'json' };
import lock from '../../package-lock.json' with { type: 'json' };

const main = 'a'.repeat(40);
const older = 'b'.repeat(40);
const repo = 'owner/project';
const env = { GITHUB_REPOSITORY: repo, MENTIONS: 'alexhawdon', GITHUB_EVENT_NAME: 'workflow_run' };
const publish = 'Publish or restore the release';
const smoke = 'Check live production';
const step = (name, conclusion = 'failure') => ({ name, conclusion });
const date = (i) => new Date(1700000000000 + i * 1000).toISOString();

function github() {
  const issues = [],
    writes = [],
    runs = {},
    jobs = {};
  let lost = false;
  function run(file, id, conclusion, steps = [], name = 'Project checks') {
    const event = {
      ci: 'push',
      release: 'workflow_dispatch',
      availability: 'schedule',
      dependabot: 'workflow_run',
    }[file];
    const record = {
      id,
      head_branch: 'main',
      head_repository: { full_name: repo },
      event,
      head_sha: main,
      created_at: date(id - 1),
      updated_at: date(id),
      status: 'completed',
      conclusion,
      run_attempt: 1,
    };
    (runs[file] ??= []).unshift(record);
    jobs[id] = [{ conclusion, name, steps }];
    return record;
  }
  async function api(path, method, body) {
    if (method) {
      writes.push(method);
      if (method === 'POST')
        issues.unshift({
          ...body,
          user: { login: 'github-actions[bot]' },
          state: 'open',
          number: issues.length + 1,
        });
      else
        Object.assign(
          issues.find((i) => path === 'issues/' + i.number),
          body
        );
      if (lost) {
        lost = false;
        throw new Error('lost response');
      }
      return;
    }
    if (path.startsWith('issues?')) return structuredClone(issues);
    if (path === 'git/ref/heads/main') return { object: { sha: main } };
    if (path.startsWith('releases?'))
      return [
        { tag_name: 'prod-' + older, assets: [{ name: 'production.json' }], published_at: date(0) },
      ];
    if (path.includes('status=success'))
      return {
        workflow_runs: [{ event: 'push', head_sha: older, head_repository: { full_name: repo } }],
      };
    if (path.startsWith('actions/workflows/'))
      return { workflow_runs: runs[path.split('/')[2].split('.')[0]] ?? [] };
    if (path.startsWith('actions/runs/')) return { jobs: jobs[path.split('/')[2]] };
    if (path.startsWith('pulls?')) return [];
    assert.fail(path);
  }
  return {
    issues,
    writes,
    run,
    lose: () => {
      lost = true;
    },
    check: (event = 'workflow_run') => reconcile(api, { ...env, GITHUB_EVENT_NAME: event }),
  };
}

test('re-read current state on delayed events, retry lost delivery and close only on recovery', async () => {
  const g = github();
  g.run('ci', 2, 'failure').head_sha = older;
  g.run('ci', 3, 'failure').event = 'pull_request';
  await g.check('schedule');
  assert.deepEqual(g.writes, []);
  g.run('ci', 4, 'failure');
  g.lose();
  await assert.rejects(g.check(), /lost response/);
  await g.check();
  assert.deepEqual(g.writes, ['POST']);
  assert.match(g.issues[0].body, /@alexhawdon/);
  assert.ok(g.issues[0].body.includes('prod-' + older));
  g.run('ci', 5, 'failure', [], 'Browser tests');
  await g.check();
  assert.match(g.issues[0].body, /Browser tests/);
  g.run('ci', 6, 'success', [step(publish, 'skipped')]);
  await g.check();
  assert.equal(g.issues[0].state, 'open');
  g.run('ci', 7, 'success', [step(publish, 'success')]);
  await g.check();
  await g.check();
  assert.equal(g.issues[0].state, 'closed');
  assert.deepEqual(g.writes, ['POST', 'PATCH', 'PATCH']);
});

test('ignore older states, user-authored markers and PRs', async () => {
  const fake = {
    body: '<!-- spelling-ops:ci 12 -->',
    state: 'open',
    user: { login: 'github-actions[bot]' },
  };
  const calls = [];
  const write = async (...args) => calls.push(args);
  await sync(write, [fake], 'owner', 'ci', null, 10);
  assert.equal(calls.length, 0);
  await sync(
    write,
    [
      { ...fake, user: { login: 'other' } },
      { ...fake, pull_request: {} },
    ],
    'owner',
    'ci',
    'failure',
    20
  );
  assert.equal(calls[0][1], 'POST');
});

test('bookmark failure, restore and live checks recover independently', async () => {
  const g = github();
  g.run('ci', 2, 'failure', [step(publish), step('Release stopped during D1 bookmark')]);
  g.run('release', 3, 'failure', [step(publish), step('Release stopped during database rewind')]);
  await g.check();
  assert.match(g.issues[1].body, /D1 bookmark/);
  assert.match(g.issues[0].body, /database rewind/);
  g.run('ci', 4, 'failure', [step(publish, 'success'), step(smoke)]);
  await g.check();
  assert.equal(g.issues[2].state, 'closed');
  assert.match(g.issues[0].body, /smoke check/);
  g.run('availability', 5, 'failure', [step(smoke)]);
  await g.check();
  assert.equal(g.writes.length, 4);
  g.run('availability', 6, 'success', [step(smoke, 'success')]);
  await g.check();
  assert.equal(g.issues[0].state, 'closed');
  assert.equal(g.issues[1].state, 'open');
  g.run('release', 7, 'success', [step(publish, 'success')]);
  await g.check();
  assert.ok(g.issues.every((i) => i.state === 'closed'));
});

test('missing dispatch stays actionable across a successful no-op merger', async () => {
  const api = async (path) =>
    path.startsWith('git/') ? { object: { sha: main } } : { workflow_runs: [{ head_sha: older }] };
  await assert.rejects(
    confirmDispatch(api, main, async () => {}),
    /No production CI/
  );
  await confirmDispatch(async () => ({ workflow_runs: [{ head_sha: main }] }), main);
  const g = github();
  g.run('dependabot', 2, 'failure', [step('Confirm production CI for ' + main)]).head_sha = older;
  await g.check();
  g.run('dependabot', 3, 'success');
  await g.check();
  assert.equal(g.issues[0].state, 'open');
  g.run('ci', 4, 'success', [step(publish, 'success')]);
  await g.check();
  assert.equal(g.issues[0].state, 'closed');
});

test('digest uses merge policy, repeated failures and age, ignoring healthy updates and PR text', async () => {
  const pr = {
    user: { login: 'dependabot[bot]' },
    number: 9,
    created_at: date(0),
    head: { ref: 'dependabot/npm_and_yarn/x', sha: main, repo: { full_name: repo } },
    base: { sha: older },
    title: '@private',
  };
  const next = structuredClone(lock);
  const pkg = structuredClone(manifest);
  const runs = [];
  const api = async (path) => {
    if (path.startsWith('pulls?')) return [pr];
    if (path.startsWith('commits/')) return { parents: [{ sha: older }] };
    if (path.startsWith('contents/'))
      return {
        content: Buffer.from(JSON.stringify(path.includes('-lock') ? next : pkg)).toString(
          'base64'
        ),
      };
    return { workflow_runs: runs };
  };
  const digest = async (seconds = 1) => maintenance(api, Date.parse(date(seconds)), false, repo);
  const [major, minor] = pkg.dependencies.jose.split('.').map(Number);
  next.packages['node_modules/jose'].version = pkg.dependencies.jose =
    major + '.' + (minor + 1) + '.0';
  assert.deepEqual(await digest(), []);
  assert.match((await digest(604801))[0], /blocked/);
  runs.push({ head_sha: main, conclusion: 'failure', run_attempt: 2 });
  assert.match((await digest())[0], /repeated/);
  runs.length = 0;
  next.packages['node_modules/jose'].version = pkg.dependencies.jose = major + 1 + '.0.0';
  assert.match((await digest())[0], /major/);
  pr.head.ref = 'dependabot/github_actions/x';
  assert.deepEqual(await digest(), ['#9 — manual review']);
});

test('one digest tracks automation failures and closes silently after a successful retry', async () => {
  const g = github();
  g.run('dependabot', 2, 'failure', [step('Merge and dispatch')]);
  await g.check('schedule');
  await g.check('schedule');
  assert.equal(g.issues.length, 2);
  assert.equal(g.issues[0].title, 'Dependency maintenance');
  g.run('dependabot', 3, 'success', [step('Merge and dispatch', 'success')]);
  await g.check('schedule');
  await g.check('schedule');
  assert.ok(g.issues.every((issue) => issue.state === 'closed'));
  assert.deepEqual(g.writes, ['POST', 'POST', 'PATCH', 'PATCH']);
});
