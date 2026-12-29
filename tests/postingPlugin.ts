// The fixture plugin that unlocks posting, for `virtual:bundled-plugins/shared` mocks and lock tests.
import type { PluginDescriptor } from '@shared/bundledTypes';
import { POSTING_PLUGIN_ID } from '@shared/posting';

/** The posting declaration, built from its feature name. */
export const postingDeclaration: Pick<PluginDescriptor, 'unlocks'> = { unlocks: Object.fromEntries(['posting'].map((feature) => [feature, true])) };

export const postingPlugin: PluginDescriptor = {
  manifest: { id: POSTING_PLUGIN_ID, name: POSTING_PLUGIN_ID, version: '1.0.0', description: '' },
  ...postingDeclaration,
};
