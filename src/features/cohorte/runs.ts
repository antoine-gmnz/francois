// cohorte-run — `cohorte run` as pure data: which run a ticket belongs to, what moves it, one line
// per ticket and the buttons it offers. Cohorte is the orchestrator: Francois starts it, shows it and
// relays. Nothing here restarts a run by itself.

import type {
  CohorteAction,
  CohorteControlOp,
  CohorteFeatureState,
  CohorteTicket,
  CohorteTicketRun,
  CohorteTicketRunRow,
  CohorteTicketRunWait,
} from '../../../contract/cohorte-native-v4';
import type { StateKind } from '../../ui/state-kind';
import type { Tone } from './feature-detail';

export const PARALLEL_CHOICES = [1, 2, 3, 4] as const;
export const PARALLEL_DEFAULT = 2;

/** What a run costs, said before it starts. */
export const RUN_LINE = 'Cohorte starts one Claude session per stage, for up to this many tickets at once. You answer their checkpoints here.';

export const runTitle = (r: CohorteTicketRun): string => r.epic?.title ?? (r.order.length <= 3 ? r.order.join(', ') : `${r.order.length} tickets`);

/**
 * The run that will start this ticket in its turn. One whose orchestrator is gone holds nothing, and
 * neither does one that already started it: a ticket that failed there can be taken again.
 */
export function liveRunOf(runs: readonly CohorteTicketRun[], ticket: string): CohorteTicketRun | null {
  const toStart = (r: CohorteTicketRun) => {
    const state = r.tickets.find((t) => t.id === ticket)?.state ?? 'waiting';
    return state === 'waiting' || state === 'ready';
  };
  return runs.find((r) => r.running && r.order.includes(ticket) && toStart(r)) ?? null;
}

export function runOfEpic(runs: readonly CohorteTicketRun[], epic: string): CohorteTicketRun | null {
  return runs.find((r) => r.epic?.id === epic) ?? null;
}

export function openRuns(runs: readonly CohorteTicketRun[]): CohorteTicketRun[] {
  return runs.filter((r) => r.state !== 'done');
}

/** The list with the run a control answered with in its place. */
export function replaceRun(runs: readonly CohorteTicketRun[], next: CohorteTicketRun): CohorteTicketRun[] {
  return runs.some((r) => r.key === next.key) ? runs.map((r) => (r.key === next.key ? next : r)) : [next, ...runs];
}

const count = (r: CohorteTicketRun, state: string): number => r.tickets.filter((t) => t.state === state).length;
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Tickets nothing will start: ready, and no orchestrator alive. */
const stranded = (r: CohorteTicketRun): number => (r.running || r.paused ? 0 : count(r, 'ready'));

export interface RunHeadline {
  label: string;
  detail: string;
  tone: Tone;
}

export function runHeadline(r: CohorteTicketRun): RunHeadline {
  const detail = `${count(r, 'done')} of ${r.tickets.length} merged`;
  if (r.state === 'done') return { label: 'Done', detail, tone: 'success' };
  if (r.paused) return { label: 'Paused', detail, tone: 'idle' };
  const can = stranded(r);
  if (can > 0) return { label: `${plural(can, 'ticket', 'tickets')} can start`, detail, tone: 'attention' };
  if (r.state !== 'running' && r.waiting.length > 0) return { label: `${r.waiting.length} ${r.waiting.length === 1 ? 'waits' : 'wait'} on you`, detail, tone: 'attention' };
  if (r.running || count(r, 'running') > 0) return { label: 'Running', detail, tone: 'running' };
  if (r.state === 'stopped') return { label: 'Stopped', detail, tone: 'idle' };
  return { label: r.state === 'waiting' ? 'Waiting' : r.state, detail, tone: 'idle' };
}

const WAIT_WORDS: Record<string, string> = {
  cp1: 'checkpoint 1 · the plan',
  cp2: 'checkpoint 2',
  cp3: 'checkpoint 3 · the review',
  lead: 'the lead asks',
  question: 'a question',
  merge: 'ready to merge',
  lost: 'the driver stopped',
};

export interface RunRowView {
  id: string;
  title: string;
  line: string;
  icon: StateKind;
  /** It waits on you: opening the ticket shows the card that answers it. */
  waits: boolean;
}

