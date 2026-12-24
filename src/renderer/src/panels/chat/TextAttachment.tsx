// A stored text attachment shown as Discord does: the first 50 KB, 6 lines collapsed or 100 expanded, highlighted by its
// ending (or a picked language), and a window for the whole preview.
import { For, Show, createMemo, createResource, createSignal } from 'solid-js';
import type { ArchiveAttachment } from '@shared/contract';
import { fileKind, fileTypeLabel } from '@shared/fileKinds';
import { attachmentUrl } from '@shared/media';
import { TEXT_COLLAPSED_LINES, TEXT_EXPANDED_LINES, TEXT_PREVIEW_BYTES, isMarkdownFile, textExtension, textPreview } from '@shared/textFiles';
import { kilobytesText } from '@/ui/format';
import { ModalDialog } from '@/ui/ModalDialog';
import { Select } from '@/ui/Select';
import { LANGUAGES, highlightLines, languageFor } from '@/ui/highlight';
import { MarkdownDocument } from '@/ui/mdDocument';
import { MARKDOWN_CUT_NOTICE, parseDocument } from '@/ui/mdDocumentParse';
import { FileIcon } from './FileIcon';
import styles from './TextAttachment.module.css';

/** Decoding stops mid-character where the preview cuts a file; the replacement character it leaves is dropped. */
const CUT_CHARACTER = /�$/;

const LANGUAGE_OPTIONS = LANGUAGES.map((l) => ({ value: l.id, label: l.name }));
const CUT_NOTICE = 'This file is longer than the preview shows. Download it to read all of it.';
const MODE_OPTIONS = [{ value: 'formatted', label: 'Formatted' }, { value: 'source', label: 'Source' }];

interface Preview {
  text: string;
  /** The file runs past the preview. */
  cut: boolean;
}

