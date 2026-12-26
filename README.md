# Spelling Flashcards

Two parents can take turns practising spelling with the same child. Practice always shows the next word. The Word list follows review order and shows Mastery based on FSRS stability. One Cloudflare Worker protects and serves the app, backed by Cloudflare D1.

## Setup

Install [asdf](https://asdf-vm.com/guide/getting-started.html), put its shims on `PATH`, and add the Node.js plugin once per machine.

```sh
asdf plugin add nodejs https://github.com/asdf-vm/asdf-nodejs.git
./bin/setup
```

`./bin/setup` installs the Node.js version from `.tool-versions`, dependencies from the lockfile, and Playwright browsers. Run it again after a Node.js or Playwright version update. If Playwright reports missing system libraries, run `npm exec --no -- playwright install-deps chromium webkit`.

Setup enables the versioned Git hooks in `.githooks/` unless you already use other hooks. Pre-commit runs `npm run check` on the staged files. Pre-push runs `npm run verify` for each outgoing branch tip. Both use an isolated checkout and the installed dependencies, so unstaged edits stay out of the checks. If you manage your own hooks, call the corresponding project hooks and forward Git's standard input to pre-push.

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | Build and run the app at `http://127.0.0.1:4174/` with a local test identity and persistent local D1 storage. |
| `npm run format` | Format the files covered by Biome. |
| `npm run check` | Check formatting, lint and types, run hosting tests, then build and validate the preview Worker and static assets using local Access placeholders. |
| `npm run verify` | Run `npm run check`, then run the browser suite against the same build. |
| `npm test` | Build and run the browser suite in Chromium and WebKit with mobile emulation. |
| `npm run test:hosting` | Verify build artifacts, preview publishing, and release recovery orchestration. |

For phone testing over WSL, see the [dev server guide](.agents/skills/dev-server/SKILL.md). The local app and tests use synthetic Access assertions signed by a key generated at startup. Hosted builds use the issuer and audience from their Cloudflare Access application.

## Pull requests

Open a PR from a feature branch. GitHub Actions runs project checks, hosting tests, and the browser suite. The maintainer reviews the diff and decides when to merge. See [agent instructions](AGENTS.md) for the handoff.

GitHub runs CodeQL separately from CI. Pin each action in repository workflows to a full commit SHA and include the release tag in a comment for review. Dependabot checks weekly with a seven-day cooldown for routine updates. npm applies the same minimum release age to new resolutions.

### Automated dependency updates

The [merge workflow](.github/workflows/dependabot.yml) checks Dependabot npm PRs after successful CI and retries daily. It can squash one eligible PR per run. The usual production checks, release and rollback process apply. Set the repository Actions variable `PAUSE_DEPENDABOT_MERGES` to `true` to pause new automatic merges, including during [release recovery](docs/cloudflare-hosting.md#restore-a-production-release).

- A PR must contain one verified Dependabot commit directly on current `main`, change only the npm manifest and lockfile or just the lockfile, pass CI and satisfy branch rules. The merge job reads proposed files through GitHub without installing or running PR code.
- Every changed direct dependency must move forward within a stable major version of 1 or higher. The policy checks resolved versions in the lockfile. Transitive changes can accompany a direct update. Transitive-only updates, major jumps, prerelease transitions, GitHub Actions and changes to scripts or dependency membership need review.
- Dependabot groups Cloudflare, runtime and tooling updates separately. Check the CLI, Vite plugin and Miniflare together when reviewing Cloudflare upgrades. CI installs the browsers selected by the locked Playwright version.
- The merge job sends a `dependabot-merged` repository dispatch for the merged SHA because [workflow token pushes do not start push workflows](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow). If dispatch fails after a merge, run **CI** on current `main` to resume publication.

## Project map

| File | Responsibility |
| --- | --- |
| [`src/main.ts`](src/main.ts) | Render the Word list and Practice and handle user actions. |
| [`src/practice.ts`](src/practice.ts) | FSRS scheduling and Mastery categories. |
| [`worker/shared-practice.ts`](worker/shared-practice.ts) | Choose prompts and save each card and attempt together in D1. |
| [`.github/scripts/release-data.mjs`](.github/scripts/release-data.mjs) | Initialize D1 and capture or restore release bookmarks. |

See the [glossary](GLOSSARY.md) for product terms, the [D1 decision](docs/adr/0005-d1.md) for storage and releases, and the [Cloudflare hosting runbook](docs/cloudflare-hosting.md) for deployment and recovery.

See [production monitoring](docs/cloudflare-hosting.md#production-monitoring) for GitHub incident issues, the weekly maintenance digest, pause switches and one-time setup of private read-only smoke checks.
