# Spelling Flashcards

Two parents can take turns practising spelling with the same child. The shared Worker saves the Word list, review schedule, and Attempts in a SQLite-backed Durable Object. At the shared launch, both parents start with the same empty practice. Existing browser-local practice stays in IndexedDB.

## Setup

Use a shell on macOS, Linux, or WSL. Install [asdf](https://asdf-vm.com/guide/getting-started.html), put its shims on `PATH`, and add the Node.js plugin once per machine.

```sh
asdf plugin add nodejs https://github.com/asdf-vm/asdf-nodejs.git
./bin/setup
```

`./bin/setup` installs the Node.js version from `.tool-versions`, installs dependencies from the npm lockfile, and downloads the Playwright browsers. Run it again after a Node.js or Playwright version update. If Playwright reports missing system libraries on Linux or WSL, install them with `npm exec --no -- playwright install-deps chromium webkit`. That command may ask for `sudo`.

Run `npm run dev:shared` and open the local URL it prints to use the shared app with a local test identity and persistent local SQLite storage. Run `npm run dev` to work on the legacy IndexedDB app. For testing on a phone over Wi-Fi with Windows and WSL, see the [phone preview guide](.agents/skills/dev-server/SKILL.md).

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the legacy app with Vite and live reload. |
| `npm run format` | Format the TypeScript, CSS, and JSON files covered by Biome. |
| `npm run dev:shared` | Build and run shared practice with local authentication and persistent local storage. |
| `npm run check` | Check formatting, lint, type-check, and build the static app in `dist/`. |
| `npm test` | Run the legacy browser checks in Chromium and WebKit with mobile emulation. |
| `npm run build:shared-preview` | Build the shared Worker and assets in `.cloudflare/output/v1/`. |
| `npm run test:shared` | Run the browser checks against the shared preview build and disposable local storage. Build the preview first. |
| `npm run test:hosting` | Verify checked artifacts, preview publication and cleanup, checked production publishing, and maintainer recovery requests. |
| `npm test -- tests/practice.spec.ts --project='Mobile Safari'` | Run one test file in one browser project. |
| `npm test -- --ui` | Explore and rerun tests in the Playwright UI. |

The local shared preview and its browser tests use synthetic assertions signed by a key generated at startup. A hosted build takes `ACCESS_ISSUER` and `ACCESS_AUDIENCE` from the intended Cloudflare Access application.

### Pre-commit checks

`./bin/setup` enables the [Git pre-commit hook](.githooks/pre-commit) when the clone has no existing hooks. The hook checks formatting and lint against the staged snapshot. If formatting fails, run `npm run format`, review the changes, and stage the intended fixes. Type-checking, the build, and browser tests run in CI.

## Pull requests

Open a PR from a feature branch. GitHub Actions runs the same checks and browser suite on PRs and pushes to `main`. The required Project checks job also reviews dependency changes on PRs and blocks newly introduced known vulnerabilities in runtime and development dependencies. The maintainer reviews the diff and decides when to squash-merge. See [agent instructions](AGENTS.md) for the handoff.

GitHub runs CodeQL separately from the CI workflow. Pin each action used in repository workflows to a full commit SHA and include its release tag in a comment for review.

Dependabot opens weekly npm and GitHub Actions update PRs. Routine releases have a seven-day cooldown, and npm applies the same minimum release age when resolving dependency changes. Clean installs use the committed lockfile. For a maintainer-approved urgent npm fix, pass `--min-release-age-exclude=package-name` to the npm install command for the affected package. Review the resulting lockfile diff and run CI as usual.

## Project map

| File | Responsibility |
| --- | --- |
| [`src/shared-app.ts`](src/shared-app.ts) | Render the shared practice screens and handle user actions. |
| [`src/legacy-app.ts`](src/legacy-app.ts) | Render the browser-local app. |
| [`src/practice.ts`](src/practice.ts) | Word lists, sessions, attempts, and review scheduling. |
| [`src/progress.ts`](src/progress.ts) | Weekly review accuracy. |
| [`src/shared-practice.ts`](src/shared-practice.ts) | Read shared practice and submit revision-checked actions. |
| [`worker/shared-practice.ts`](worker/shared-practice.ts) | Apply shared practice changes in SQLite and serve bounded reads. |
| [`src/storage.ts`](src/storage.ts) | Read and save legacy browser-local practice in IndexedDB. |

See the [glossary](GLOSSARY.md) for product terms, the [shared SQLite storage decision](docs/adr/0002-share-practice-in-a-sqlite-durable-object.md) for the persistence design, the [continuous practice decision](docs/adr/0003-continuous-shared-practice.md), and the [private Cloudflare hosting runbook](docs/cloudflare-hosting.md) for setup, verification, and recovery.
