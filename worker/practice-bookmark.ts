export const bookmarkRetentionSeconds = 2_592_000;

export interface PracticeBookmark<SchemaVersion extends number | null = number | null> {
  bookmark: string;
  capturedAt: string;
  objectId: string;
  schemaVersion: SchemaVersion;
}
