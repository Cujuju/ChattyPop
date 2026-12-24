/** Backfill emits bursts; archive refreshes and rollup progress coalesce over the same two-second window. */
export const ARCHIVE_REFRESH_DEBOUNCE_MS = 2000;
/** A steady stream of changes (a download queue) may put off a refresh, or keep cancelling it, no longer than this. */
export const ARCHIVE_REFRESH_MAX_WAIT_MS = 5 * ARCHIVE_REFRESH_DEBOUNCE_MS;
