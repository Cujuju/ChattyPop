// The error boundary of work core starts for itself. Nobody waits on a timer's callback, so a throw there would end core.
import { errorMessage } from '@shared/errors';

type Report = (event: string, detail: Record<string, unknown>) => void;

let report: Report = (event, detail) => console.error(`[${event}]`, detail);
/** Failing tasks and the message last reported for each. */
const failing = new Map<string, string>();

/** Core's entry sends reports to main's diagnostics log. */
export function setTaskReport(to: Report): void {
  report = to;
}

/** Work with its own recovery path reports here too. Success resets suppression for the next failure. */
export function taskSucceeded(task: string): void {
  failing.delete(task);
}

export function taskFailed(task: string, err: unknown): void {
  const message = errorMessage(err);
  if (failing.get(task) === message) return;
  failing.set(task, message);
  report('core-task-failed', { task, message });
}

/** Wraps `run` for a timer: a throw or rejection is reported under `task`, once until its message changes or the task succeeds. */
export function coreTask<A extends unknown[]>(task: string, run: (...args: A) => unknown): (...args: A) => void {
  const failed = (err: unknown): void => taskFailed(task, err);
  return (...args) => {
    try {
      Promise.resolve(run(...args)).then(() => taskSucceeded(task), failed);
    } catch (err) {
      failed(err);
    }
  };
}
