// Where updates are published and how they are signed; shared by the app and scripts/release.ts.
/** The public repo whose releases are the updates. */
export const UPDATE_REPO = 'Cujuju/ChattyPop';

/** Binds signatures to ChattyPop, so a signature made for another app's files never verifies here. */
export const UPDATE_SIGNATURE_CONTEXT = 'chattypop-update-v1';

/** Settings → Desktop choices. Declared here, not imported from the Node-only updater, so browser code can use it; a test pins it to the updater's. */
export const UPDATE_CHANNELS = ['stable', 'nightly'] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];
