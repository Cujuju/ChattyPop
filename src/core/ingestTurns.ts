import type { IngestResult } from '@shared/contract';
import type { RawMessage } from '@shared/discord';

export const INGEST_MAX_ROWS = 16; // First async slice and cap for synchronous plugin writes.
const INGEST_TARGET_MS = 50;
const INGEST_ADAPTIVE_MAX_ROWS = 128; // Bound the row count when a cheap slice precedes expensive work.
const INGEST_MAX_GROWTH = 2; // Increase gradually when the next slice may cost more per row.

/** Each callback commits a complete step; no SQLite transaction survives an event-loop yield. */
export async function ingestInTurns(
  messages: RawMessage[],
  write: (batch: RawMessage[], last: boolean) => IngestResult | null,
): Promise<IngestResult | null> {
  const total: IngestResult = { inserted: 0, edited: 0, skipped: 0 };
  let limit = INGEST_MAX_ROWS;
  let offset = 0;
  do {
    const batch = messages.slice(offset, offset + limit);
    const started = performance.now();
    const result = write(batch, offset + batch.length >= messages.length);
    if (!result) return null;
    total.inserted += result.inserted; total.edited += result.edited; total.skipped += result.skipped;
    offset += batch.length;
    const elapsedMs = performance.now() - started;
    const growth = Math.min(INGEST_MAX_GROWTH, INGEST_TARGET_MS / elapsedMs);
    limit = Math.max(1, Math.min(INGEST_ADAPTIVE_MAX_ROWS, Math.floor(batch.length * growth)));
    // Small successive imports must also yield; awaiting resolved promises alone never releases Core to I/O.
    await new Promise<void>((resolve) => setImmediate(resolve));
  } while (offset < messages.length);
  return total;
}
