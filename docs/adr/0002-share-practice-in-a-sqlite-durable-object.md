# Share practice in a SQLite-backed Durable Object

[ADR 0005](0005-d1.md) supersedes the storage, concurrency and recovery decisions here.

The practice flow and release recovery decisions in this record are superseded by [ADR 0003](0003-continuous-shared-practice.md).

Both parents need to read and update the same practice across devices. Store the Word list, review schedule, Attempts, and unfinished Session in a Cloudflare Worker’s SQLite-backed `SharedPractice` Durable Object. The Worker uses the same stable object name within each environment. Production and each named Preview have separate namespaces. The two parents sign in separately through the existing Cloudflare Access policy, and the API verifies the assertion for the intended application.

A write checks its original target and shared revision, applies the change, and records the new revision and accepted action ID in one transaction. Mark and undo keep the Attempt, schedule, and unfinished Session consistent. An accepted action ID lets a retry confirm a committed save and return a fresh view. A stale unaccepted action conflicts. Progress reads use indexed, bounded queries. Screen navigation, spelling reveal, form drafts, and pending Retry remain in the browser.

Start the shared production store empty. Existing browser-local practice remains available to the legacy app. Preview updates retain their synthetic data, and Preview retirement removes the namespace. Production releases checkpoint the existing store before upload. For recovery, the maintainer can pause writes, restore the same object with compatible code, and rotate the write generation so stale browser actions cannot be replayed.

This supersedes [ADR 0001](0001-store-practice-in-indexeddb.md) for hosted shared practice. The [shared practice specification](https://github.com/alexhawdon/spelling-flashcards/issues/41) defines the behavior and the [hosting runbook](../cloudflare-hosting.md) covers release and recovery.
