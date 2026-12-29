// An unlocking plugin built before the host drew posting keeps its unlock and loses its own copy of that UI.
import { describe, expect, it } from 'vitest';
import type { PluginDescriptor } from '@shared/bundledTypes';
import { HOST_POSTING_SDK, withoutOwnPostingUi } from '@shared/hostPosting';
import { POSTING_PLUGIN_ID } from '@shared/posting';
import { postingDeclaration } from './postingPlugin';

type Entry = { plugin: PluginDescriptor; contributions: Record<string, object> };

const OLDER_SDK = '4.22.0';
const entry = (unlocks: boolean): Entry => ({
  plugin: {
    manifest: { id: POSTING_PLUGIN_ID, name: 'Probe', version: '1.0.0', description: '' },
    ...(unlocks ? postingDeclaration : {}),
    slots: { chatFooter: [{ id: 'box' }], hoverActions: [{ id: 'edit' }], messageMenu: [{ id: 'menu' }], attachmentMenu: [{ id: 'modify' }], topBar: [{ id: 'bell' }] },
  } as PluginDescriptor,
  contributions: { chatFooter: { box: {} }, hoverActions: { edit: {} }, messageMenu: { menu: {} }, attachmentMenu: { modify: {} }, topBar: { bell: {} }, windows: {} },
});

describe('an unlocking plugin', () => {
  it('built for an older SDK keeps only its other slots and views, and still unlocks', () => {
    const kept = withoutOwnPostingUi(OLDER_SDK, entry(true));
    expect(Object.keys(kept.plugin.slots!)).toEqual(['topBar']);
    expect(Object.keys(kept.contributions)).toEqual(['topBar', 'windows']);
    expect(kept.plugin.unlocks).toEqual(postingDeclaration.unlocks);
  });

  it('built for this one is left as it is, and so is any plugin that unlocks nothing', () => {
    const current = entry(true);
    const other = entry(false);
    expect(withoutOwnPostingUi(HOST_POSTING_SDK, current)).toBe(current);
    expect(withoutOwnPostingUi(OLDER_SDK, other)).toBe(other);
  });
});
