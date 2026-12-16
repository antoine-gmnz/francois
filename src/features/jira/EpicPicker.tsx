// New task › From a ticket › **Epics** — jira-epic-cohorte FR-34 – FR-36, brief §72 (Figma 72
// `449:47166`, 72a–72e). The epics of the mapped projects on the left, in one section per account
// (each filled by its own `jira_epics`, with its own error), the selected epic on the right
// (EpicDetail.tsx), and the footer with **Plan <KEY> ⌘⏎** — or **Open <orchestrator> ⌘⏎** for an
// epic one already conducts. Plan goes through `jira_epic_start`: it creates the orchestrator and
// files nothing; the order comes next, for approval. The rules are in epic-picker.ts.
//
// Keys as the Tickets tab: ↑/↓ and ⏎ in the list, `/` to the filter, ⌘⏎ the primary action, Esc closes.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AppError, SessionMeta } from '../../../contract/common';
import type { JiraEpicDetail, JiraEpicSummary } from '../../../contract/jira-epic-cohorte';
import type { JiraTicketSummary } from '../../../contract/jira-tickets';
import { DEFAULT_ACCOUNT_ID } from '../../../contract/multi-account';
import { modelPickerProviderHeading } from '../../lib/account-selection';
import { jiraEpic, jiraEpicStart } from '../../lib/api';
import { useCohorteStore } from '../../lib/cohorteStore';
import { useDelayedFlag } from '../../lib/hooks/useDelayedFlag';
import { useModelCatalog } from '../../lib/hooks/useModelCatalog';
import { useMounted } from '../../lib/hooks/useMounted';
import { severalAccounts } from '../../lib/jira-connections';
import { useJiraStore } from '../../lib/jiraStore';
import { useOrchestratorStore } from '../../lib/orchestratorStore';
import { useStore } from '../../lib/store';
import { refUid } from '../../lib/ticket-uid';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { isStartChord } from '../sessions/new-task';
import { EpicDetail, type EpicSettings } from './EpicDetail';
import { choose, conductedSummary, epicList, initialChoice, planFooter, startInputOf, type EpicSection } from './epic-picker';
import { requestJiraSettings, type JiraSettingsTarget } from './settings-request';
import { isSuperseded } from './superseded';
import { TicketKey } from './TicketKey';
import { TicketRow } from './TicketRow';
import { listKey, moveCursor, type KeyScope } from './ticket-picker';
import type { EpicGroupsFeed } from './useEpicGroups';
import './epic-picker.css';
import './ticket-picker.css';

const SKELETON_MS = 300;

/** *Ticket by ticket*: back to the Tickets tab, filtered on the epic's children. */
export interface EpicFilter {
  key: string;
  site: string;
  keys: string[];
}

type DetailState = { phase: 'loading' } | { phase: 'ok'; data: JiraEpicDetail } | { phase: 'error'; error: AppError };

const asError = (e: unknown): AppError => ({ code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) });

/** A list row reads as a Ticket row: key, *Epic*, status, summary, then its project. */
const asRow = (e: JiraEpicSummary, connectionId: string): JiraTicketSummary => ({
  id: e.ref.id,
  site: e.ref.site ?? '',
  key: e.ref.key,
  url: e.ref.url,
  summary: e.ref.summary,
  type: e.ref.type || 'Epic',
  status: e.status,
  projectId: e.projectId,
  connectionId,
});

function sectionLine(s: EpicSection, several: boolean): { text: string; action: 'retry' | 'reconnect' | null } | null {
  if (s.data.phase === 'loading') return null;
  if (s.data.phase === 'ok') return s.data.group.epics.length === 0 ? { text: 'No epics match your query.', action: null } : null;
  const e = s.data.error;
  if (e.code === 'JIRA_NOT_CONNECTED') return { text: several ? `Jira refused the token saved for ${s.account.label}.` : 'Jira refused the saved token.', action: 'reconnect' };
  if (e.code === 'JIRA_UNREACHABLE') return { text: `Couldn't reach ${s.account.site}`, action: 'retry' };
  return { text: `Couldn't list the epics: ${e.message}`, action: 'retry' };
}

export interface EpicPickerProps {
  feed: EpicGroupsFeed;
  tabs: ReactNode;
  onClose: () => void;
  onCreated: (meta: SessionMeta) => void;
  onSubmittingChange: (busy: boolean) => void;
  onTicketByTicket: (filter: EpicFilter) => void;
}

