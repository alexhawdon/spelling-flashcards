# Show one review queue and bookmark production releases

[ADR 0005](0005-d1.md) supersedes the storage, concurrency and recovery decisions here.

[ADR 0003](0003-continuous-shared-practice.md) put the caught-up state in Practice and retained a separate Progress screen and recovery route. The app now has a Word list and a Practice screen. The header shows **All caught up** when the next prompt is a future review. Practice always offers the next Word while the list has any. The Word list follows the same ordering as the prompt selector and shows Mastery derived from the stored FSRS stability. This measures how long the child is predicted to retain a word at 90% recall. Marking a future review advances its FSRS schedule. Attempts and existing review cards stay in SQLite.

A current checked main build drafts a GitHub release, promotes the Worker, and bookmarks the active Durable Object. GitHub publishes the release once the bookmark and Worker version are attached. An emergency workflow can activate a previous release with the database rewind enabled or disabled. The default is enabled. It confirms a requested rewind before switching the code. The Cloudflare release Workflow uses internal Durable Object calls and is started with a Cloudflare account credential from GitHub Actions.

This keeps the same Worker, Access application, Durable Object, and revision-checked writes. The earlier local-only application remains available through its historical deployment and repository revisions.

When caught up, offering the earliest future review can immediately repeat a missed word. Practice and the Word list swap the first two future reviews if the first was just attempted. The header still reports the earliest scheduled time. Due and new words keep their usual priority.
