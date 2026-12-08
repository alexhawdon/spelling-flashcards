# Private Cloudflare hosting

Spelling Flashcards uses Workers Static Assets and Cloudflare Access on the Free plans. The legacy production deployment stores practice in IndexedDB. The shared Worker uses a SQLite Durable Object on the same production address. Use synthetic Words in previews and in the disposable rehearsal.

## Bootstrap the account

1. In **Workers & Pages**, initialize the account's `workers.dev` subdomain. Keep this name stable because changing it creates a new browser origin. Enable **Cloudflare One** on the Free plan. [Workers subdomain](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) · [Zero Trust setup](https://developers.cloudflare.com/learning-paths/clientless-access/initial-setup/create-zero-trust-org/)
2. After [project setup](../README.md#setup), sign in to the pinned CLI with the account owner and select this account. From the repository root, create both Workers using only a disposable placeholder. The bootstrap modes disable both primary and preview URLs. Check the two Workers' **Domains** tabs for those settings and for the absence of custom domains and routes.

   ```sh
   npm exec --no -- cf auth login
   placeholder=$(mktemp -d)
   printf '%s\n' 'Spelling Flashcards access check' > "$placeholder/index.html"
   cp "$placeholder/index.html" "$placeholder/access-check.txt"
   npm exec --no -- cf deploy "$placeholder" --mode bootstrap
   npm exec --no -- cf deploy "$placeholder" --mode bootstrap-preview
   ```

3. In **Zero Trust**, enable **One-time PIN** as a login method. Set the **global session** to **1 month**. Create one reusable **Allow** policy with **Include → Emails** and the two complete parent email addresses. Have the policy inherit the application session duration. Keep the addresses in Cloudflare. [Email PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/) · [Access policies](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/) · [Session management](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)
4. On each Worker's **Access** tab, select **Protect this Worker behind Access**, choose **All traffic**, attach the reusable policy, and apply it. In both resulting Access applications, select **One-time PIN** as the only login method and set **Application session duration** to **1 month**. Confirm the Worker-level applications are active before changing any hostname switches. [Protect one Worker](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#protect-one-worker)
5. In **Domains → Worker URL**, enable the primary URL for `spelling-flashcards` and Preview URLs for `spelling-flashcards-preview`. Leave production Preview URLs and the preview Worker's primary URL disabled. [Preview host configuration](https://developers.cloudflare.com/workers/previews/custom-domains/#enable-workersdev-preview-urls)
6. Publish a disposable preview using the placeholder. Test the production hostname, the stable preview hostname and the deployment hostname printed by the CLI. For each, request `/` and `/access-check.txt` in a signed-out browser and confirm Access intercepts the request. Complete a login with an allowed address and check that an unlisted address cannot reach either file. Confirm the preview Worker's primary hostname serves no placeholder. Disable any unexpected route before continuing. Delete the disposable preview after the checks.

   ```sh
   npm exec --no -- cf previews deploy "$placeholder" --preview-name access-check
   npm exec --no -- cf previews delete access-check --worker spelling-flashcards-preview
   ```

## Publish the first legacy build

After the production placeholder passes its Access checks, you can publish production manually while the deployment workflow awaits review. Choose a reviewed CI run with successful **Project checks** and **Browser tests**. Use the full Git SHA from its `vite-dist-<sha>` artifact name, which identifies the checked build. From the repository root, fill in the run ID and SHA.

```sh
run_id='CI run ID'
revision='full SHA from the artifact name'
site=$(mktemp -d)
gh run download "$run_id" --name "vite-dist-$revision" --dir "$site"
npm exec --no -- cf deploy "$site" --tag "$revision"
```

Record the Git SHA and the Cloudflare version printed by the CLI, then verify the active deployment and repeat the Access checks against the app and a real static asset.

## Connect GitHub Actions

1. Add the **repository variable** `CLOUDFLARE_ACCOUNT_ID` in **Settings → Secrets and variables → Actions**. Create two environments named `cloudflare-production` and `cloudflare-preview`. For each, choose **Selected branches and tags**, add the branch `main`, and leave tags unselected. [GitHub deployment environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
2. In Cloudflare, open **Manage Account → Account API Tokens** and create two account-owned tokens with **Individual Workers** scope. Grant the production token **Editor** on `spelling-flashcards`. Grant the preview token **Editor** on `spelling-flashcards-preview` for publishing and deleting named Previews. In GitHub, add each token directly as an **environment secret** named `CLOUDFLARE_API_TOKEN` in its matching environment. [Per-Worker roles and tokens](https://developers.cloudflare.com/workers/authorization/workers/)
3. Under **Settings → Actions → Policies**, scope an active event policy to `.github/workflows/cloudflare-previews.yml` and allow `workflow_run`, `workflow_dispatch`, `pull_request_target`, and `schedule`. GitHub blocks `pull_request_target` by default on public repositories. The cleanup handler uses the exception to run trusted code from `main` when a PR targeting `main` closes, even if it has conflicts. [GitHub event policies](https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution#restrict-events)
4. Finish the [shared production bootstrap](#bootstrap-shared-production) before starting automated shared releases. After the first shared publish, check that **Project checks**, **Browser tests**, and **Publish production** pass. The publish job records the full Git SHA and Cloudflare version ID, and Cloudflare records the Git SHA as the version tag.

## Verify the rollout

- Visit production on both parents' devices, sign in with their approved addresses, and add a Word, complete a Session, and check progress. Confirm practice persists when revisiting the address in the same browser. Confirm the global and application sessions are both set to one month.
- Take a real static asset path from the signed-in page's network panel. Repeat the signed-out and unlisted-address checks against the page and that asset in production and on both kinds of PR preview URL. Test the disabled primary URL of the preview Worker and confirm production Version URLs remain disabled.
- Open two same-repository PRs targeting `main`. Check that each gets one preview comment and that the URLs have independent IndexedDB data in the same browser. Push an update to one PR and check its stable URL and updated comment SHA against CI's actual checkout. The stable URL, deployment ID, and individual deployment URLs are in the preview job summary. Save the deployment URLs from each publish so you can check teardown of older deployments too. Check a fork and a Dependabot PR for ordinary CI with no hosted preview. Close one test PR without merging and merge the other. Confirm that both stable URLs and the saved deployment URLs have stopped serving app content, including in an already signed-in browser.
- Compare the active production version and SHA against the checked merge. Confirm a failed check leaves the previous version active. After a newer successful release, rerun an older `main` workflow whose artifact is still available and confirm its publish job skips the stale SHA. Once two good app releases exist, follow the rollback exercise below.

## Retry cleanup or recover a release

The daily run at 03:23 UTC catches closed PRs whose close event missed cleanup, including PRs retargeted away from `main`. To retry a specific cleanup immediately, open **Actions → Cloudflare previews → Run workflow**, select `main`, and enter the closed PR number. The job checks current PR state and deletes only `pr-<number>` and its deployments. An already absent Preview is a successful retry. Check the saved stable and deployment URLs and confirm another PR's preview still works.

If preview publish fails after Cloudflare creates a deployment, check the named Preview under **Workers & Pages → spelling-flashcards-preview** and fix the workflow error. For an open PR, rerun CI for its current head to republish and update the comment. For a closed PR, run cleanup from `main`.

If a publish fails, open **Workers & Pages → spelling-flashcards → Deployments** before retrying. Read the version receiving traffic in the latest deployment and open its version details to find the Git SHA tag. Compare the tag with the full commit SHA for the Actions run and check the version ID against the publish job summary if available. If the run's SHA is active at 100%, the release went live.

If the run's SHA is absent from the active deployment and is still the head of `main`, resolve the error and rerun the failed jobs. If the seven-day artifact retention period has passed, rerun all jobs so GitHub rebuilds and tests the artifact before publishing it.

### Roll back a legacy release

1. In **Deployments**, record the active version ID and Git SHA. Find a previously verified app release by its version ID and SHA. Open that version's menu and select **Rollback**. [Dashboard rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/#via-the-cloudflare-dashboard)
2. Confirm the new deployment sends 100% of traffic to the selected version and that its Git SHA matches the intended release. In a signed-out browser, request the production page and a static asset from that release. Confirm both redirect to Access. Sign in with an approved address and reload the app from the stable production URL.
3. For a rollout exercise, restore the release you recorded in step 1 and repeat the version and Access checks. Record both version IDs and Git SHAs, the Actions run URL, and the page and asset check results in the handoff. For a live regression, land a fix or revert through a PR and verify the corrected release on `main`.

## Configure production checkpoints

Provision these resources as the account owner before deploying a shared production build.

1. Create a private Workers KV namespace for production checkpoint records and note its namespace ID. Give the production Worker the KV binding through the build. Keep direct KV access with the maintainer. The GitHub publisher retains its Individual Workers Editor token on the production Worker.
2. Keep the existing Worker-level parent Access app. Add a self-hosted Access app matching the stable production hostname and the exact path `/api/maintenance/checkpoint`. Use a dedicated Service Auth policy that includes only the checkpoint service token. Record the application's audience and token Client ID. Keep the token secret in the production GitHub environment and in the maintainer's private credential store. [Path matching](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/) · [Service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)
3. Set these repository variables for the checked build. Use the existing Access issuer, production parent audience, and preview audience for the first three entries.

   | Repository variable | Local command setting |
   | --- | --- |
   | `CLOUDFLARE_ACCESS_ISSUER` | `ACCESS_ISSUER` |
   | `CLOUDFLARE_PRODUCTION_ACCESS_AUDIENCE` | `ACCESS_AUDIENCE` |
   | `CLOUDFLARE_PREVIEW_ACCESS_AUDIENCE` | `PREVIEW_AUDIENCE` |
   | `CLOUDFLARE_PRODUCTION_CHECKPOINT_AUDIENCE` | `CHECKPOINT_AUDIENCE` |
   | `CLOUDFLARE_PRODUCTION_CHECKPOINT_CLIENT_ID` | `CHECKPOINT_CLIENT_ID` |
   | `CLOUDFLARE_PRODUCTION_CHECKPOINT_KV_ID` | `CHECKPOINT_KV_ID` |

4. In the `cloudflare-production` environment set `CLOUDFLARE_PRODUCTION_WORKER_ORIGIN` to the stable HTTPS Worker origin. Add `CLOUDFLARE_CHECKPOINT_CLIENT_SECRET` as an environment secret. Keep `SHARED_PRACTICE_RELEASES_ENABLED` disabled until the maintainer verifies the empty baseline.

### Bootstrap shared production

Use this procedure once at the scheduled shared launch, when the legacy assets-only Worker is active and the new shared store should be empty. Check that production publishing is disabled and any already queued production publication has finished before deploying.

1. Check out the reviewed full Git SHA with passing project checks and browser tests. Export the six local build settings from the table and use that checkout to build and validate the paused artifact. Copy the whole checked output to an isolated directory for deployment.

   ```sh
   export CF_SEND_TELEMETRY=false
   checkout=$PWD
   revision=$(git rev-parse HEAD)
   npm exec --no -- cf build --mode shared-production-bootstrap
   node .github/scripts/validate-build.mjs . production-bootstrap workspace
   stage=$(mktemp -d)
   mkdir -p "$stage/.cloudflare/output"
   cp -R .cloudflare/output/v1 "$stage/.cloudflare/output/"
   node .github/scripts/validate-build.mjs "$stage" production-bootstrap
   (
     cd "$stage"
     "$checkout/node_modules/.bin/cf" deploy --prebuilt --mode shared-production-bootstrap --no-provision --tag "$revision" --dry-run
   )
   ```

2. Verify the parent and checkpoint Access policies, set the scoped `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and deploy the same isolated artifact with the same command and arguments, omitting `--dry-run`. Confirm the expected Git SHA tag and a single version serving 100% of traffic. Sign in as a parent and warm the shared store with `GET /api/practice`. Its Word list, latest completed Session, and unfinished Session should be empty. Attempt a save and confirm that the server returns HTTP 503 and a subsequent read stays empty.
3. With the account owner's credentials, use `cf durable-objects namespaces list` to find the SQLite `SharedPractice` namespace owned by `spelling-flashcards`. Run `cf durable-objects namespaces objects list --namespace-id "$namespace_id"` and confirm the identity of the sole practice object. Allow the list to catch up after the first read. Save the object ID as the `CLOUDFLARE_PRODUCTION_PRACTICE_OBJECT_ID` environment variable.
4. From the checkout, keep the build settings and supply `CLOUDFLARE_ACCOUNT_ID`, the scoped `CLOUDFLARE_API_TOKEN`, the checkpoint service secret as `CHECKPOINT_CLIENT_SECRET`, the stable production HTTPS origin as `WORKER_ORIGIN`, and the pinned `PRACTICE_OBJECT_ID`. Capture the baseline explicitly.

   ```sh
   node .github/scripts/production.mjs baseline production
   ```

   The command succeeds after the paused Worker verifies the expected version, object identity, and empty store and saves the baseline. Confirm the record privately in KV. A baseline uses the key `checkpoint:baseline:<active-version-id>`.
5. Enable the `SHARED_PRACTICE_RELEASES_ENABLED` repository variable by setting it to `true`, then run CI for the current `main` revision. The routine gate sees the saved baseline, saves a separate checkpoint for that release, and deploys the checked Worker that accepts saves. If the gate encounters a recently cached missing baseline, wait for KV propagation and rerun the current CI run. Verify both parents can reach the same shared store before accepting real practice.

### Inspect a checkpoint independently

The release job holds the `cloudflare-production` concurrency group while checking the whole artifact, confirming the current Git revision, identifying the live version, requesting its checkpoint, and deploying. It stops when the Worker or private KV write cannot be confirmed. Releases record each capture under `checkpoint:release:<run-id>:<run-attempt>:<incoming-sha>:<capture-id>` with a 30-day expiration. Find a key by the release run ID and attempt in the production checkpoint KV namespace. Verify the captured UTC time, object ID, numeric schema version, active version and Git SHA, and incoming release before selecting a recovery point.

The maintainer can read the record using the KV dashboard even when the app is unhealthy. With the account owner's CLI profile, save any CLI output to a private file outside the checkout.

```sh
umask 077
record=$(mktemp)
npm exec --no -- cf kv keys get "$key" --namespace-id "$checkpoint_namespace_id" --text > "$record"
```

### Rehearse the checkpoint gate

Use a disposable Worker named `spelling-flashcards-rehearsal`, with independently scoped publisher and service credentials, its own parent Access application, checkpoint Access application, and private KV namespace. Protect the stable URL and leave Version URLs disabled. Use the build settings above with the rehearsal identifiers, plus `PRODUCTION_AUDIENCE` for the existing production parent application. If production's checkpoint resources exist, set `PRODUCTION_CHECKPOINT_AUDIENCE`, `PRODUCTION_CHECKPOINT_CLIENT_ID`, and `PRODUCTION_CHECKPOINT_KV_ID` so the rehearsal build can reject any reuse. If the production checkpoint resources are still unprovisioned, set `PRODUCTION_CHECKPOINT_UNPROVISIONED=true`.

1. Build, validate, and stage two isolated artifacts from a checked revision of `integration/shared-practice-41`. Use `shared-rehearsal-bootstrap` and `shared-rehearsal` as build modes, then `rehearsal-bootstrap` and `rehearsal` as validator targets. Deploy the paused bootstrap using the first-launch procedure and the disposable Worker name, then pin the object ID in `PRACTICE_OBJECT_ID`.
2. With the rehearsal settings and credentials, exercise the real publish gate. Set `GITHUB_REPOSITORY`, `GITHUB_SHA`, `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`, and `GH_TOKEN` to identify the checked integration revision and allow the GitHub ref check. Pass the regular artifact to the publisher.

   ```sh
   node .github/scripts/production.mjs publish rehearsal "$regular_stage"
   ```

   Before capturing the baseline, this command must fail while the initial version remains active at 100%. Repeat with rejected service authentication. Also confirm parent and preview sign-ins cannot capture a checkpoint.
3. Capture the baseline with the correct rehearsal credential and verify the private record. Publish through the same checked release command and verify the checkpoint record and active Worker version. For the later recovery rehearsal, use synthetic practice, run the publish gate again, and select the resulting checkpoint from private KV.

   ```sh
   node .github/scripts/production.mjs baseline rehearsal
   ```
