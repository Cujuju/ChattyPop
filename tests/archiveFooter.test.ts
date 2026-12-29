// The Archive footer holds the host's message box, mounts typing state, and places plugin footer items by it.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOST_CHAT_FOOTER_ITEMS } from '@shared/anchors';
import { anchorCatalog, catalogSlotAnchor } from '@shared/bundledCheck';
import { definePlugin, type PluginDescriptor } from '@plugin-sdk/shared';
import { ROOT, closure, importsOf } from './rendererGraph';

const HOST_DIR = join(ROOT, 'src/renderer/src');
const ARCHIVE_VIEW = join(HOST_DIR, 'panels/chat/ArchiveView.tsx');
const TYPING_LINE = join(HOST_DIR, 'panels/chat/TypingLine.tsx');
/** The renderer's page entry: what the packaged app loads. */
const MAIN = join(HOST_DIR, 'main.tsx');
const COMPOSER = join(HOST_DIR, 'panels/chat/compose/Composer.tsx');

type View = { Component: (p: object) => unknown };
type Item = View & { id: string };
type Entry = { plugin: PluginDescriptor; contributions: { chatFooter?: Record<string, View> } };
// Path imports keep DOM types outside node type checking.
const slotsPath = '../src/renderer/src/plugins/messageSlots';
const { messageSlots } = (await import(slotsPath)) as {
  messageSlots(entries: () => readonly Entry[], enabled: (id: string) => boolean, anchorOf: unknown): { chatFooter(host: readonly Item[]): Item[] };
};
/** The host's items as the slot places them; their views need a window. */
const HOST_FOOTER: readonly Item[] = HOST_CHAT_FOOTER_ITEMS.map((id) => ({ id, Component: () => null }));

const footerOf = (entries: readonly Entry[]): Item[] =>
  messageSlots(() => entries, () => true, catalogSlotAnchor(anchorCatalog(entries.map((e) => e.plugin)))).chatFooter(HOST_FOOTER);
const PROPS = { channel: { id: 'c1', name: 'general' }, measure: () => undefined, holdSheetPlace: () => undefined };

describe('the Archive footer', () => {
  it('mounts who is typing from the view itself, not through the slot, so it shows with or without a plugin', () => {
    expect(importsOf(ARCHIVE_VIEW)).toContain(TYPING_LINE);
  });

  it("renders a fixture plugin's item at its anchor", () => {
    const box = { Component: () => 'probe box' };
    const probe: Entry = {
      plugin: definePlugin({ manifest: { id: 'probe', name: 'Probe', version: '1', description: '' }, slots: { chatFooter: [{ id: 'box', before: 'composer' }] } }),
      contributions: { chatFooter: { box } },
    };
    const items = footerOf([probe]);
    expect(items.map((i) => i.id)).toEqual(['probe.box', 'composer']);
    expect(items.map((i) => i.Component(PROPS))).toEqual(['probe box', null]);
  });
});

describe('the renderer', () => {
  it('reaches the message box from its page entry, so a plugin only has to unlock it', () => {
    const loaded = closure([MAIN]);
    expect([...loaded]).toContain(TYPING_LINE);
    expect([...loaded]).toContain(COMPOSER);
  });
});
