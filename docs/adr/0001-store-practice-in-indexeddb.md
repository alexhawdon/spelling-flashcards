# Save practice together in IndexedDB

A mark or undo updates the attempt, FSRS card, and unfinished session together, so the app saves the word list and practice history as a single IndexedDB record. IndexedDB preserves the FSRS dates and lets the app check the record's revision in the same transaction that writes it, preventing a stale tab from overwriting a later save. Each change rewrites the record, and a change to the storage layout would need a migration to preserve saved practice.