export function EpicPicker({ feed, tabs, onClose, onCreated, onSubmittingChange, onTicketByTicket }: EpicPickerProps): JSX.Element {
  const connections = useJiraStore((s) => s.connections);
  const several = severalAccounts(connections);
  const projects = useStore((s) => s.projects);
  const sessions = useStore((s) => s.sessions);
  const accounts = useStore((s) => s.accounts);
  const fleets = useOrchestratorStore((s) => s.fleets);
  const detections = useCohorteStore((s) => s.detections);
  const mounted = useMounted();
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? null;

  // ---- list
  const [query, setQuery] = useState('');
  const [cursorUid, setCursorUid] = useState<string | null>(null);
  const [selected, setSelected] = useState<JiraEpicSummary | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => filterRef.current?.focus(), []);
  const list = epicList(feed.accounts, feed.states, query);
  const rows = list.rows;
  const cursor = rows.length === 0 ? -1 : Math.max(0, cursorUid === null ? 0 : rows.findIndex((e) => refUid(e.ref) === cursorUid));
  const skeleton = useDelayedFlag(
    list.sections.some((s) => s.data.phase === 'loading'),
    SKELETON_MS,
  );

  // ---- detail
  const [detail, setDetail] = useState<DetailState | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const latest = useRef<string | null>(null);
  const fetchDetail = (e: JiraEpicSummary, force = false) => {
    const uid = refUid(e.ref);
    if (!force && latest.current === uid && detail?.phase !== 'error') return;
    latest.current = uid;
    setSelected(e);
    setDetail({ phase: 'loading' });
    setSubmitError(null);
    void jiraEpic({ key: e.ref.key, ...(e.ref.site && { site: e.ref.site }) })
      .catch((err: unknown) => ({ ok: false as const, error: asError(err) }))
      .then((res) => {
        if (!mounted.current || latest.current !== uid) return;
        if (!res.ok) {
          if (!isSuperseded(res.error)) setDetail({ phase: 'error', error: res.error });
          return;
        }
        setDetail({ phase: 'ok', data: res.data });
        setChosen(initialChoice(res.data.children));
        if (res.data.conductedBy) void useOrchestratorStore.getState().hydrate(res.data.conductedBy);
      });
  };
  const epic = detail?.phase === 'ok' ? detail.data : null;
  const conductor = epic?.conductedBy ? (sessions.find((s) => s.id === epic.conductedBy) ?? null) : null;

  // ---- settings: the conductor's model on the default account (sent only when changed), 2 in parallel (D4), no cost limit (D6)
  const catalog = useModelCatalog(DEFAULT_ACCOUNT_ID);
  const [settings, setSettings] = useState<EpicSettings>({ modelId: '', maxParallel: 2, costLimit: '' });
  const [modelTouched, setModelTouched] = useState(false);
  const modelId = modelTouched ? settings.modelId : catalog.modelId || (catalog.catalog?.defaultModelId ?? '');
  const cost = settings.costLimit.trim() === '' ? undefined : Number(settings.costLimit);
  const costErr = cost !== undefined && (!Number.isFinite(cost) || cost <= 0 || cost > 10_000) ? 'A cost limit is more than $0 and at most $10,000.' : null;

  // ---- start
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<AppError | null>(null);
  useEffect(() => onSubmittingChange(submitting), [submitting, onSubmittingChange]);
  const takeable = epic ? epic.children.filter((c) => c.excluded === undefined).length : 0;
  const nChosen = epic ? epic.children.filter((c) => chosen.has(c.ref.key)).length : 0;
  const canPlan = !!epic && !epic.conductedBy && nChosen > 0 && !costErr && !submitting;

  const open = () => {
    if (!conductor) return;
    onCreated(conductor);
    onClose();
  };
  const plan = async () => {
    if (!epic) return;
    if (epic.conductedBy) return open();
    if (!canPlan) return;
    setSubmitting(true);
    setSubmitError(null);
    const input = startInputOf(epic, chosen, { maxParallel: settings.maxParallel, ...(cost !== undefined && { costBudgetUsd: cost }), ...(modelTouched && modelId && { modelId }) });
    const res = await jiraEpicStart(input).catch((e: unknown) => ({ ok: false as const, error: asError(e) }));
    if (!mounted.current) return;
    setSubmitting(false);
    if (res.ok) {
      onCreated(res.data);
      onClose();
      return;
    }
    setSubmitError(res.error);
    // Someone started it meanwhile: read it again, so the detail offers Open.
    if (res.error.code === 'JIRA_EPIC_CONDUCTED' && selected) fetchDetail(selected, true);
  };

  // ---- keys
  const keyScope = (target: HTMLElement | null): KeyScope => {
    if (target === filterRef.current) return 'filter';
    if (!target || target === listRef.current || target === document.body) return 'list';
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return 'field';
    return 'other';
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (isStartChord(e)) {
        e.preventDefault();
        void plan();
        return;
      }
      const action = listKey({ key: e.key, scope: keyScope(e.target as HTMLElement | null) });
      if (!action) return;
      e.preventDefault();
      if (action === 'filter') filterRef.current?.focus();
      else if (action === 'up' || action === 'down') {
        const to = rows[moveCursor(cursor, action === 'up' ? -1 : 1, rows.length)];
        if (to) setCursorUid(refUid(to.ref));
      } else if (cursor >= 0 && rows[cursor]) fetchDetail(rows[cursor]);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  useEffect(() => {
    if (cursor >= 0) document.getElementById(`epic-row-${cursor}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [cursor]);

  const openSettings = (target: JiraSettingsTarget | null) => {
    onClose();
    requestJiraSettings(target);
  };

  const projectOf = epic ? projects.find((p) => p.id === selected?.projectId) : undefined;
  const version = projectOf ? detections[projectOf.root]?.cli?.version : undefined;
  const cohorteLine = version ? `cohorte ${version.split('.').slice(0, 2).join('.')} · ${projectOf!.name}` : null;
  const fleet = epic?.conductedBy ? fleets[epic.conductedBy] : undefined;
  const now = Date.now();

  let footer: string;
  if (submitError) footer = submitError.message;
  else if (!epic) footer = 'Nothing starts before you approve the order.';
  else if (epic.conductedBy) footer = 'One orchestrator per epic. Open it to change the order or add a ticket.';
  else footer = costErr ?? planFooter(nChosen, epic.children.length, takeable);
  const primary = epic?.conductedBy ? `Open ${conductor?.name ?? 'its orchestrator'}` : epic ? `Plan ${epic.ref.key}` : 'Plan epic';

  return (
    <>
      <div className="ticket-task">
        <div className="ticket-task__list-pane">
          <label className="ticket-task__filter">
            <Icon name="search" size={13} className="ticket-task__filter-icon" />
            <input
              ref={filterRef}
              className="ticket-task__filter-input"
              value={query}
              placeholder="Filter by key or words"
              aria-label="Filter epics"
              aria-controls="epic-list"
              onChange={(e) => setQuery(e.target.value)}
            />
            <button type="button" className="ticket-task__refresh" title="Refresh" aria-label="Refresh" onClick={feed.refresh}>
              <Icon name="refresh" size={12} />
            </button>
          </label>
          {tabs}
          <div
            ref={listRef}
            id="epic-list"
            role="listbox"
            aria-label="Epics"
            tabIndex={0}
            aria-activedescendant={cursor >= 0 && rows[cursor] ? `epic-row-${cursor}` : undefined}
            className="ticket-task__list"
          >
            {list.noMatch && <p className="ticket-task__notice ticket-task__notice-line">No epic matches this filter.</p>}
            {list.sections.map((s) => {
              const line = sectionLine(s, several);
              return (
                <div key={s.account.id} className={several ? 'ticket-picker-section' : undefined} role="group" aria-label={several ? s.account.label : undefined} aria-busy={s.data.phase === 'loading' || undefined}>
                  {several && (
                    <div className="ticket-picker-section__head" aria-hidden="true">
                      <span>{s.account.label}</span>
                      <span className="ticket-picker-section__account">{s.account.site}</span>
                      <span className="ticket-picker-section__count">{s.data.phase === 'ok' ? s.epics.length : s.data.phase === 'loading' ? '…' : '—'}</span>
                    </div>
                  )}
                  {s.data.phase === 'loading' &&
                    skeleton &&
                    (several ? [0] : [0, 1, 2, 3]).map((i) => (
                      <div key={i} className="ticket-row ticket-row--skeleton" aria-hidden="true">
                        <span className="ticket-task__bar ticket-task__bar--short" />
                        <span className="ticket-task__bar" />
                        <span className="ticket-task__bar ticket-task__bar--mid" />
                      </div>
                    ))}
                  {s.epics.map((e, i) => {
                    const at = s.start + i;
                    const by = e.conductedBy ? sessions.find((x) => x.id === e.conductedBy) : undefined;
                    const merged = e.conductedBy ? conductedSummary(fleets[e.conductedBy]?.steps ?? []).line : null;
                    return (
                      <TicketRow
                        key={refUid(e.ref)}
                        id={`epic-row-${at}`}
                        ticket={asRow(e, s.account.id)}
                        meta={projectName(e.projectId) ?? ''}
                        worked={e.conductedBy ? { text: `conducted by ${by?.name ?? 'an orchestrator'}${merged ? ` · ${merged}` : ''}`, kind: 'running', sessionId: e.conductedBy } : null}
                        selected={selected !== null && refUid(selected.ref) === refUid(e.ref)}
                        cursor={at === cursor}
                        onSelect={() => {
                          setCursorUid(refUid(e.ref));
                          fetchDetail(e);
                        }}
                      />
                    );
                  })}
                  {line && (
                    <div className={line.action ? 'ticket-picker-section__notice ticket-picker-section__notice--bad' : 'ticket-picker-section__notice'}>
                      <p>{line.text}</p>
                      {line.action === 'retry' && (
                        <Button size="sm" onClick={() => feed.retry(s.account.id)}>
                          Retry
                        </Button>
                      )}
                      {line.action === 'reconnect' && (
                        <Button size="sm" onClick={() => openSettings({ kind: 'reconnect', connectionId: s.account.id })}>
                          Reconnect
                        </Button>
                      )}
                    </div>
                  )}
                  {s.data.phase === 'ok' && s.data.group.truncated && (
                    <div className="ticket-picker-section__notice">
                      <p>Showing the first {s.data.group.epics.length}</p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <p className="ticket-task__jql truncate">hierarchyLevel = 1 AND statusCategory != Done</p>
        </div>

        <div className="ticket-task__detail-pane">
          {detail === null && <p className="ticket-task__placeholder">Pick an epic to see its tickets.</p>}
          {detail?.phase === 'loading' && (
            <div className="ticket-task__detail-skeleton" aria-busy="true">
              <span className="ticket-task__bar ticket-task__bar--short" />
              <span className="ticket-task__bar" />
              <span className="ticket-task__bar ticket-task__bar--block" />
              <span className="ticket-task__bar" />
              <span className="ticket-task__bar" />
            </div>
          )}
          {detail?.phase === 'error' && selected && (
            <div className="ticket-task__notice">
              <p className="ticket-task__notice-line">{detail.error.code === 'JIRA_UNREACHABLE' ? `Couldn't reach ${selected.ref.site}` : `Couldn't read ${selected.ref.key}`}</p>
              <p className="ticket-task__notice-detail">{detail.error.message}</p>
              <div className="ticket-task__notice-actions">
                <Button size="sm" onClick={() => fetchDetail(selected, true)}>
                  Retry
                </Button>
              </div>
            </div>
          )}
          {epic && (
            <div className="ticket-task__detail">
              <div className="ticket-task__detail-head">
                <TicketKey value={epic.ref.key} />
                <span className="ticket-task__detail-meta truncate">
                  {[epic.ref.type || 'Epic', epic.priority, epic.reporter && `reported by ${epic.reporter.displayName}`, `${epic.children.length}${epic.truncated ? '+' : ''} tickets`].filter(Boolean).join(' · ')}
                </span>
                <a className="ticket-task__open" href={epic.ref.url} target="_blank" rel="noreferrer">
                  Open in Jira <Icon name="external" size={12} />
                </a>
              </div>
              <h3 className="ticket-task__summary">{epic.ref.summary}</h3>
              <EpicDetail
                detail={epic}
                chosen={chosen}
                projectName={projectName}
                cohorteLine={cohorteLine}
                settings={{ ...settings, modelId }}
                models={catalog.models}
                modelsLoading={catalog.modelsLoading}
                providerHeading={modelPickerProviderHeading(accounts, DEFAULT_ACCOUNT_ID)}
                conducted={
                  epic.conductedBy
                    ? {
                        name: conductor?.name ?? 'An orchestrator',
                        since: conductor ? sinceLine(conductor.startedAt, now) : '',
                        costUsd: fleet?.meters.costUsd ?? null,
                        steps: fleet?.steps ?? [],
                      }
                    : null
                }
                locked={submitting}
                onToggle={(c) => setChosen((cur) => choose(cur, c, epic.children))}
                onTicketByTicket={() => onTicketByTicket({ key: epic.ref.key, site: epic.ref.site ?? '', keys: epic.children.map((c) => c.ref.key) })}
                onSettings={(next) => {
                  if (next.modelId !== modelId) setModelTouched(true);
                  setSettings(next);
                }}
                onRefresh={() => selected && fetchDetail(selected, true)}
              />
            </div>
          )}
        </div>
      </div>

      <div className="new-task__footer">
        <span className={submitError || costErr ? 'new-task__footer-note new-task__footer-note--error' : 'new-task__footer-note'}>{footer}</span>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" shortcut="⌘⏎" onClick={() => void plan()} disabled={epic?.conductedBy ? !conductor : !canPlan} busy={submitting}>
          {primary}
        </Button>
      </div>
    </>
  );
}

/** 72c: `since Mon`, `since 3 Dec`. */
function sinceLine(at: number, now: number): string {
  const d = new Date(at);
  const days = (now - at) / 86_400_000;
  if (days < 1) return 'since today';
  if (days < 7) return `since ${d.toLocaleDateString('en-GB', { weekday: 'short' })}`;
  return `since ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
}
