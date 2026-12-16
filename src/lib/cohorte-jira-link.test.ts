import { describe, expect, it } from 'vitest';
import type { CohorteTicket } from '../../contract/cohorte-native-v4';
import {
  cohorteSlug,
  cohorteTitle,
  expectedCohorteId,
  findCohorteTicket,
  idMatchesKey,
  isActiveLink,
  isFileableKey,
  linksToKey,
  normKey,
  titleMatchesKey,
} from './cohorte-jira-link';

const t = (id: string, title: string, status: CohorteTicket['status'] = 'backlog', updated = '2026-12-10T10:00:00Z'): CohorteTicket => ({
  id,
  title,
  type: 'bug',
  status,
  priority: 'high',
  size: '?',
  requester: '',
  need: '',
  criteria: [],
  parent: null,
  dependsOn: [],
  key: null,
  pr: null,
  updated,
});

// The same vectors as src-tauri/src/jira/link.rs — the core is authoritative, this mirror must agree.
describe('cohorte-jira-link (jira-cohorte-bridge FR-2/FR-3)', () => {
  it('normalises keys', () => {
    expect(normKey('ORB-412')).toBe('orb-412');
    expect(normKey('A_1-7')).toBe('a-1-7');
    expect(isFileableKey(`${'A'.repeat(38)}-1`)).toBe(true);
    expect(isFileableKey(`${'A'.repeat(39)}-1`)).toBe(false);
  });

  it("slugs titles exactly as cohorte does (pinned by the core's fixture)", () => {
    expect(expectedCohorteId('ORB-412 OAuth state retry')).toBe('orb-412-oauth-state-retry');
    expect(expectedCohorteId('A_1-7 Under score key')).toBe('a-1-7-under-score-key');
    expect(expectedCohorteId("ORB-412 Réessai de l'état — OAuth!")).toBe('orb-412-reessai-de-l-etat-oauth');
    expect(cohorteSlug('!!!')).toBe('ticket');
    const id = expectedCohorteId('ORB-412 the oauth state is lost when the callback is retried twice');
    expect(id).toBe('orb-412-the-oauth-state-is-lost-when-the-callbac');
  });

  it('builds the title as key + name on one line', () => {
    expect(cohorteTitle('ORB-412', 'OAuth state retry')).toBe('ORB-412 OAuth state retry');
    expect(cohorteTitle('ORB-412', '  two\nlines ')).toBe('ORB-412 two lines');
    expect(cohorteTitle('ORB-412', '')).toBe('ORB-412');
    expect([...cohorteTitle('ORB-412', 'x'.repeat(300))].length).toBe(120);
  });

  it('round-trips key → title → id → link, digits and underscores included', () => {
    for (const [key, name] of [
      ['ORB-412', 'OAuth state retry'],
      ['A_1-7', 'Under score key'],
      ['X2-10', 'Digits in the project'],
    ]) {
      const title = cohorteTitle(key, name);
      expect(linksToKey(key, t(expectedCohorteId(title), title))).toBe(true);
    }
  });

  it("accepts cohorte's -2 suffix and refuses a shorter key or a missing prefix", () => {
    expect(linksToKey('ORB-412', t('orb-412-oauth-state-retry-2', 'ORB-412 OAuth state retry'))).toBe(true);
    expect(idMatchesKey('ORB-41', 'orb-412-oauth')).toBe(false);
    expect(titleMatchesKey('ORB-41', 'ORB-412 OAuth')).toBe(false);
    expect(linksToKey('ORB-412', t('oauth-state-retry', 'OAuth state retry'))).toBe(false);
    expect(linksToKey('ORB-412', t('orb-412-oauth', 'OAuth retry'))).toBe(false);
  });

  it('lets the title resolve the underscore ambiguity', () => {
    expect(linksToKey('A_1-2', t('a-1-2-fix', 'A_1-2 fix'))).toBe(true);
    expect(linksToKey('A_1-2', t('a-1-2-fix', 'A-1 2 fix'))).toBe(false);
    expect(linksToKey('A-1', t('a-1-2-fix', 'A-1 2 fix'))).toBe(true);
    expect(titleMatchesKey('ORB-412', 'orb-412 lower')).toBe(true);
    expect(titleMatchesKey('ORB-412', 'ORB-412: colon')).toBe(false);
  });

  it('picks the latest non-rejected match and lists the others', () => {
    const found = findCohorteTicket('ORB-412', [
      t('orb-412-a', 'ORB-412 a', 'backlog', '2026-12-01T00:00:00Z'),
      t('orb-412-b', 'ORB-412 b', 'framing', '2026-12-05T00:00:00Z'),
      t('orb-412-c', 'ORB-412 c', 'rejected', '2026-12-09T00:00:00Z'),
      t('orb-413-x', 'ORB-413 x'),
    ]);
    expect(found?.ticket.id).toBe('orb-412-b');
    expect(found?.others).toEqual(['orb-412-c', 'orb-412-a']);
    expect(findCohorteTicket('ORB-412', [t('orb-412-c', 'ORB-412 c', 'rejected')])?.ticket.status).toBe('rejected');
    expect(findCohorteTicket('ORB-999', [t('orb-412-a', 'ORB-412 a')])).toBeNull();
  });

  it('is active until done, rejected or abandoned (FR-10)', () => {
    expect(isActiveLink('framing', 'autopilot')).toBe(true);
    expect(isActiveLink('validate', undefined)).toBe(true);
    expect(isActiveLink('done', null)).toBe(false);
    expect(isActiveLink('rejected', null)).toBe(false);
    expect(isActiveLink('building', 'abandoned')).toBe(false);
  });
});

describe('the tracker key (FR-5)', () => {
  it('a ticket with a Jira key is linked by it alone, both ways', () => {
    const pulled = { ...t('send-invoices', 'Send invoices'), key: 'ORB-412' };
    expect(linksToKey('orb-412', pulled)).toBe(true);
    expect(linksToKey('ORB-41', pulled)).toBe(false);
    // the key wins over a title that names another ticket
    expect(linksToKey('ORB-9', { ...t('orb-9-x', 'ORB-9 x'), key: 'ORB-412' })).toBe(false);
    expect(findCohorteTicket('ORB-412', [pulled])?.ticket.id).toBe('send-invoices');
  });
  it('a key that is not a Jira one changes nothing', () => {
    expect(linksToKey('ORB-9', { ...t('orb-9-x', 'ORB-9 x'), key: 'orb-9-x' })).toBe(true);
  });
});
