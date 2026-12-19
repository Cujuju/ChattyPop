// When the Archive moves a channel's last-read mark. Pure: tests import it.
/** Returns newest seen message only after ready-channel banner loads. Missing or already-marked messages return undefined. */
export function messageToMark(channelId: string | null, ready: string | null, seen: string | undefined, marked: string | undefined): string | undefined {
  return channelId !== null && channelId === ready && seen !== undefined && seen !== marked ? seen : undefined;
}

/** Drawn keys are chronological, including day dividers and pending sends. Only a mounted unread row needs geometry. */
export function firstUnreadAbove(
  first: { firstId: string; firstTs: number },
  oldestTs: number | undefined,
  drawn: readonly string[],
  rowByKey: (key: string) => { kind: 'msg'; index: number } | { kind: 'day' | 'pending' } | undefined,
  aboveViewport: () => boolean,
): boolean {
  const unread = rowByKey(first.firstId);
  if (unread?.kind !== 'msg') return oldestTs === undefined || first.firstTs <= oldestTs;
  for (const key of drawn) {
    const row = rowByKey(key);
    if (row?.kind !== 'msg') continue;
    if (unread.index < row.index) return true;
    return drawn.includes(first.firstId) && aboveViewport();
  }
  return false;
}

/** What can change whether the Archive's read marks wait for a deliberate act. */
export type ReadHoldEvent =
  /** The owner stopped looking; `caughtUp` = the newest loaded message was marked. */
  | { kind: 'away'; caughtUp: boolean }
  | { kind: 'back' }
  /** A channel came on; `deliberate` = switched to while looking, not restored. */
  | { kind: 'opened'; deliberate: boolean }
  /** Desktop: a message row loaded while the owner was not looking. */
  | { kind: 'arrived' }
  /** Desktop: the return's storage check answered; `any` = something is unread. */
  | { kind: 'unread'; any: boolean }
  /** A scroll gesture, banner dismissal, or jump. */
  | { kind: 'act' };

/** Desktop: after a return, arrival or restore, marks wait for an act while storage holds unread. Rows load late while hidden. Companion releases on return. */
export function nextReadHold(held: boolean, e: ReadHoldEvent, companion: boolean): boolean {
  switch (e.kind) {
    case 'act': return false;
    case 'away': return companion ? held || e.caughtUp : true;
    case 'back': return !companion;
    case 'opened': return !companion && !e.deliberate;
    case 'arrived': return true;
    case 'unread': return held && e.any;
  }
}