/** The file's first TEXT_PREVIEW_BYTES as UTF-8. Sliced here too, in case a server ignores the range. */
async function readPreview(url: string): Promise<Preview> {
  const res = await fetch(url, { headers: { Range: `bytes=0-${TEXT_PREVIEW_BYTES - 1}` } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const total = Number(res.headers.get('content-range')?.split('/')[1]) || bytes.length;
  const cut = total > TEXT_PREVIEW_BYTES;
  const text = new TextDecoder().decode(bytes.subarray(0, TEXT_PREVIEW_BYTES));
  return { text: cut ? text.replace(CUT_CHARACTER, '') : text, cut };
}

const lineCount = (text: string): number => text.split('\n').length;

/** The text as code. Only the text given is highlighted: a grammar reads line by line, so the first lines color as they do in the whole file. */
function Code(props: { text: string; language: string }) {
  const [lines] = createResource(() => [props.text, props.language] as const, ([text, language]) => highlightLines(text, language));
  return (
    <Show when={lines()} fallback={<div class={styles.loading} aria-busy="true" />}>
      <pre class={styles.code}>
        <code>
          <For each={lines()}>
            {(line) => (
              <span class={styles.line}>
                <For each={line}>{(t) => <span style={t.color ? { color: t.color } : undefined}>{t.content}</span>}</For>
                {'\n'}
              </span>
            )}
          </For>
        </code>
      </pre>
    </Show>
  );
}

/** Selects the document or code alone for Ctrl/Cmd+A inside the window. */
function selectCode(e: KeyboardEvent): void {
  if (e.key.toLowerCase() !== 'a' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
  const code = (e.currentTarget as HTMLElement).querySelector('[data-markdown-document], pre > code');
  if (!code) return;
  e.preventDefault();
  window.getSelection()?.selectAllChildren(code);
}

/** `onUnreadable`: the file can't be read or decoded, so the owner shows its chip instead. */
export function TextAttachment(props: { attachment: ArchiveAttachment; onUnreadable: () => void }) {
  const a = () => props.attachment;
  const [language, setLanguage] = createSignal(languageFor(textExtension(a().filename)));
  const [expanded, setExpanded] = createSignal(false);
  const [windowOpen, setWindowOpen] = createSignal(false);
  const [mode, setMode] = createSignal('formatted');
  const markdown = () => isMarkdownFile(a().filename);
  const formatted = () => markdown() && mode() === 'formatted';
  const [preview] = createResource(
    () => a().sha256 && attachmentUrl({ ...a(), sha256: a().sha256! }),
    async (url) => {
      try {
        return await readPreview(url);
      } catch (err) {
        props.onUnreadable();
        throw err;
      }
    },
  );
  const text = () => preview()?.text ?? '';
  const collapsedText = createMemo(() => textPreview(text(), TEXT_COLLAPSED_LINES));
  const expandedText = createMemo(() => textPreview(text(), TEXT_EXPANDED_LINES));
  const isCut = (shown: string): boolean => shown.length < text().length;
  /** A file of few lines was cut inside one: a line count says nothing about it. */
  const expandLabel = (): string => formatted() || lineCount(text()) <= TEXT_COLLAPSED_LINES ? 'Expand' : `Expand (${lineCount(expandedText())} of ${lineCount(text())} lines)`;
  const document = createMemo(() => formatted() && preview() ? parseDocument(preview()!.text) : undefined);
  const modePicker = () => <Select class={styles.language} label="View" value={mode()} options={MODE_OPTIONS} onChange={setMode} />;
  return (
    <section class={styles.root} data-expanded={expanded()} aria-label={a().filename}>
      <header class={styles.header}>
        <FileIcon kind={fileKind(a())} />
        <div class={styles.heading}>
          <span class={styles.name}>{a().filename}</span>
          <span class={styles.meta}>{[fileTypeLabel(a()), kilobytesText(a().size)].filter(Boolean).join(' · ')}</span>
          <Show when={markdown()}>{modePicker()}</Show>
          <Show when={!formatted()}>
            <Select class={styles.language} label="Language" value={language()} options={LANGUAGE_OPTIONS} onChange={setLanguage} />
          </Show>
        </div>
      </header>
      <Show when={preview()} fallback={<div class={styles.loading} aria-busy="true" />}>
        <Show when={formatted()} fallback={<Code text={expanded() ? expandedText() : collapsedText()} language={language()} />}>
          <div class={styles.formatted} data-collapsed={!expanded()} style={{ '--collapsed-lines': TEXT_COLLAPSED_LINES }}>
            <MarkdownDocument nodes={document()?.nodes ?? []} />
          </div>
        </Show>
      </Show>
      <footer class={styles.footer}>
        <Show when={preview() && (formatted() || isCut(collapsedText()))}>
          <button type="button" class={styles.toggle} aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
            {expanded() ? 'Collapse' : expandLabel()}
          </button>
        </Show>
        <Show when={preview() && (formatted() || isCut(expandedText()))}>
          <button type="button" class={styles.viewAll} onClick={() => setWindowOpen(true)}>
            View whole file
          </button>
        </Show>
        <Show when={expanded() && preview()?.cut}>
          <span class={styles.notice}>{CUT_NOTICE}</span>
        </Show>
        <Show when={document()?.cut}><span class={styles.notice}>{MARKDOWN_CUT_NOTICE}</span></Show>
      </footer>
      {/* Mounted only while open: one dialog per shown file would sit in every log row. */}
      <Show when={windowOpen()}>
        <ModalDialog id={`text-attachment-${a().id}`} open title={a().filename} size="wide" onClose={() => setWindowOpen(false)}>
          <div class={styles.window} onKeyDown={selectCode} tabIndex={-1}>
            <Show when={markdown()}><div class={styles.header}>{modePicker()}</div></Show>
            <Show when={formatted()} fallback={<Code text={text()} language={language()} />}>
              <MarkdownDocument nodes={document()?.nodes ?? []} />
              <Show when={document()?.cut}><span class={styles.notice}>{MARKDOWN_CUT_NOTICE}</span></Show>
            </Show>
            <Show when={preview()?.cut}>
              <span class={styles.notice}>{CUT_NOTICE}</span>
            </Show>
          </div>
        </ModalDialog>
      </Show>
    </section>
  );
}
