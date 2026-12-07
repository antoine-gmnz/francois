import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { useCohorteStore } from '../../lib/cohorteStore';
import { selectMenuTickets } from './actions-menu';
import CohorteActionsMenu from './CohorteActionsMenu';

afterEach(() => useCohorteStore.setState({ menu: null, roots: {} }));

describe('selectMenuTickets', () => {
  it('returns the same reference on every call when no menu is open (zustand v5 snapshot stability)', () => {
    const s = useCohorteStore.getState();
    const a = selectMenuTickets(s);
    expect(a).toEqual([]);
    expect(selectMenuTickets(s)).toBe(a);
    expect(selectMenuTickets({ ...s })).toBe(a);
  });

  it('returns the same reference for a menu on an unknown or absent root', () => {
    const s = useCohorteStore.getState();
    const none = selectMenuTickets(s);
    expect(selectMenuTickets({ ...s, menu: { cwd: '/x', root: null } })).toBe(none);
    expect(selectMenuTickets({ ...s, menu: { cwd: '/x', root: '/missing' } })).toBe(none);
  });
});

describe('CohorteActionsMenu', () => {
  it('renders nothing when the menu is closed', () => {
    useCohorteStore.setState({ menu: null });
    expect(renderToStaticMarkup(createElement(CohorteActionsMenu))).toBe('');
  });
});
