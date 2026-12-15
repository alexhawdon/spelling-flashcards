# Keep shared practice continuous

The practice display, word list, and recovery decisions in this record are superseded by [ADR 0004](0004-review-queue-and-releases.md).

Shared practice uses the existing Worker, Cloudflare Access policy, and SQLite Durable Object from [ADR 0002](0002-share-practice-in-a-sqlite-durable-object.md). Parents can open Practice and start marking words immediately. Opening, leaving, and revealing a prompt are browser actions.

- SQLite selects the earliest due review, then the earliest added new word. When both are exhausted, show **All caught up**, the next scheduled review, and **Keep practising**. Keep practising offers the earliest future review and keeps offering prompts on that visit. The screen identifies early reviews. An early mark counts as a review and updates FSRS.
- Each mark uses the revision and spelling of the displayed prompt. A transaction writes the Attempt and the updated FSRS card, records the information needed to undo the latest mark, and advances the revision. Practice responses carry one prompt or the caught-up state.
- The Word list supports adding and permanently deleting a Word and its card. Past Attempts remain in Progress. Re-adding a spelling creates a new card. All writes use the shared revision. A conflict or lost response refreshes the relevant screen so the parent can review the saved state.
- Progress shows weekly review accuracy as soon as there is a Review attempt. The previous session summaries and recently added word rotation are retired from shared practice. The SQLite migration preserves active Words, cards, and Attempts from existing previews. Browser-local practice continues to use its existing IndexedDB format and screens.
- Cloudflare handles Worker version rollback and Durable Object point-in-time recovery. The maintainer can request a timestamp or bookmark restore while the app is out of use. Ordinary releases use the checked build without requiring a checkpoint.

This replaces the session, save retry, and release recovery decisions in ADR 0002. It keeps the storage model and Access boundary.
