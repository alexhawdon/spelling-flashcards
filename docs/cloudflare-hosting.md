# Private Cloudflare hosting

Spelling Flashcards uses Cloudflare Workers and Access on the Free plans. The shared Worker uses Cloudflare D1 on the existing production address. Practice begins empty when the maintainer launches the shared Worker. Use synthetic Words in Previews.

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

## Connect GitHub Actions

1. Add the **repository variable** `CLOUDFLARE_ACCOUNT_ID` in **Settings → Secrets and variables → Actions**. Create two environments named `cloudflare-production` and `cloudflare-preview`. For each, choose **Selected branches and tags**, add the branch `main`, and leave tags unselected. [GitHub deployment environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
2. In Cloudflare, open **Manage Account → Account API Tokens** and create two account-owned tokens with **Individual Workers** scope. Grant the production token **Editor** on `spelling-flashcards`. Grant the preview token **Editor** on `spelling-flashcards-preview` for publishing and deleting named Previews. In GitHub, add each token directly as an **environment secret** named `CLOUDFLARE_API_TOKEN` in its matching environment. [Per-Worker roles and tokens](https://developers.cloudflare.com/workers/authorization/workers/)
3. Under **Settings → Actions → Policies**, scope an active event policy to `.github/workflows/cloudflare-previews.yml` and allow `workflow_run`, `workflow_dispatch`, `pull_request_target`, and `schedule`. GitHub blocks `pull_request_target` by default on public repositories. The cleanup handler uses the exception to run trusted code from `main` when a PR targeting `main` closes, even if it has conflicts. [GitHub event policies](https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution#restrict-events)
4. Create a dedicated D1 database named `spelling-flashcards-production` and store its UUID as the repository variable `CLOUDFLARE_D1_DATABASE_ID`. Reserve names of the form `spelling-flashcards-pr-<number>` for disposable Previews. On each existing Worker token, add a second policy with **Entire Account → D1 → Edit**. Both environments use their own `CLOUDFLARE_API_TOKEN` for Worker and D1 operations. D1 access covers all databases in the account. The trusted publisher uses it for database setup and cleanup, and production also uses it for [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/). The app only receives a D1 binding.
5. Set the repository variables `CLOUDFLARE_ACCESS_ISSUER`, `CLOUDFLARE_PRODUCTION_ACCESS_AUDIENCE`, and `CLOUDFLARE_PREVIEW_ACCESS_AUDIENCE` from the Access applications. Follow [the shared launch procedure](#verify-shared-practice) before and after merging.

## Static assets

Preview and production builds require `index.html`, `manifest.webmanifest` and at least one JavaScript bundle in `assets/`. Keep JavaScript and CSS directly in `assets/`.

Place images, icons and fonts at the site root (for example, `public/favicon.ico` in the source tree) or directly in `assets/`. Use letters, digits, underscores and hyphens in the filename stem and a lowercase extension from `.svg`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.avif`, `.ico` or `.woff2`. The [build validator](../.github/scripts/validate-build.mjs) checks paths and extensions only. Review file contents before publishing.

## Publish, reset, and retire PR Previews

Successful CI for an eligible open PR targeting `main` publishes a private Preview named `pr-<number>`. The workflow uses trusted `main` tooling. It pins the CI run, run attempt, and artifact ID, rechecks the PR head and base under the PR's publication lock, and validates the isolated Build Output before upload. The PR comment shows the stable URL and checked merge SHA. The publish job summary also records the Preview ID, active deployment ID, and deployment URL. The PR build carries a placeholder D1 ID. After validation the trusted publisher creates or reuses a separate D1 database named `spelling-flashcards-pr-<number>`, initializes it from `worker/schema.sql` on main, and binds its ID. Ordinary updates keep the Preview's storage and stable URL. An older deployment link serves its own code against the same Preview storage while the deployment remains available. [Cloudflare Preview URLs](https://developers.cloudflare.com/workers/previews/#urls) · [Storage isolation](https://developers.cloudflare.com/workers/previews/resources/#resource-bindings)

Use **Actions → Cloudflare previews → Run workflow** on `main`. Choose the operation and supply the pull request number.

| Operation | Additional inputs | When to use it |
| --- | --- | --- |
| `publish` | ID of a successful CI run checking the current PR revision | Retry or publish the checked build while retaining synthetic practice. |
| `reset` | ID of the successful current PR CI run and the existing Preview ID | Deliberately retire synthetic practice for an incompatible change. The checked replacement uses the same stable name and starts empty. |
| `cleanup` | The pull request number is sufficient | Retry cleanup after closing a PR. The daily 03:23 UTC sweep also catches missed close events. |

Find the numeric CI run ID in its GitHub Actions URL. Find the existing Preview ID in the last successful publish summary or Cloudflare's Preview details. Publish, reset, and cleanup share the concurrency group for that PR. Reset checks the new artifact before retiring the supplied ID. A retry with that same ID preserves a replacement already serving the checked revision. Cleanup rechecks that the PR is closed before deleting the named Preview. The publisher retires the Preview and deletes its matching D1 database. If a job stops between these operations, rerun cleanup for that PR. [GitHub concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) · [Cloudflare Preview storage lifecycle](https://developers.cloudflare.com/workers/previews/resources/#resource-bindings)

### Reconcile an interrupted publish

- **Preview.** Inspect the named Preview and its active deployment. The publisher confirms the active deployment by matching its creation timestamp to the Preview's deployment timestamp, then comparing the deployment's Git SHA annotation to the checked merge SHA. Rerun the trusted workflow for the still-current build or dispatch `publish` with its CI run ID. A prior successful upload is reported with its existing deployment ID. For an interrupted reset, rerun with the same original Preview ID. After the seven-day artifact retention period, rerun CI to produce and test a fresh artifact.
- **Production.** In **Workers & Pages → spelling-flashcards → Deployments**, find the version serving 100% and read its Git SHA tag, version ID, and version message. A checked live release uses the message `shared-production run <CI run ID>`. Find its associated GitHub release by its `prod-<Git SHA>` tag. Rerun CI for current `main` to complete an interrupted release. GitHub keeps the release in draft until `production.json` is attached. The publisher checks the active deployment and reuses an existing bookmark on retry. If a published release has already been rolled back, a fresh release requires a new commit.

## Verify shared practice

1. Open the checked private Preview separately as each parent. Add a synthetic Word, mark it, and verify that Practice continues while the header shows **All caught up**. Check that both parents see the same Word list and Mastery category, and that a separate Preview has its own storage. Verify that the page and API require sign-in.
2. Confirm the production Access policy. The publisher applies the idempotent `worker/schema.sql` before deployment. Keep schema changes compatible with the running Worker. Every successful CI build on `main` publishes automatically, including manual CI runs. A build superseded by a newer main commit is skipped.
3. Check the **Releases** page for the published `prod-<Git SHA>` release. Its `production.json` asset records the Worker version, D1 database ID, capture time, and opaque bookmark. The release holds deployment metadata. Cloudflare account permissions control access to the practice data.
4. Verify the reported Worker version serves 100% of production traffic. Confirm that each parent sees the same initial Word list and that a signed-out request redirects to Access. The earlier browser-local deployment stored its data in IndexedDB.

## Restore a production release

Normally fix forward through CI. For an emergency rollback, ask users to stop practising until you have checked the result. Wait for any production promotion to finish and hold further releases. Restoring code and restoring storage are separate actions in the same **Production release** workflow.

1. In **GitHub → Releases**, choose a published production release and confirm the version and captured time in its `production.json` asset.
2. In **Actions → Production release → Run workflow**, choose `main` and enter the release tag. **Rewind the shared database** defaults to enabled. Clear it for a code-only rollback when the selected Worker can read the current database schema. A rewind replaces the data with the selected release's snapshot, so changes after its capture are lost. D1 on the Free plan retains seven days of history. [Worker rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) · [D1 recovery](https://developers.cloudflare.com/d1/reference/time-travel/)
3. The job checks that the target Worker version still exists and matches the release. With rewind enabled, GitHub checks the production database ID and bookmark age, calls D1 Time Travel directly, and records the pre-restore bookmark in the job summary before activating the selected Worker version. A failed or expired rewind stops the job before it activates the selected code. If a run fails midway, inspect the D1 database and the active Worker version before starting another restore.
4. Verify that the release's Worker version serves 100% of traffic. Have a signed-in parent reload the app, check the Word list and next prompt, and make a fresh save. Resume normal use and releases after verification.

If the restore response is lost, inspect D1 before retrying. A second restore overwrites writes made since the first. Use the pre-restore bookmark to reverse a completed rewind within the retention window.

## Production monitoring

### Enable notifications

Keep Issues and Actions enabled. Allow `.github/workflows/alerts.yml` to receive `workflow_run`, `schedule` and `workflow_dispatch`, and `availability.yml` to receive schedules and manual runs. **Operations issues** checks out trusted main, reads Actions, contents and PRs, and writes issues with the built-in token. It installs no packages, executes no PR code and needs no Cloudflare secrets. Leave issue creation available under organisation policy.

In GitHub **Settings → Notifications**, enable web or email for **Participating, @mentions and custom**. Use **Participating and @mentions** on this repository. Keep **Dependabot alerts**, security updates and immediate security notifications enabled separately under code security and personal notification settings. Never copy private security details to a public digest. For Actions email choose failures only, or disable it for issue-only delivery. Failure email provides a fallback if the notifier itself fails, but may include ordinary PR failures.

The default mention is @alexhawdon. Set repository Actions variable `ALERT_OWNER` to a single login without @ to change it. Set `PAUSE_ALERTS=true` to suspend issue changes, `PAUSE_SMOKE=true` to suspend live probes, or `PAUSE_DEPENDABOT_MERGES=true` to stop new automatic merges. These switches are independent. Delete the relevant variable to resume. Run **Operations issues** manually on main to refresh incidents and the digest immediately. It can send real mentions.

### Configure the optional live checks

Configure before merging for coverage on the first release. Without `MONITOR_ID_HASH`, deployment, incident handling and the digest work normally, with live probes disabled.

1. In **Cloudflare Zero Trust → Access controls → Service credentials → Service Tokens**, create a dedicated token for this app, choose an expiry and enable expiry reminders. Save its full Client ID (including `.access`) and Client Secret securely. [Service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)
2. In the production Worker's existing all-traffic Access application add a **Service Auth** policy with **Include → Service Token** selecting only this token. Keep the parent Allow policy, OTP, issuer and audience intact. Never use Bypass, Any Service Token, a parent cookie or a preview policy.
3. In GitHub **Settings → Environments → cloudflare-production**, confirm only the main branch is allowed. Add environment secrets `MONITOR_CLIENT_ID`, `MONITOR_CLIENT_SECRET` and `MONITOR_SUBDOMAIN`. The last value is only the account label between `spelling-flashcards.` and `.workers.dev`. The probe receives these three values and the existing issuer, with no deployment token.
4. Compute SHA-256 of the exact Client ID locally, without a newline. In Bash run the following and copy only the 64 lowercase hex digits to the **repository Actions variable** `MONITOR_ID_HASH`. The production build pins this hash and the publisher checks it again. Never put the secret or ID in a repository variable.

   ```bash
   read -rs -p 'Access client ID ' monitor_id
   printf '%s' "$monitor_id" | sha256sum
   unset monitor_id
   ```

5. Deploy through normal CI with a **new main commit**. An already published SHA is idempotent and will not acquire a new binding on rerun. If configuring after merge or replacing the ID, pause smoke checks until the new build is live. Then resume and run **Production availability** on main. Rotate the secret in Cloudflare and GitHub before expiry. To revoke access, remove the policy and token, clear the secrets and hash, and publish a fresh build.

The Worker verifies the signed app assertion, issuer, audience and expiry. Only the pinned service `common_name` can exercise the two existing GET reads as a monitor. It runs the Word list and Practice queries against D1 and returns only a fixed success flag. Writes and other API paths remain unavailable to the service. Parent access still requires a subject and email. Static files remain behind Access. Probes expect the signed-out Access login redirect on the page and both API paths, then check authenticated HTML, manifest, JS, CSS and both reads. They never follow redirects, print response contents or send writes. Checks retry twice after 15 seconds. They cannot validate OTP delivery, browser rendering or saving.

### Respond to issues

| Incident | What to do |
| --- | --- |
| Main project checks or browser tests | Publication did not start. Fix forward or rerun CI on current main. Reaching publication clears this incident. |
| Publication, version or binding verification, D1 bookmark or release metadata | Code may already be live. Compare the 100% version and database with the draft or published release. Follow [interrupted publish recovery](#reconcile-an-interrupted-publish). A completed publication clears this incident. |
| Live production check | The app may be broken even if the release was saved. Check the failed stage, Access redirect, token expiry, Worker and D1. Verify as a parent. A successful live probe clears this incident. |
| Restore | Stop practice and pause automatic merges. Check the actual D1 and Worker state before any retry. Follow [manual recovery](#restore-a-production-release). A successful restore clears this incident. Never repeat a rewind just to clear an issue. |
| Merge or dispatch | Check branch rules, permissions and automation runs. The merger waits up to two minutes for CI to appear for its merged SHA unless superseded. Run CI on current main if missing. A successful merger clears merger errors. Missing publication remains open until publication succeeds. |

Smoke checks run after metadata publication and after manual restores. A failed smoke check leaves the published release available. A rollback to code predating monitor support can fail this check. Verify manually, pause probes if needed and close manually resolved issues. No alert triggers deployment, rollback or database rewind.

The notifier serializes updates, re-reads current workflow attempts and ignores superseded main CI, PR builds, skips and cancellations. It uses bot-owned issue markers and updates open incidents without posting comments. Keep the markers intact. Repeated probe failures on one revision retain the first link. A later recurrence after recovery creates a new incident. The release hint matches recent published metadata to successful main CI and can be unknown. Workflow revisions identify the code running Actions. Always confirm the actual live version and restore target in Cloudflare.

On Mondays at 07:43 UTC the same workflow maintains one digest. It lists Actions changes, non-routine npm changes on the current base, repeated CI failures, updates open at least seven days and unresolved automation problems. Healthy progress produces no new issue. The digest closes when clear and reopens if needed. GitHub may group mentions, and subscribers may receive closure notices.

### Coverage and limits

GitHub-hosted runners check every six hours at 00:17, 06:17, 12:17 and 18:17 UTC. This gives a network perspective outside Cloudflare without another provider holding a token. A Cloudflare cron shares the hosting failure domain. A dedicated external monitor could offer faster independent paging at the cost of another account and credential integration. These jobs use normal Actions minutes and D1 reads. Check plan limits for private repositories.

GitHub can delay or drop schedules, disable public repository schedules after 60 days of inactivity, or fail to deliver workflow events. The notifier retries once after 20 seconds and fails visibly if GitHub still rejects delivery. Inspect **Operations issues** and rerun after restoring access. Later runs reconcile current state, so brief failures superseded before reconciliation can be missed. Lookups cover 30 recent runs per workflow, 30 recent releases, 100 successful CI runs and 100 open PRs. Neither Actions nor Issues can independently report a GitHub outage.
