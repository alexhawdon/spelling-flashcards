# Spelling Flashcards

Two parents can take turns practising spelling with the same child. Practice always shows the next word. The Word list follows review order and shows Mastery based on FSRS stability. One Cloudflare Worker protects and serves the app, backed by Cloudflare D1.

## Setup

Install [asdf](https://asdf-vm.com/guide/getting-started.html), put its shims on `PATH`, and add the Node.js plugin once per machine.

```sh
asdf plugin add nodejs https://github.com/asdf-vm/asdf-nodejs.git
./bin/setup
```

`./bin/setup` installs the Node.js version from `.tool-versions`, dependencies from the lockfile, and Playwright browsers. Run it again after a Node.js or Playwright version update. If Playwright reports missing system libraries, run `npm exec --no -- playwright install-deps chromium webkit`.

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | Build and run the app at `http://127.0.0.1:4174/` with a local test identity and persistent local D1 storage. |
| `npm run format` | Format the files covered by Biome. |
| `npm run check` | Check formatting, lint and types, then build the shared Worker and assets. |
| `npm test` | Build and run the browser suite in Chromium and WebKit with mobile emulation. |
| `npm run test:hosting` | Verify build artifacts, preview publishing, and release recovery orchestration. |

For phone testing over WSL, see the [dev server guide](.agents/skills/dev-server/SKILL.md). The local app and tests use synthetic Access assertions signed by a key generated at startup. Hosted builds use the issuer and audience from their Cloudflare Access application.

## Pull requests

Open a PR from a feature branch. GitHub Actions runs project checks, hosting tests, and the browser suite. The maintainer reviews the diff and decides when to merge. See [agent instructions](AGENTS.md) for the handoff.

GitHub runs CodeQL separately from CI. Pin each action in repository workflows to a full commit SHA and include the release tag in a comment for review. Dependabot opens weekly npm and GitHub Actions update PRs. Routine releases have a seven-day cooldown, and npm applies the same minimum release age for new dependency resolutions.

## Project map

| File | Responsibility |
| --- | --- |
| [`src/main.ts`](src/main.ts) | Render the Word list and Practice and handle user actions. |
| [`src/practice.ts`](src/practice.ts) | FSRS scheduling and Mastery categories. |
| [`worker/shared-practice.ts`](worker/shared-practice.ts) | Choose prompts and save each card and attempt together in D1. |
| [`.github/scripts/release-data.mjs`](.github/scripts/release-data.mjs) | Initialize D1 and capture or restore release bookmarks. |

See the [glossary](GLOSSARY.md) for product terms, the [D1 decision](docs/adr/0005-d1.md) for storage and releases, and the [Cloudflare hosting runbook](docs/cloudflare-hosting.md) for deployment and recovery.
