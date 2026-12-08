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

## Recover shared production practice

Keep a reviewed schema-neutral recovery artifact available before accepting shared practice. Prepare the compatible read and live artifacts for the selected checkpoint when you plan the restore. The recovery and verification builds export the existing SQLite `SharedPractice` class and use the same `practice` object as a regular release. The recovery build bypasses application schema initialization. The verification build skips migrations and reads only a supported schema. The running object itself refuses saves in both builds, including requests from an older API instance.

### Set up maintainer access and checked artifacts

1. As account owner, add a self-hosted Access application for the exact stable hostname and path `/api/maintenance/recovery`. Apply a Service Auth policy that includes only a new maintainer-held recovery token. Give it a separate audience and service token from the parent, preview, and checkpoint applications. Keep the recovery secret in the maintainer's private credential store. The existing private checkpoint KV namespace holds recovery records as well. [Access path matching](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/)
2. Use the checkpoint build settings above and supply `RECOVERY_AUDIENCE` and `RECOVERY_CLIENT_ID`. For the disposable rehearsal, set `environment=rehearsal`, use the independently scoped rehearsal applications and credentials, and apply the checkpoint isolation settings from [the checkpoint rehearsal](#rehearse-the-checkpoint-gate). If production recovery is already provisioned, include `PRODUCTION_RECOVERY_AUDIENCE` and `PRODUCTION_RECOVERY_CLIENT_ID` so the rehearsal rejects reuse. If it is unprovisioned, set `PRODUCTION_RECOVERY_UNPROVISIONED=true`.
3. From the reviewed recovery checkout, run project, hosting, and browser checks, then build, validate, stage, and dry-run the recovery artifact. Save the isolated artifact with its full Git SHA and check results in the maintainer's private release storage. Use `flavor=recovery-verify` and a checkout of the reviewed compatible code to prepare the verification artifact. Use the same compatible code with `flavor=live` to prepare the artifact that reopens practice. The compatible read and live code must support the checkpoint's schema and this runbook's write generation. If necessary, review a compatible build with the recovery support applied to the older code. The current reader supports schema version 3. An original or return record captured from an unhealthy store can report a null schema version. For that data, use the schema-neutral build through finalization and keep writes paused until a reviewed build can read or repair the snapshot.

   ```sh
   environment=production
   flavor=recovery
   target="$environment-$flavor"
   if [ "$flavor" = live ]; then target="$environment"; fi
   checkout=$PWD
   revision=$(git rev-parse HEAD)
   export CF_SEND_TELEMETRY=false
   npm exec --no -- cf build --mode "shared-$target"
   node .github/scripts/validate-build.mjs . "$target" workspace
   stage=$(mktemp -d)
   mkdir -p "$stage/.cloudflare/output"
   cp -R .cloudflare/output/v1 "$stage/.cloudflare/output/"
   node .github/scripts/validate-build.mjs "$stage" "$target"
   (
     cd "$stage"
     "$checkout/node_modules/.bin/cf" deploy --prebuilt --mode "shared-$target" \
       --no-provision --tag "$revision" --dry-run
   )
   ```

### Freeze publication and select the recovery point

1. Set `SHARED_PRACTICE_RELEASES_ENABLED` to `false` before a production recovery. Inspect the **Publish production** jobs in queued and running main-branch CI runs. Wait for or cancel them and confirm they have stopped before deploying maintenance. Coordinate any other manual publishers and reserve the Worker for this recovery until verification and reopening are complete. For rehearsal, reserve the disposable Worker and hold its manual publisher. The automatic publisher serializes its jobs in `cloudflare-production`. Disabling its gate and draining existing jobs gives maintenance an exclusive deployment window.

   ```sh
   gh variable set SHARED_PRACTICE_RELEASES_ENABLED --repo alexhawdon/spelling-flashcards --body false
   gh run list --workflow ci.yml --branch main --repo alexhawdon/spelling-flashcards \
     --json status,databaseId,headSha,url
   ```

2. Record the active Worker version and Git SHA and confirm the pinned SQLite namespace and object ID. Use the same Worker name and a scoped Editor token to publish the checked `shared-$environment-recovery` artifact using the staging command above with `--dry-run` omitted. Verify one version at 100% with the expected SHA tag. Accelerate Durable Object code replacement only with the reviewed maintenance version and a deployment of that version at 100%.

   ```sh
   worker=spelling-flashcards
   if [ "$environment" = rehearsal ]; then worker=spelling-flashcards-rehearsal; fi
   npm exec --no -- cf workers deployments list --worker "$worker"
   npm exec --no -- cf workers versions get "$version" --worker "$worker"
   npm exec --no -- cf durable-objects namespaces list
   npm exec --no -- cf durable-objects namespaces objects list --namespace-id "$namespace_id"

   versions_json=$(jq -cn --arg id "$version" '[{version_id: $id, percentage: 100}]')
   npm exec --no -- cf workers deployments create --worker "$worker" --strategy percentage \
     --versions "$versions_json" --durable-objects-code-update-mode immediate
   ```

   An active Durable Object can continue serving its earlier code for up to five minutes with the default update strategy. Set `RECOVERY_SHA` to the maintenance artifact SHA and supply the scoped Editor token and account ID, `WORKER_ORIGIN`, `PRACTICE_OBJECT_ID`, `RECOVERY_CLIENT_ID`, and `RECOVERY_CLIENT_SECRET` in your private shell. The CLI requires that SHA on one active version at 100%. Run the status command until it confirms `phase: restore`, the expected version and object ID, `writesPaused: true`, and `canSchedule: true`. Record its `instanceId`. Confirm that a normal signed-in save returns HTTP 503. Confirm that checkpoint, preview, and ordinary parent credentials cannot invoke recovery. [Durable Object code updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/)

   ```sh
   node .github/scripts/recovery.mjs "$environment" status
   ```

3. Read the chosen record with [independent private KV access](#inspect-a-checkpoint-independently). Confirm its object ID, UTC capture time, schema, and reviewed compatible Worker version and SHA. Identify the later Words, review changes, Attempts, and Sessions that the rewind will replace using release and incident records or a compatible paused read build if the current schema supports it. Save the assessment in the private incident record. If current data cannot be read, use the capture time to bound the affected period and record what you could establish. Select a recovery point within the supported 30-day window. Keep bookmark values in private KV or private files outside the checkout.

### Restore, restart, and verify while paused

1. Create a new recovery run ID and copy `instanceId` from the confirmed status into `initial_instance`. Set `source_key` to the selected checkpoint's private KV key. Schedule the restore once from the existing maintenance checkout.

   ```sh
   run_id=$(node -p 'crypto.randomUUID()')
   node .github/scripts/recovery.mjs "$environment" schedule "$run_id" "$initial_instance" "$source_key"
   ```

   Before scheduling, the same object captures its exact current bookmark and awaits the private KV write to `recovery:<run-id>:original`. It saves the bookmark returned by Cloudflare to `recovery:<run-id>:return` before confirming `scheduled`. Both records identify the source key, object, pause instance, schema, active maintenance version and Git SHA, and UTC time. Inspect both records privately before requesting a deliberate restart. Allow for KV propagation. [SQLite point-in-time restore](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api)
2. Check status again after inspecting the records. If it still shows the initial instance, request restart using that ID. An HTTP 503 can result from the object aborting its RPC. A fresh status request must show the same object and active maintenance version, another `instanceId`, and the selected schema metadata. If Cloudflare already restarted the object after scheduling, use that fresh instance. If status still shows the initial instance and both records exist, check the scheduled run before retrying restart. Copy the fresh instance ID into `restarted_instance` and finalize. Wait and retry **finalize** with the current instance if the acknowledged return record has yet to propagate. Finalization checks the return record and restored schema, then atomically rotates the write generation. Confirm that status shows `finalizedRunId` equal to this run ID.

   ```sh
   node .github/scripts/recovery.mjs "$environment" restart "$run_id" "$initial_instance"
   node .github/scripts/recovery.mjs "$environment" status
   node .github/scripts/recovery.mjs "$environment" finalize "$run_id" "$restarted_instance"
   node .github/scripts/recovery.mjs "$environment" status
   ```

   Cloudflare can apply the scheduled restore on any object restart. If scheduling was interrupted or its result is ambiguous, keep the maintenance deployment active and inspect both private records and object status before issuing further commands. If the return bookmark could not be saved, the independently recorded original is the fallback. Keep the pause, account for a possible rewind, confirm a fresh paused recovery instance, and use a new run ID with the original record as the source if you need to recover the pre-rewind state. Keep practice paused until the outcome is verified. [Durable Object abort](https://developers.cloudflare.com/durable-objects/api/state/#abort)
3. Deploy the checked `shared-$environment-recovery-verify` artifact at 100% using the same Worker and namespace. Set `RECOVERY_SHA` to that artifact's SHA and wait for status from the object showing `phase: verify`, the expected schema, object ID, and finalized run ID. Confirm a signed-in save returns HTTP 503. Sign in as a parent and inspect the Word list, next review schedule, recent and older Attempts, and the unfinished Session, including its current prompt. Check these against the selected recovery point and record the results. You can inspect the signed-in `GET /api/practice` response for `words`, `nextReviewAt`, the current Session and its Attempts, and the latest completed Session. Use **Progress** to check older completed Sessions and Weekly Reviews.
4. After those checks, deploy the corresponding checked live artifact at 100%. Confirm the same practice state and test that a pre-restore pending action returns conflict and a fresh save succeeds. Confirm that the restore endpoint is unavailable in the live build. Re-enable the normal publisher when practice is open and verified. For production, set `SHARED_PRACTICE_RELEASES_ENABLED` back to `true` when automatic publishing should resume. Keep the recovery keys and version IDs in the private incident record.

To reverse a restore, pause again and repeat the procedure with a new run ID and `source_key="recovery:$previous_run_id:return"`. Select code compatible with the data that existed before the first rewind. This replaces any practice added after the first restore. Verify the same categories of data and rotate the generation again before reopening.

### Roll back shared code only

Use a reviewed, generation-aware version compatible with the current practice schema when the incident affects code alone. Freeze normal publishing and verify the current schema and namespace. Use the dashboard rollback or deploy the checked compatible artifact to the same Worker and class. A class lifecycle change can prevent Cloudflare from rolling directly back to an earlier Worker version. In that case, publish a reviewed compatible build retaining the current exports and storage. Confirm a single intended version at 100%, the same practice state and object identity, and successful Access and save checks before letting normal publishing resume. The [legacy rollback](#roll-back-a-legacy-release) procedure applies to the legacy assets-only period. [Cloudflare Worker rollback limits](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/#bindings)

The live namespace and private recovery records use Cloudflare's 30-day window. Require a separately stored export and verify it can reconstitute the practice before replacing or deleting the namespace, or to retain a recovery point longer than 30 days.

### Record the disposable rehearsal

Use the disposable Worker and synthetic data. Start a Session, mark an Attempt so that a review is scheduled, and leave the Session unfinished. Record the Word list, review, Attempt, and prompt. Capture a checkpoint through the checked publish gate, then add synthetic practice and record the changed state. Run the recovery above and confirm all four parts of the practice match the checkpoint and incompatible credentials cannot schedule a restore. Include a pre-rewind accepted action whose original request survives in the restored database. Confirm its Retry conflicts after reopening. Reverse using the return bookmark to recover the later synthetic state and verify another generation was applied.

Record rehearsal dates, version IDs and SHAs, namespace and object identities, private checkpoint and run IDs, authentication and pause checks, reconstructed data, stale and fresh save outcomes, and the reversed state. Keep synthetic practice details and bookmarks out of public job logs. Local checks cover Access claim gates, the recovery protocol with simulated storage, and invalidating retries against SQLite. Real bookmark restore, return-bookmark reversal, Access path precedence, and Cloudflare version and object replacement require the hosted rehearsal before shared launch.
