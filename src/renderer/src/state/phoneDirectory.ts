import { createSignal } from 'solid-js';
import type { MessageWindow } from '@shared/contract';

/** Only companion pages can restore one channel before loading the rest of the directory. */
export function phoneDirectoryStart(phone: boolean) {
  let resume: (() => void) | undefined;
  let hold = phone ? new Promise<void>((resolve) => { resume = resolve; }) : undefined;
  let restoring = false;
  const [selected, setSelected] = createSignal<MessageWindow['channel']>();

  function release(): void {
    resume?.();
    resume = undefined;
    hold = undefined;
  }

  function beginWindow(): boolean {
    restoring = !!hold;
    return restoring;
  }

  function finishWindow(channel: MessageWindow['channel']): void {
    if (!hold) return;
    if (!channel?.optedIn) return release();
    setSelected(channel);
  }

  return {
    wait: () => hold,
    beginWindow,
    finishWindow,
    pageMounted: () => { if (!restoring) release(); },
    release,
    clear: () => setSelected(undefined),
    channel: (id: string) => selected()?.id === id ? selected() : undefined,
  };
}

export const phoneDirectory = phoneDirectoryStart(typeof document !== 'undefined' && document.documentElement?.dataset?.surface === 'companion');
