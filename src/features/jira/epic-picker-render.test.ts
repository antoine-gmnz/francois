// jira-epic-cohorte FR-34, FR-35 (EP-6): the Epics tab exists only with cohorte, and a ticket left
// out of an epic can never be ticked.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { EpicChild, JiraEpicDetail } from '../../../contract/jira-epic-cohorte';
import type { JiraSettings } from '../../../contract/jira-tickets';
import type { ProjectMeta } from '../../../contract/projects';
import { EpicDetail } from './EpicDetail';
import { epicsTabShown, mappedRootsInScope } from './epic-picker';
import { TicketTabs } from './TicketTabs';

const SITE = 'acme.atlassian.net';
const settings: JiraSettings = {
  enabled: true,
  mappings: [{ connectionId: 'a', jiraProjectKey: 'ORB', projectId: 'p1' }],
  jql: 'assignee = currentUser()',
  branchTemplate: '',
  sessionNameTemplate: '',
  writes: { startTransition: true, handBackTransition: true, handBackComment: true, worklog: false },
  connections: [],
};
const project = { id: 'p1', name: 'orbit', root: '/w/orbit', rootExists: true, defaults: {} } as unknown as ProjectMeta;
const bridge = { enabled: true, tables: [], todoCountsAsValidated: true, offerCohorteFirst: true, cp4FromJira: true };

const detected = { state: 'detected' as const, root: '/w/orbit', supportedRange: '>=4.2.0 <5.0.0' as const };
const tabs = (shown: boolean) => renderToStaticMarkup(createElement(TicketTabs, { shown, tab: 'tickets', tickets: 6, epics: null, disabled: false, onTab: () => {} }));

describe('New task › From a ticket, with and without cohorte (FR-34)', () => {
  it('without cohorte (or with the bridge off) there is no tab at all: the modal is what it was', () => {
    const roots = mappedRootsInScope(settings.mappings, [project], null);
    expect(roots).toEqual(['/w/orbit']);
    expect(epicsTabShown(roots, {}, bridge.enabled)).toBe(false);
    expect(epicsTabShown(roots, { '/w/orbit': detected }, false)).toBe(false);
    expect(tabs(false)).toBe('');
  });

  it('with a mapped project cohorte detected: Tickets n | Epics above the list, no count while loading', () => {
    expect(epicsTabShown(mappedRootsInScope(settings.mappings, [project], null), { '/w/orbit': detected }, true)).toBe(true);
    const html = tabs(true);
    expect(html).toContain('role="tablist"');
    expect(html).toMatch(/>Tickets<\/span><span class="tab__count">6</);
    expect(html).toMatch(/>Epics<\/span><\/button>/);
  });

  it('the scope of the project switcher, and a missing folder, leave a root out', () => {
    expect(mappedRootsInScope(settings.mappings, [project], 'p9')).toEqual([]);
    expect(mappedRootsInScope(settings.mappings, [{ ...project, rootExists: false }], null)).toEqual([]);
  });
});

describe('the epic’s tickets (FR-35)', () => {
  const ref = (key: string) => ({ id: key, key, url: '', summary: `About ${key}`, type: 'Story', site: SITE });
  const child = (key: string, over: Partial<EpicChild> = {}): EpicChild => ({ ref: ref(key), status: { name: 'To Do', category: 'todo' }, projectId: 'p1', root: '/w/orbit', blockedBy: [], ...over });
  const detail: JiraEpicDetail = {
    ref: { ...ref('ORB-400'), type: 'Epic' },
    connectionId: 'a',
    status: { name: 'In Progress', category: 'inProgress' },
    goal: 'A slow provider must never log anyone out.',
    children: [child('ORB-412'), child('ORB-401', { excluded: 'done', status: { name: 'Done', category: 'done' } }), child('DOC-77', { excluded: 'noCohorte', projectId: 'p2' }), child('ORB-398', { filed: { cohorteId: 'orb-398-x', stage: 'cp2' } })],
    truncated: false,
  };
  const render = () =>
    renderToStaticMarkup(
      createElement(EpicDetail, {
        detail,
        chosen: new Set(['ORB-412', 'ORB-398']),
        projectName: (id: string) => (id === 'p2' ? 'docs' : 'orbit'),
        cohorteLine: 'cohorte 4.3 · orbit',
        settings: { modelId: '', maxParallel: 2, costLimit: '' },
        models: [],
        modelsLoading: false,
        providerHeading: '',
        conducted: null,
        locked: false,
        onToggle: () => {},
        onTicketByTicket: () => {},
        onSettings: () => {},
        onRefresh: () => {},
      }),
    );

  it('excluded tickets are unticked, disabled and say why; a filed one stays ticked', () => {
    const html = render();
    const box = (key: string) => html.slice(html.lastIndexOf('<input', html.indexOf(`>${key}<`)), html.indexOf(`>${key}<`));
    expect(box('ORB-401')).toContain('disabled');
    expect(box('ORB-401')).not.toContain('checked');
    expect(box('DOC-77')).toContain('disabled');
    expect(box('ORB-412')).toContain('checked');
    expect(box('ORB-412')).not.toContain('disabled');
    expect(box('ORB-398')).toContain('checked');
    expect(html).toContain('already done in Jira');
    expect(html).toContain('docs has no cohorte');
    expect(html).toContain('in cohorte · cp2');
    expect(html).toContain('2 of 4');
    expect(html).toContain('Conduct the epic through cohorte');
    expect(html).toContain('cohorte 4.3 · orbit');
    expect(html).toContain('Cost limit');
  });
});
