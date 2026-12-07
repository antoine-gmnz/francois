import { describe, expect, it } from 'vitest';
import { ticket } from './cohorte.testutil';
import { isActionsCombo, MENU_ITEMS, pickableTickets, slashCommand, targetMode } from './actions-menu';

const item = (id: string) => MENU_ITEMS.find((i) => i.id === id)!;

describe('slashCommand', () => {
  it('sends the bare command for the ticketless items', () => {
    expect(slashCommand(item('po'))).toBe('/cohorte-po');
    expect(slashCommand(item('doctor'))).toBe('/cohorte-doctor');
  });

  it('appends a well-formed ticket id and refuses anything else', () => {
    expect(slashCommand(item('lead'), 'T-42')).toBe('/cohorte-lead T-42');
    expect(slashCommand(item('loop'), 'T-42')).toBe('/cohorte-loop T-42');
    expect(slashCommand(item('lead'))).toBeNull();
    expect(slashCommand(item('lead'), 'T-1; rm -rf')).toBeNull();
    expect(slashCommand(item('lead'), '')).toBeNull();
  });

  it('covers the seven items of FR-37', () => {
    expect(MENU_ITEMS.map((i) => i.slash)).toEqual(['/cohorte-po', '/cohorte-lead', '/cohorte-brainstorm', '/cohorte-spec', '/cohorte-patch', '/cohorte-loop', '/cohorte-doctor']);
  });
});

describe('pickableTickets', () => {
  const ts = [ticket({ id: 'a', status: 'backlog' }), ticket({ id: 'b', status: 'building' }), ticket({ id: 'c', status: 'done' })];
  it('offers frameable tickets to lead and live ones to loop', () => {
    expect(pickableTickets(item('lead'), ts).map((t) => t.id)).toEqual(['a']);
    expect(pickableTickets(item('loop'), ts).map((t) => t.id)).toEqual(['a', 'b']);
    expect(pickableTickets(item('po'), ts)).toEqual([]);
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
