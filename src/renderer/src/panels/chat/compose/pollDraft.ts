// A poll being written, shared by the phone's Create Poll page and the desktop's Create Poll window: its fields, the
// check Discord would make, and Post, which schedules it instead while the box has a send time set.
import { createSignal } from 'solid-js';
import { sendPoll } from '@/state/composer';
import { channelById } from '@/state/directory';
import { schedulePoll, scheduledTime } from '@/state/scheduledMessages';
import { createAction } from '@/ui/action';
import { POLL_DURATION_DEFAULT_HOURS, POLL_DURATIONS, pollDraftError, type PollDraft, type PollDraftAnswer } from '@shared/polls';

/** Answers a new poll starts with, as Discord's creator: two empty ones. */
const STARTING_ANSWERS = 2;
export const DURATION_OPTIONS = POLL_DURATIONS.map((d) => ({ value: String(d.hours), label: d.label }));
const emptyAnswer = (): PollDraftAnswer => ({ text: '', emoji: null });

export function createPollDraft(channelId: string) {
  const action = createAction();
  const [question, setQuestion] = createSignal('');
  const [answers, setAnswers] = createSignal<PollDraftAnswer[]>(Array.from({ length: STARTING_ANSWERS }, emptyAnswer));
  const [hours, setHours] = createSignal(POLL_DURATION_DEFAULT_HOURS);
  const [multiselect, setMultiselect] = createSignal(false);
  /** Post was pressed: the reason Discord would refuse the poll shows from then on. */
  const [tried, setTried] = createSignal(false);
  const draft = (): PollDraft => ({ question: question(), answers: answers(), durationHours: hours(), multiselect: multiselect() });
  const error = (): string | null => pollDraftError(draft());

  return {
    action,
    question,
    setQuestion,
    answers,
    setAnswer: (i: number, change: Partial<PollDraftAnswer>): void => void setAnswers((list) => list.map((a, j) => (j === i ? { ...a, ...change } : a))),
    addAnswer: (): void => void setAnswers((list) => [...list, emptyAnswer()]),
    removeAnswer: (i: number): void => void setAnswers((list) => list.filter((_, j) => j !== i)),
    hours,
    setHours,
    durationLabel: (): string => POLL_DURATIONS.find((d) => d.hours === hours())?.label ?? '',
    multiselect,
    setMultiselect,
    shownError: (): string | null => (tried() ? error() : null),
    /** The channel's server, whose custom emoji an answer may use; '' in a DM, as the message box passes. */
    guildId: (): string => channelById(channelId)?.guildId ?? '',
    scheduling: (): boolean => !!scheduledTime(channelId),
    /** Sends the poll, or schedules it, then `done`; a poll Discord would refuse shows why instead. */
    post(done: () => void): void {
      setTried(true);
      if (error()) return;
      if (scheduledTime(channelId)) void action.run(async () => {
        await schedulePoll(channelId, draft());
        done();
      });
      else {
        sendPoll(channelId, draft());
        done();
      }
    },
  };
}

export type PollDraftState = ReturnType<typeof createPollDraft>;
