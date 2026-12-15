import { describe, expect, it } from 'vitest';
import { runRow, ticket, ticketRun } from './cohorte.testutil';
import { INIT_ITEM, isActionsCombo, NO_PROJECT_FOR_ACTIONS, MENU_ITEMS, pickableTickets, slashCommand, targetMode } from './actions-menu';

const item = (id: string) => MENU_ITEMS.find((i) => i.id === id)!;

describe('slashCommand', () => {
  it('sends the bare command for the ticketless items', () => {
    expect(slashCommand(item('ticket'))).toBe('/cohorte-ticket');
    expect(slashCommand(item('check'))).toBe('/cohorte-check');
  });

  it('appends a well-formed ticket id and refuses anything else', () => {
    expect(slashCommand(item('plan'), 'T-42')).toBe('/cohorte-plan T-42');
    expect(slashCommand(item('plan'))).toBeNull();
    expect(slashCommand(item('plan'), 'T-1; rm -rf')).toBeNull();
    expect(slashCommand(item('plan'), '')).toBeNull();
  });

  it('names the commands cohorte 1.x ships', () => {
    expect(MENU_ITEMS.map((i) => i.slash)).toEqual(['/cohorte-ticket', '/cohorte-plan', '/cohorte-spec', '/cohorte-check']);
    expect(INIT_ITEM.slash).toBe('/cohorte-setup');
  });
});

describe('pickableTickets', () => {
  const ts = [ticket({ id: 'a', status: 'backlog' }), ticket({ id: 'b', status: 'building' }), ticket({ id: 'c', status: 'done' })];
  it('offers frameable tickets to the lead, and none to an item that takes no ticket', () => {
    expect(pickableTickets(item('plan'), ts).map((t) => t.id)).toEqual(['a']);
    expect(pickableTickets(item('ticket'), ts)).toEqual([]);
  });

  it('never offers an epic, nor a ticket a live run will start itself', () => {
    const more = [...ts, ticket({ id: 'e', type: 'epic', status: 'backlog' })];
    expect(pickableTickets(item('plan'), more).map((t) => t.id)).toEqual(['a']);
    const run = ticketRun({ tickets: [runRow({ id: 'a' })] });
    expect(pickableTickets(item('plan'), more, [run])).toEqual([]);
    expect(pickableTickets(item('plan'), more, [{ ...run, running: false }]).map((t) => t.id)).toEqual(['a']);
  });
});

describe('keys and target', () => {
  it('matches Ctrl/Cmd+Shift+C only', () => {
    const k = { key: 'C', shiftKey: true, metaKey: false, ctrlKey: true, altKey: false };
    expect(isActionsCombo(k)).toBe(true);
    expect(isActionsCombo({ ...k, shiftKey: false })).toBe(false);
    expect(isActionsCombo({ ...k, ctrlKey: false })).toBe(false);
    expect(isActionsCombo({ ...k, altKey: true })).toBe(false);
  });

  it('Alt targets the focused idle session, else a new one', () => {
    expect(targetMode({ alt: true, focusedIdleSession: true })).toBe('focused');
    expect(targetMode({ alt: true, focusedIdleSession: false })).toBe('new');
    expect(targetMode({ alt: false, focusedIdleSession: true })).toBe('new');
  });
});

describe('⌘⇧C with no project in scope', () => {
  it('says what it needs instead of doing nothing', () => {
    expect(NO_PROJECT_FOR_ACTIONS).toMatch(/choose one in the project menu/);
  });
});
