# Private Cloudflare hosting

Spelling Flashcards uses Cloudflare Workers and Access on the Free plans. The shared Worker uses a SQLite-backed Durable Object on the existing production address. Practice begins empty when the maintainer launches the shared Worker. Use synthetic Words in Previews.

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

3. In **Zero Trust**, enable **One-time PIN** as a login method. Set the **global session** to **1 month**. Create one reusable **Allow** policy with **Include → Emails** and each approved email address. Have the policy inherit the application session duration. Keep the addresses in Cloudflare. [Email PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/) · [Access policies](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/) · [Session management](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)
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
4. Set the repository variables `CLOUDFLARE_ACCESS_ISSUER`, `CLOUDFLARE_PRODUCTION_ACCESS_AUDIENCE`, and `CLOUDFLARE_PREVIEW_ACCESS_AUDIENCE` from the Access applications. Follow [the shared launch procedure](#launch-shared-practice) before enabling production publishing.

## Publish, reset, and retire PR Previews

Successful CI for an eligible open PR targeting `main` publishes a private Preview named `pr-<number>`. The workflow uses trusted `main` tooling. It pins the CI run, run attempt, and artifact ID, rechecks the PR head and base under the PR's publication lock, and validates the isolated Build Output before upload. The PR comment shows the stable URL and checked merge SHA. The publish job summary also records the Preview ID, active deployment ID, and deployment URL. Ordinary updates keep the Preview's storage and stable URL. An older deployment link serves its own code against the same Preview storage while the deployment remains available. [Cloudflare Preview URLs](https://developers.cloudflare.com/workers/previews/#urls) · [Storage isolation](https://developers.cloudflare.com/workers/previews/resources/#durable-objects)

Use **Actions → Cloudflare previews → Run workflow** on `main`. Choose the operation and supply the pull request number.

| Operation | Additional inputs | When to use it |
| --- | --- | --- |
| `publish` | ID of a successful CI run checking the current PR revision | Retry or publish the checked build while retaining synthetic practice. |
| `reset` | ID of the successful current PR CI run and the existing Preview ID | Deliberately retire synthetic practice for an incompatible change. The checked replacement uses the same stable name and starts empty. |
| `cleanup` | The pull request number is sufficient | Retry cleanup after closing a PR. The daily 03:23 UTC sweep also catches missed close events. |

Find the numeric CI run ID in its GitHub Actions URL. Find the existing Preview ID in the last successful publish summary or Cloudflare's Preview details. Publish, reset, and cleanup share the concurrency group for that PR. Reset checks the new artifact before retiring the supplied ID. A retry with that same ID preserves a replacement already serving the checked revision. Cleanup rechecks that the PR is closed before deleting the named Preview. Cloudflare retires that Preview's stable and deployment links and removes its automatically provisioned namespace. [GitHub concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) · [Cloudflare Preview storage lifecycle](https://developers.cloudflare.com/workers/previews/resources/#durable-objects)

### Reconcile an interrupted publish

- **Preview.** Inspect the named Preview and its active deployment. The publisher confirms the active deployment by matching its creation timestamp to the Preview's deployment timestamp, then comparing the deployment's Git SHA annotation to the checked merge SHA. Rerun the trusted workflow for the still-current build or dispatch `publish` with its CI run ID. A prior successful upload is reported with its existing deployment ID. For an interrupted reset, rerun with the same original Preview ID. After the seven-day artifact retention period, rerun CI to produce and test a fresh artifact.
- **Production.** In **Workers & Pages → spelling-flashcards → Deployments**, find the version serving 100% and read its Git SHA tag, version ID, and version message. A checked live release uses the message `shared-production run <CI run ID>`. The publisher checks the active identity before retrying. Rerun the failed jobs only for the current `main` SHA. If the artifact has expired, rerun all jobs to produce and test a fresh artifact. For a bad release already serving traffic, see [roll back Worker code](#roll-back-worker-code) or [rewind shared practice](#rewind-shared-practice).

## Launch shared practice

1. Review the checked PR build and verify the private Preview. Open the app separately as each parent, add a synthetic Word, mark it, and continue after **All caught up**. Verify the other parent sees the same practice and Progress. Check that a second named Preview has separate storage and that the page, a real asset, and the API require sign-in. The legacy browser-local build keeps its practice in IndexedDB.
2. Confirm the parent Access policy on the stable production address. When ready to launch, set `SHARED_PRACTICE_RELEASES_ENABLED` to `true` and run **CI** on current `main`. The production job validates the checked artifact, confirms its Git revision is current, and publishes it after the browser suite passes.
3. Check that the reported version is serving 100% of traffic and carries the checked Git SHA. Verify that a signed-out request is redirected to Access. Have both parents sign in and check the same empty Word list before starting shared practice.

## Roll back Worker code

If the problem is limited to the application code, identify a checked version compatible with the current schema and Durable Object class. Select it under **Workers & Pages → spelling-flashcards → Deployments → Rollback**, then verify the active version, sign-in, and practice. A change to the Durable Object class lifecycle can prevent rollback in Cloudflare. In that case deploy a checked compatible build that retains the existing class export. [Cloudflare Worker rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)

## Rewind shared practice

Cloudflare retains 30 days of Durable Object history. A rewind replaces the current database state with the selected past state, including its review schedules and Attempts. Use a separately stored export if you need a longer-lived copy or plan to remove a namespace. [Cloudflare point-in-time recovery and export](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api)

### Enable maintainer access

Create an Access application matching the production hostname and exact path `/api/maintenance/recovery`. Give it a Service Auth policy scoped to a dedicated maintainer service token. Put its audience and client ID into the repository variables `CLOUDFLARE_PRODUCTION_RECOVERY_AUDIENCE` and `CLOUDFLARE_PRODUCTION_RECOVERY_CLIENT_ID`. Keep the secret in the maintainer's credential store. The checked production build includes the endpoint when both variables are configured. Confirm parent sign-ins cannot invoke it. [Access path matching](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/) · [Service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)

### Restore from a timestamp or bookmark

1. Coordinate with both parents to stop using the app during recovery. Let any deployment finish and hold further releases. Record the active Worker version and check that it can open the target schema.
2. From a private shell, set `WORKER_ORIGIN` to the stable HTTPS production hostname, and load `RECOVERY_CLIENT_ID` and `RECOVERY_CLIENT_SECRET` from the credential store. Capture the current bookmark privately so you have a recovery point even if the restore response is lost.

   ```sh
   export RECOVERY_CLIENT_ID RECOVERY_CLIENT_SECRET
   recovery() {
     curl --silent --show-error --fail-with-body --max-time 30 \
       --variable '%RECOVERY_CLIENT_ID' --variable '%RECOVERY_CLIENT_SECRET' \
       --expand-header 'Cf-Access-Client-Id: {{RECOVERY_CLIENT_ID}}' \
       --expand-header 'Cf-Access-Client-Secret: {{RECOVERY_CLIENT_SECRET}}' \
       --header 'Content-Type: application/json' --data "$1" \
       "${WORKER_ORIGIN}/api/maintenance/recovery"
   }

   recovery '{"operation":"status"}'
   ```

3. Schedule the restore once. Supply a UTC timestamp within the last 30 days or an existing bookmark for this object. Save the returned `returnBookmark` privately before requesting the restart.

   ```sh
   recovery '{"operation":"restore","at":"2026-12-15T08:00:00Z"}'
   recovery '{"operation":"restart","returnBookmark":"<returnBookmark>"}'
   recovery '{"operation":"status"}'
   ```

   An explicit restart may return HTTP 503 when the object aborts. Check status and compare the signed-in Word list, Practice and Progress with the expected past state. If the current bookmark is still before the return bookmark, the restart can be retried with that same return bookmark. To reverse the rewind, schedule a new restore with `{"operation":"restore","bookmark":"<returnBookmark>"}` and apply it the same way.
4. Reload any open tabs before resuming practice, and check a fresh save. Resume releases after checking the restored state.
