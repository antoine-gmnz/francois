// jira-multi-account FR-41, FR-42 (MJ-7, FRAN-100): what the sections of New task draw.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { JiraTicketSummary } from '../../../contract/jira-tickets';
import { listOf, type SectionData, type SectionDef } from './ticket-picker-sections';
import { TicketPickerSections } from './TicketPickerSections';

const def = (connectionId: string, jiraProjectKey: string): SectionDef => ({ id: `${connectionId}/${jiraProjectKey}`, connectionId, account: connectionId, site: `${connectionId}.atlassian.net`, jiraProjectKey, jql: 'x' });
const ticket = (d: SectionDef, key: string): JiraTicketSummary => ({ id: '1', key, site: d.site, connectionId: d.connectionId, summary: `Of ${d.connectionId}`, url: '', type: 'Bug', status: { name: 'To Do', category: 'todo' }, projectId: 'p1' });
const filled = (d: SectionDef): SectionData => ({ phase: 'ok', tickets: [ticket(d, `${d.jiraProjectKey}-12`)], total: 1, truncated: false });
const down: SectionData = { phase: 'error', error: { code: 'JIRA_UNREACHABLE', message: 'x' } };

const a = def('acme', 'WEB');
const b = def('client-b', 'WEB');
const render = (data: [SectionDef, SectionData][]) => {
  const defs = data.map(([d]) => d);
  const { sections } = listOf(defs, Object.fromEntries(data.map(([d, x]) => [d.id, { asked: 1, data: x }])), '');
  const row = (_t: JiraTicketSummary, i: number) => ({ id: `ticket-row-${i}`, meta: '', worked: null, selected: false, cursor: false, onSelect: () => {} });
  return renderToStaticMarkup(createElement(TicketPickerSections, { sections, single: defs.length === 1, row, onRetry: () => {}, onSettings: () => {} }));
};

describe('TicketPickerSections', () => {
  it('one project has no head, even empty or in error', () => {
    for (const data of [filled(a), down, { phase: 'ok', tickets: [], total: 0, truncated: false } as SectionData]) expect(render([[a, data]])).not.toContain('ticket-picker-section__head');
  });
  it('two accounts with the same key: two heads, two rows, numbered as one list', () => {
    const html = render([[a, filled(a)], [b, filled(b)]]);
    expect(html.match(/ticket-picker-section__head/g)).toHaveLength(2);
    expect(html.match(/>WEB-12</g)).toHaveLength(2);
    expect(html).toContain('id="ticket-row-0"');
    expect(html).toContain('id="ticket-row-1"');
  });
  it('a section in error says so in its place, with Retry, and the other keeps its tickets', () => {
    const html = render([[a, down], [b, filled(b)]]);
    expect(html).toContain('reach acme.atlassian.net.');
    expect(html).toContain('Retry');
    expect(html).toContain('Of client-b');
  });
});
