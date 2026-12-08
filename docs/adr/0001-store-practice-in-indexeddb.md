# Save practice together in IndexedDB

Superseded for hosted shared practice by [ADR 0002](0002-share-practice-in-a-sqlite-durable-object.md).

A mark or undo updates the attempt, FSRS card, and unfinished session together, so the app saves the word list and practice history as a single IndexedDB record. IndexedDB preserves the FSRS dates and lets the app check the record's revision in the same transaction that writes it, preventing a stale tab from overwriting a later save. Each change rewrites the record, and a change to the storage layout would need a migration to preserve saved practice.
