/** A phone call that got no answer from the desktop (no network, or a proxy found no app behind it): it may not have run. */
export class DesktopUnreachableError extends Error {
  override name = 'DesktopUnreachableError';
  constructor() {
    super('Can’t reach the desktop.');
  }
}

/** Dispatched on `window` when a phone page's event stream (re)connects to the desktop. */
export const DESKTOP_CONNECTED_EVENT = 'chattypop:desktop-connected';
