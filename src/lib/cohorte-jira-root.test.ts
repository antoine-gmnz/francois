// jira-multi-account FR-49 — the same vectors as `link.rs`
// `a_root_says_the_site_and_a_key_of_two_sites_is_ambiguous` and `roots.rs`.
import { describe, expect, it } from 'vitest';
import type { CohorteDetection } from '../../contract/cohorte-native-v4';
import type { JiraConnection, JiraProjectMapping } from '../../contract/jira-tickets';
import { ambiguousKeys, ambiguousLine, sitesInRoot, ticketLinkIn, type RootScope } from './cohorte-jira-root';

const A = 'acme.atlassian.net';
const B = 'client-b.atlassian.net';
const conn = (id: string, site: string) => ({ id, site }) as JiraConnection;
const map = (connectionId: string | undefined, jiraProjectKey: string, projectId: string): JiraProjectMapping => ({ connectionId, jiraProjectKey, projectId });
const at = (root: string): CohorteDetection => ({ state: 'detected', root, supportedRange: '>=4.2.0 <5.0.0' }) as CohorteDetection;

/** `p1` and `p2` in repositories of their own, `p3` in a subfolder of `p1`'s. */
const scope = (mappings: JiraProjectMapping[], over: Partial<RootScope> = {}): RootScope => ({
  mappings,
  connections: [conn('a', A), conn('a2', A), conn('b', B)],
  projects: [
    { id: 'p1', root: '/w' },
    { id: 'p2', root: '/other' },
    { id: 'p3', root: '/w/site' },
  ],
  detections: { '/w': at('/w'), '/other': at('/other'), '/w/site': at('/w') },
  ...over,
});
const web = (site: string | undefined) => ({ site, key: 'WEB-12' });

describe('ticketLinkIn', () => {
  it('two roots may each have a WEB-12: the root says the site', () => {
    const link = ticketLinkIn(scope([map('a', 'WEB', 'p1'), map('b', 'WEB', 'p2')]));
    expect(link('/w', web(A))).toBe(true);
    expect(link('/w', web(B))).toBe(false);
    expect(link('/other', web(B))).toBe(true);
    expect(link('/other', web(A))).toBe(false);
    // A key nobody mapped there, and a ticket whose site is unknown.
    expect(link('/w', { site: A, key: 'ORB-1' })).toBe(false);
    expect(link('/w', web(undefined))).toBe(false);
  });

  it('a key of two sites in one root links nothing, on either site', () => {
    // Also while the subfolder is not detected yet.
    for (const detections of [scope([]).detections, { '/w': at('/w') }]) {
      const s = scope([map('a', 'WEB', 'p1'), map('b', 'WEB', 'p3'), map('a', 'ORB', 'p1')], { detections });
      const link = ticketLinkIn(s);
      expect([link('/w', web(A)), link('/w', web(B))]).toEqual([false, false]);
      expect(link('/w', { site: A, key: 'ORB-1' })).toBe(true);
      expect(sitesInRoot('/w', 'WEB', s)).toEqual([A, B]);
      expect(ambiguousKeys(s)).toEqual([{ jiraProjectKey: 'WEB', root: '/w', sites: [A, B] }]);
    }
  });

  it('two accounts of one site are one ticket', () => {
    const s = scope([map('a', 'WEB', 'p1'), map('a2', 'WEB', 'p3')]);
    expect(ticketLinkIn(s)('/w', web(A))).toBe(true);
    expect(ambiguousKeys(s)).toEqual([]);
  });

  it('a mapping of no account, or of a removed one, says nothing', () => {
    const link = ticketLinkIn(scope([map(undefined, 'WEB', 'p1'), map('gone', 'WEB', 'p1')]));
    expect(link('/w', web(A))).toBe(false);
  });

  it('before the accounts are read, the only one of that key answers', () => {
    const one = scope([map('a', 'WEB', 'p1'), map('b', 'WEB', 'p2')], { connections: null });
    expect(ticketLinkIn(one)('/w', web(A))).toBe(true);
    const two = scope([map('a', 'WEB', 'p1'), map('b', 'WEB', 'p3')], { connections: null });
    expect(ticketLinkIn(two)('/w', web(A))).toBe(false);
  });

  it('names the key and the two sites for Settings', () => {
    expect(ambiguousLine({ jiraProjectKey: 'WEB', root: '/w', sites: [A, B] })).toContain(`WEB is mapped from ${A} and ${B} in one cohorte project`);
  });
});