function rowView(t: CohorteTicketRunRow, wait: CohorteTicketRunWait | undefined, titleOf: (id: string) => string): Pick<RunRowView, 'line' | 'icon'> {
  if (wait) {
    const icon: StateKind = wait.kind === 'lost' ? 'failed' : wait.kind === 'cp3' || wait.kind === 'merge' ? 'approval' : 'question';
    return { line: WAIT_WORDS[wait.kind] ?? wait.kind, icon };
  }
  const after = t.waitingOn.map(titleOf).join(', ');
  switch (t.state) {
    case 'waiting':
      return { line: after ? `starts after ${after}` : 'waiting', icon: 'pending' };
    case 'ready':
      return { line: 'ready to start', icon: 'pending' };
    case 'running':
      return { line: t.phase ?? 'running', icon: 'running' };
    case 'you':
      return { line: 'waiting on you', icon: 'question' };
    case 'shipped':
      return { line: after ? `PR open · merges after ${after}` : 'PR open', icon: 'idle' };
    case 'done':
      return { line: 'merged', icon: 'done' };
    case 'failed':
      return { line: t.error ?? 'failed', icon: 'failed' };
    default:
      return { line: t.state, icon: 'idle' };
  }
}

export function runRows(r: CohorteTicketRun): RunRowView[] {
  const titleOf = (id: string) => r.tickets.find((t) => t.id === id)?.title ?? id;
  return r.tickets.map((t) => {
    const wait = r.waiting.find((w) => w.ticket === t.id);
    return { id: t.id, title: t.title, waits: wait !== undefined || t.state === 'you', ...rowView(t, wait, titleOf) };
  });
}

export interface RunButton {
  id: CohorteControlOp | 'continue';
  label: string;
  hint: string;
  tier: 'primary' | 'secondary' | 'danger';
  /** cancel only: the first click armed it, the next one runs it */
  armed: boolean;
}

export function runButtons(r: CohorteTicketRun, features: Readonly<Record<string, CohorteFeatureState>>, cancelArmed: boolean): RunButton[] {
  if (r.state === 'done') return [];
  const out: RunButton[] = [];
  const flying = r.tickets.some((t) => t.state === 'running' && t.phase === 'autopilot');
  // alive, and it holds its queue when told to: from 1.2.0 it stays for as long as the epic is open
  const held = !r.running && r.paused === true;
  const holds = r.running && r.paused !== undefined;
  const pausing = r.paused === true || r.order.some((id) => features[id]?.control?.action === 'pause');
  const resting = r.waiting.some((w) => w.kind === 'cp2' && w.answerAt !== 'terminal');
  if (held || stranded(r) > 0 || (!r.running && r.state === 'stopped')) {
    out.push({ id: 'continue', label: 'Continue the run', hint: 'Cohorte starts the tickets that can start, in order', tier: 'primary', armed: false });
  }
  if ((flying || holds) && !pausing) {
    out.push({ id: 'pause', label: 'Pause', hint: r.paused === undefined ? 'Stops each running autopilot when its stage ends. The run may still start its next ticket.' : 'Stops each running autopilot when its stage ends, and starts no other ticket until Resume.', tier: 'secondary', armed: false });
  }
  if (pausing || resting) {
    out.push({ id: 'resume', label: 'Resume', hint: 'Takes back a pause, and continues every ticket that rests at checkpoint 2', tier: 'secondary', armed: false });
  }
  if (flying || holds) {
    out.push({
      id: 'cancel',
      label: cancelArmed ? (flying ? 'Stop the stages now' : 'Stop the run now') : 'Cancel…',
      hint: flying ? 'Stops the stages in flight; their work is lost and the tickets rest at checkpoint 2' : 'Stops the run: no other ticket starts until you continue it. No stage is running.',
      tier: 'danger',
      armed: cancelArmed,
    });
  }
  return out;
}

/** Starting a run again resumes it: the epic, or the same tickets. */
export function runActionFor(r: CohorteTicketRun): CohorteAction {
  return { verb: 'run', tickets: r.epic ? [r.epic.id] : [...r.order], parallel: r.parallel };
}

export function epicChildren(tickets: readonly CohorteTicket[], epic: string): CohorteTicket[] {
  return tickets.filter((t) => t.parent === epic && t.type !== 'epic');
}

/** Whether `cohorte run <epic>` has something to drive, and what would hold a ticket back. */
export function epicStart(tickets: readonly CohorteTicket[], epic: string): { can: boolean; note: string | null } {
  const mine = epicChildren(tickets, epic).filter((t) => t.status !== 'rejected');
  if (mine.length === 0) return { can: false, note: 'This epic has no ticket to run yet.' };
  const held = mine.filter((t) => t.status === 'validate' || t.status === 'discussion').length;
  const note = held > 0 ? `${plural(held, 'ticket is', 'tickets are')} not validated yet (checkpoint 0): Cohorte cannot start ${held === 1 ? 'it' : 'them'}.` : null;
  return { can: held < mine.length, note };
}
