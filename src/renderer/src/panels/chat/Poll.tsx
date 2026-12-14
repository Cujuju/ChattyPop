// A message's Discord poll, as Discord shows it: pick answers and Vote while it runs; once voted (or ended), each answer's
// share, and View votes for who chose each. Resting on a result names its voters, as a reaction's tip does.
import { For, Show, createResource, createSignal } from 'solid-js';
import type { ArchiveMessage } from '@shared/contract';
import { pollTimeLeft, type ArchivePoll } from '@shared/polls';
import { now } from '@/state/clock';
import { answerTipVoters, openPollVotes, pollOpen, votePoll } from '@/state/polls';
import { HoverTipAnchor, PeopleTip } from './HoverTip';
import { EmojiImage } from '@/ui/AnimatedImage';
import { errorText } from '@/ui/format';
import styles from './Poll.module.css';

const PERCENT = 100;

export function Poll(props: { message: ArchiveMessage }) {
  const poll = (): ArchivePoll => props.message.poll!;
  const [picked, setPicked] = createSignal<number[]>([]);
  // Results asked for before voting (Discord's Show results).
  const [peeking, setPeeking] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const open = (): boolean => pollOpen(props.message, poll(), now());
  const voted = (): boolean => poll().answers.some((a) => a.mine);
  const showResults = (): boolean => !open() || voted() || peeking();
  const total = (): number => poll().answers.reduce((n, a) => n + a.votes, 0);
  const share = (votes: number): number => (total() ? votes / total() : 0);

  const pick = (id: number): void => void
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : poll().multiselect ? [...p, id] : [id]));
  const vote = (answerIds: number[]): void => {
    const prevPicked = picked();
    const prevPeeking = peeking();
    setBusy(true);
    setError(null);
    setPicked([]);
    setPeeking(false);
    votePoll(props.message, answerIds)
      .catch((err: unknown) => {
        setPicked(prevPicked);
        setPeeking(prevPeeking);
        setError(errorText(err));
      })
      .finally(() => setBusy(false));
  };
  const footer = (): string => {
    const votes = `${total()} ${total() === 1 ? 'vote' : 'votes'}`;
    const end = poll().expiresAt;
    const left = end === null ? null : pollTimeLeft(end, now());
    return open() ? (left ? `${votes} · ${left}` : votes) : `${votes} · Poll closed`;
  };

  return (
    <section class={styles.poll} aria-label={`Poll: ${poll().question}`}>
      <p class={styles.question}>{poll().question}</p>
      <p class={styles.hint}>{showResults() ? (open() ? 'Results so far' : 'Final results') : poll().multiselect ? 'Select one or more answers' : 'Select one answer'}</p>
      <div class={styles.answers} role={showResults() ? 'list' : 'group'}>
        <For each={poll().answers}>
          {(a) => (
            <Show
              when={!showResults()}
              fallback={
                <HoverTipAnchor class={styles.answerAnchor} role="listitem" tip={(anchor) => (a.votes ? <AnswerTip message={props.message} answer={a} anchor={anchor} /> : null)}>
                  {() => (
                    <div class={styles.answer} data-mine={a.mine} style={{ '--v': share(a.votes) }}>
                      <span class={styles.fill} aria-hidden="true" />
                      <AnswerText emoji={a.emoji} text={a.text} />
                      <span class={styles.count}>
                        {Math.round(share(a.votes) * PERCENT)}% · {a.votes}
                      </span>
                    </div>
                  )}
                </HoverTipAnchor>
              }
            >
              <button
                type="button"
                class={styles.answer}
                role={poll().multiselect ? 'checkbox' : 'radio'}
                aria-checked={picked().includes(a.id)}
                disabled={busy()}
                onClick={() => pick(a.id)}
              >
                <AnswerText emoji={a.emoji} text={a.text} />
                <span class={styles.mark} data-shape={poll().multiselect ? 'box' : 'round'} aria-hidden="true" />
              </button>
            </Show>
          )}
        </For>
      </div>
      <div class={styles.footer}>
        <span class={styles.meta}>{footer()}</span>
        <Show when={showResults() && total() > 0}>
          <button type="button" class={styles.link} onClick={() => openPollVotes(props.message, poll())}>
            View votes
          </button>
        </Show>
        <Show when={open()}>
          <Show
            when={showResults()}
            fallback={
              <>
                <button type="button" class={styles.link} onClick={() => setPeeking(true)}>
                  Show results
                </button>
                <button type="button" class={styles.vote} disabled={busy() || !picked().length} onClick={() => vote(picked())}>
                  Vote
                </button>
              </>
            }
          >
            <Show when={voted()} fallback={<button type="button" class={styles.link} onClick={() => setPeeking(false)}>Go back to vote</button>}>
              <button type="button" class={styles.link} disabled={busy()} onClick={() => vote([])}>
                Remove vote
              </button>
            </Show>
          </Show>
        </Show>
      </div>
      <Show when={error()}>
        <p class="cp-error" role="alert">
          {error()}
        </p>
      </Show>
    </section>
  );
}

/** Who chose `answer`: its first voters, then "N others". */
function AnswerTip(props: { message: ArchiveMessage; answer: ArchivePoll['answers'][number]; anchor: HTMLElement }) {
  const [people] = createResource(() => answerTipVoters(props.message, props.answer.id, props.answer.votes));
  return (
    <PeopleTip
      anchor={props.anchor}
      emoji={props.answer.emoji}
      label={props.answer.text}
      verb="voted by"
      people={people.error ? null : (people() ?? null)}
      count={props.answer.votes}
      channelId={props.message.channelId}
      status={people.error ? `${props.answer.votes} voted · Discord couldn't be reached` : 'Loading…'}
    />
  );
}

function AnswerText(props: { emoji: ArchivePoll['answers'][number]['emoji']; text: string }) {
  return (
    <span class={styles.answerText}>
      <Show when={props.emoji}>
        {(e) => (
          <Show when={e().id} fallback={<span>{e().name}</span>}>
            {(id) => <EmojiImage class={styles.emoji} emoji={{ id: id(), animated: e().animated }} alt={`:${e().name}:`} loading="lazy" />}
          </Show>
        )}
      </Show>
      <span>{props.text}</span>
    </span>
  );
}
