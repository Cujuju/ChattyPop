import { appendFileSync, renameSync, statSync } from 'node:fs';
import { BYTES_PER_MB } from '@shared/units';
import { profilePath } from './storageLocation';

/** Session-health log (auth failures, gateway closes, quit sequence). Never contains tokens or message content. */
const DIAGNOSTICS_FILE = 'diagnostics.log';
/** The full log before the current one; the next full log replaces it. */
const PREVIOUS_DIAGNOSTICS_FILE = 'diagnostics.previous.log';
/** A full log holds about four days of the gateway tap's minute snapshots (2.3 MB a day), the most frequent writer. */
const DIAGNOSTICS_MAX_BYTES = 10 * BYTES_PER_MB;

/** Sets a full log aside. Where that fails (another program holds the file), the log grows until a later line succeeds. */
function rotateWhenFull(file: string): void {
  try {
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) >= DIAGNOSTICS_MAX_BYTES) renameSync(file, profilePath(PREVIOUS_DIAGNOSTICS_FILE));
  } catch {
    // The line still belongs in the log.
  }
}

export function diag(event: string, detail: Record<string, unknown> = {}): void {
  const line = `${new Date().toISOString()} ${event} ${JSON.stringify(detail)}\n`;
  try {
    const file = profilePath(DIAGNOSTICS_FILE);
    rotateWhenFull(file);
    appendFileSync(file, line);
  } catch {
    // Diagnostics must never break the app.
  }
  console.log('[diag]', line.trimEnd());
}

/** Snowflake-length digit runs in a URL path, replaced so logs carry no ids (open-ended, unlike SNOWFLAKE_DIGITS). */
const ID_RUN = /\d{15,}/g;
export const redactIds = (path: string): string => path.replace(ID_RUN, ':id');
