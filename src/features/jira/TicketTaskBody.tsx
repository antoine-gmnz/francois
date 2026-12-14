// New task › From a ticket — Figma 63 (`338:32123`, light L63 `343:33101`), jira-tickets
// FR-22–FR-24. NewTaskDialog owns the modal and its header segment; this is the body: the ticket
// list on the left (filter, rows, the JQL), the selected ticket on the right (meta, Open in Jira,
// the editable brief, project / branch / model, the short name, the one start write) and the
// footer with **Start work on <KEY> ⌘⏎**. Every rule is in ticket-picker.ts.
//
// Start goes through `jira_start` (FR-18): the core creates the session, sends the brief, then
// runs the start write if it was sent ticked — the single write seam (writes.rs, JI-4/JI-8). The
// call can outlive the modal (JI-4 note 12): the modal hands the session over as soon as its
// `session.meta` lands, and a failed write arrives later as a toast.
//
// jira-cohorte-bridge (JI-9, Figma 67): when the ticket's project has cohorte ≥ 4.2 and the bridge
// is on, *How to work it* offers **Through cohorte** — ⌘⏎ then files the ticket in cohorte, opens
// cohorte's own CP0 strip above the footer for the user to type `yes`, takes it, and opens the host
// session (useThroughCohorte.ts). A ticket cohorte already drives has its Start write hidden (FR-10).

import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppError, SessionMeta } from '../../../contract/common';
import type { JiraTicketDetail } from '../../../contract/jira-tickets';
import { DEFAULT_ACCOUNT_ID } from '../../../contract/multi-account';
import { modelPickerProviderHeading } from '../../lib/account-selection';
import { jiraGet, jiraList, jiraStart } from '../../lib/api';
import { useModelCatalog } from '../../lib/hooks/useModelCatalog';
import { useMounted } from '../../lib/hooks/useMounted';
import { useCohorteStore } from '../../lib/cohorteStore';
import { firstConnection } from '../../lib/jira-connections';
import { useJiraStore } from '../../lib/jiraStore';
import { refUid } from '../../lib/ticket-uid';
import { useStore } from '../../lib/store';
import { showToast } from '../../lib/toast';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { ModelCatalogStatus } from '../../ui/ModelCatalogStatus';
import { Switch } from '../../ui/Switch';
import ConfirmStrip from '../cohorte/ConfirmStrip';
import { openFeature } from '../cohorte/actions';
import { useTicketLink } from '../cohorte/useTicketLink';
import ModelPicker from '../sessions/ModelPicker';
import { isStartChord } from '../sessions/new-task';
import { isValidBranchName } from '../sessions/worktree';
import { requestJiraSettings } from './settings-request';
import type { PickedTicket } from './ticket-task-request';
import { TicketKey } from './TicketKey';
import { TicketRow } from './TicketRow';
import { ThroughCohorte } from './ThroughCohorte';
import { cohorteRowLine, filingFooter } from './through-cohorte';
import { useThroughCohorte } from './useThroughCohorte';
import {
  briefProblem,
  detailMetaLine,
  filterTickets,
  flattenGroups,
  listErrorLine,
  listKey,
  moveCursor,
  segmentStateLine,
  sessionNameProblem,
  startInput,
  startWritePlan,
  startWriteToast,
  ticketDraft,
  ticketMetaLine,
  truncatedLine,
  withSessionName,
  workedLine,
  type FlatList,
  type JiraSegmentState,
  type KeyScope,
  type TicketDraft,
} from './ticket-picker';
import './ticket-picker.css';

const SKELETON_MS = 300;

type ListState = { phase: 'loading' } | { phase: 'ok'; data: Extract<FlatList, { ok: true }> } | { phase: 'error'; error: AppError };
type DetailState = { phase: 'loading' } | { phase: 'ok'; data: JiraTicketDetail } | { phase: 'error'; error: AppError };

function isSuperseded(e: AppError): boolean {
  return (e.detail as { superseded?: unknown } | undefined)?.superseded === true;
}

const asError = (e: unknown): AppError => ({ code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) });

export interface TicketTaskBodyProps {
  state: JiraSegmentState;
  onClose: () => void;
  onCreated: (meta: SessionMeta) => void;
  onSubmittingChange: (busy: boolean) => void;
  /** A ticket to select on open (ticket-task-request.ts — FR-21 / FR-25d). */
  initial?: PickedTicket;
}

export function TicketTaskBody({ state, onClose, onCreated, onSubmittingChange, initial }: TicketTaskBodyProps): JSX.Element {
  const settings = useJiraStore((s) => s.settings);
  const site = useJiraStore((s) => firstConnection(s)?.site);
  if (state !== 'ready' || !settings) {
    return <SegmentState state={state} site={site} onClose={onClose} />;
  }
  return <TicketPicker onClose={onClose} onCreated={onCreated} onSubmittingChange={onSubmittingChange} initial={initial} />;
}

/** FR-22: not connected / no mapping — the state and **Set up Jira**, nothing else. */
function SegmentState({ state, site, onClose }: { state: JiraSegmentState; site?: string; onClose: () => void }): JSX.Element {
  return (
    <div className="ticket-task ticket-task--state">
      <div className="ticket-task__empty">
        <Icon name="plug" size={16} className="ticket-task__empty-icon" />
        <p className="ticket-task__empty-line">{segmentStateLine(state, site)}</p>
        {state !== 'probing' && (
          <Button
            onClick={() => {
              onClose();
              requestJiraSettings();
            }}
          >
            Set up Jira
          </Button>
        )}
      </div>
    </div>
  );
}

function TicketPicker({ onClose, onCreated, onSubmittingChange, initial }: Omit<TicketTaskBodyProps, 'state'>): JSX.Element {
  const settings = useJiraStore((s) => s.settings)!;
  const site = useJiraStore((s) => firstConnection(s)?.site);
  const projects = useStore((s) => s.projects);
  const sessions = useStore((s) => s.sessions);
  const accounts = useStore((s) => s.accounts);
  const mounted = useMounted();
  // FR-16: the list follows the project switcher; null = All projects, every mapped Jira project.
  const scopeId = useStore((s) => s.activeProjectId);

  // ---- list (FR-23)
  const [list, setList] = useState<ListState>({ phase: 'loading' });
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState<PickedTicket | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const latestLoad = useRef(0);

  const load = (refresh: boolean) => {
    const me = ++latestLoad.current;
    setList({ phase: 'loading' });
    setShowSkeleton(false);
    const timer = setTimeout(() => mounted.current && latestLoad.current === me && setShowSkeleton(true), SKELETON_MS);
    void jiraList({ ...(refresh && { refresh: true }), ...(scopeId && { projectId: scopeId }) })
      .catch((e: unknown) => ({ ok: false as const, error: asError(e) }))
      .then((res) => {
        clearTimeout(timer);
        if (!mounted.current || latestLoad.current !== me) return;
        const flat = res.ok ? flattenGroups(res.data.groups) : res;
        if (!flat.ok) {
          if (!isSuperseded(flat.error)) setList({ phase: 'error', error: flat.error });
          return;
        }
        useJiraStore.getState().setLastListCount(scopeId, flat.tickets.length);
        setList({ phase: 'ok', data: flat });
      });
  };
  useEffect(() => {
    load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeId]);
  useEffect(() => {
    filterRef.current?.focus();
    if (initial) fetchDetail(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tickets = useMemo(() => (list.phase === 'ok' ? list.data.tickets : []), [list]);
  const visible = useMemo(() => filterTickets(tickets, query), [tickets, query]);
  const now = Date.now();
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? null;
  // Figma 67: a row cohorte already has shows its cohorte line (bridge on, project detected).
  const bridgeOn = useJiraStore((s) => s.cohorte?.enabled ?? false);
  const cohorteRoots = useCohorteStore((s) => s.roots);
  const ticketLink = useTicketLink();
  const detections = useCohorteStore((s) => s.detections);
  const cohorteRootOf = (projectId: string): string | null => {
    const root = projects.find((p) => p.id === projectId)?.root;
    const d = root ? detections[root] : undefined;
    return bridgeOn && d?.state === 'detected' && d.root ? d.root : null;
  };

  useEffect(() => {
    setCursor((c) => (visible.length === 0 ? -1 : Math.min(Math.max(c, 0), visible.length - 1)));
  }, [visible.length]);

  // ---- detail (FR-24)
  const [detail, setDetail] = useState<DetailState | null>(null);
  const [draft, setDraft] = useState<TicketDraft | null>(null);
  const [editingBrief, setEditingBrief] = useState(false);
  const [startTicked, setStartTicked] = useState(true);
  const [modelTouched, setModelTouched] = useState(false);
  const latestUid = useRef<string | null>(null);

  const fetchDetail = (t: PickedTicket) => {
    const uid = refUid(t);
    // Re-selecting the loaded ticket keeps its edited draft.
    if (latestUid.current === uid && detail?.phase !== 'error') return;
    latestUid.current = uid;
    setModelTouched(false);
    setSelected(t);
    setDetail({ phase: 'loading' });
    setDraft(null);
    setEditingBrief(false);
    void jiraGet({ site: t.site, key: t.key })
      .catch((e: unknown) => ({ ok: false as const, error: asError(e) }))
      .then((res) => {
        if (!mounted.current || latestUid.current !== uid) return;
        if (!res.ok) {
          if (!isSuperseded(res.error)) setDetail({ phase: 'error', error: res.error });
          return;
        }
        setDetail({ phase: 'ok', data: res.data });
        setDraft(ticketDraft(res.data, settings, useStore.getState().sessions));
        setStartTicked(startWritePlan(settings, res.data).defaultOn);
      });
  };

  const ticket = detail?.phase === 'ok' ? detail.data : null;
  const project = ticket ? (projects.find((p) => p.id === ticket.projectId) ?? null) : null;
  const mapping = ticket ? settings.mappings.find((m) => m.projectId === ticket.projectId) : undefined;
  const plan = ticket ? startWritePlan(settings, ticket) : null;

  // The model: the project's default on its default account (FR-24); sent only when changed.
  const accountId = project?.defaults.accountId ?? DEFAULT_ACCOUNT_ID;
  const catalogState = useModelCatalog(accountId, project?.defaults.modelId ?? '');
  const { models, modelsLoading, modelId, setModelId } = catalogState;
  useEffect(() => {
    if (!modelTouched) setModelId(project?.defaults.modelId ?? catalogState.catalog?.defaultModelId ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id, catalogState.catalog]);

  // ---- start (FR-18)
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<AppError | null>(null);
  useEffect(() => onSubmittingChange(submitting), [submitting, onSubmittingChange]);

  const briefErr = draft ? briefProblem(draft.brief) : null;
  const nameErr = draft ? sessionNameProblem(draft.sessionName) : null;
  const branchErr = draft && !isValidBranchName(draft.branch.trim()) ? 'Invalid branch name' : null;
  const tc = useThroughCohorte('ready', ticket, project, draft?.sessionName ?? '');
  // FR-10: cohorte drives this ticket — the start write is off (the core refuses it too).
  const cohorteDrives = tc.linked?.active ?? false;
  const canStart = tc.filing
    ? !!ticket && !!draft && !nameErr && tc.draft.phase === 'ok' && !tc.step && !submitting && !!project?.rootExists
    : !!ticket && !!draft && !briefErr && !nameErr && !branchErr && !submitting && !!project?.rootExists;

  // FR-9: Take <KEY> with the lead. Stops at the first failure; the reason stays in the footer.
  const fileWithCohorte = async () => {
    setSubmitting(true);
    setSubmitError(null);
    const meta = await tc.run();
    if (!mounted.current) return;
    if (meta) {
      onCreated(meta);
      onClose();
      return;
    }
    setSubmitting(false);
  };

  const start = async () => {
    if (!canStart || !ticket || !draft || !plan) return;
    if (tc.filing) return void fileWithCohorte();
    setSubmitting(true);
    setSubmitError(null);
    const input = startInput(ticket, draft, { modelId, modelTouched }, plan, startTicked && !cohorteDrives);
    const before = new Set(useStore.getState().sessions.map((s) => s.id));
    let handed = false;
    const hand = (meta: SessionMeta) => {
      if (handed) return;
      handed = true;
      unsubscribe();
      onCreated(meta);
      onClose();
    };
    // The session exists before `jira_start` returns (the brief, then the write, follow).
    const unsubscribe = useStore.subscribe((st) => {
      const meta = st.sessions.find((s) => s.ticket && refUid(s.ticket) === refUid(ticket) && !before.has(s.id));
      if (meta) hand(meta);
    });
    const res = await jiraStart(input).catch((e: unknown) => ({ ok: false as const, error: asError(e) }));
    unsubscribe();
    if (res.ok) {
      hand(res.data.session);
      const toast = startWriteToast(ticket.key, res.data.writes);
      if (toast) showToast(toast, 'error');
      return;
    }
    if (handed || !mounted.current) {
      showToast(res.error.message, 'error');
      return;
    }
    setSubmitting(false);
    setSubmitError(res.error);
  };

  // ---- keys: list navigation, ⌘⏎, Esc (the body owns them while shown, like Orchestrator)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // While a filing runs, the keys belong to cohorte's strip (its own Esc cancels it, Enter
      // submits what was typed) — never close the modal or file a second ticket under it.
      if (tc.step) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (isStartChord(e)) {
        e.preventDefault();
        void start();
        return;
      }
      const action = listKey({ key: e.key, scope: keyScope(e.target as HTMLElement | null) });
      if (!action) return;
      e.preventDefault();
      if (action === 'filter') filterRef.current?.focus();
      else if (action === 'up' || action === 'down') setCursor((c) => moveCursor(c, action === 'up' ? -1 : 1, visible.length));
      else if (cursor >= 0 && visible[cursor]) fetchDetail(visible[cursor]);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const keyScope = (target: HTMLElement | null): KeyScope => {
    if (target === filterRef.current) return 'filter';
    if (!target || target === listRef.current || target === document.body) return 'list';
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return 'field';
    return 'other';
  };

  useEffect(() => {
    if (cursor < 0) return;
    document.getElementById(`ticket-row-${cursor}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [cursor]);

  const providerHeading = modelPickerProviderHeading(accounts, accountId);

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
              aria-label="Filter tickets"
              aria-controls="ticket-list"
              onChange={(e) => setQuery(e.target.value)}
            />
            <button type="button" className="ticket-task__refresh" title="Refresh" aria-label="Refresh" onClick={() => load(true)}>
              <Icon name="refresh" size={12} />
            </button>
          </label>
          <div
            ref={listRef}
            id="ticket-list"
            role="listbox"
            aria-label="Tickets"
            tabIndex={0}
            aria-activedescendant={cursor >= 0 && visible[cursor] ? `ticket-row-${cursor}` : undefined}
            className="ticket-task__list"
          >
            {list.phase === 'loading' &&
              showSkeleton &&
              [0, 1, 2, 3].map((i) => (
                <div key={i} className="ticket-row ticket-row--skeleton" aria-hidden="true">
                  <span className="ticket-task__bar ticket-task__bar--short" />
                  <span className="ticket-task__bar" />
                  <span className="ticket-task__bar ticket-task__bar--mid" />
                </div>
              ))}
            {list.phase === 'error' && (
              <div className="ticket-task__notice">
                <p className="ticket-task__notice-line">{listErrorLine(list.error.code, site, scopeId ? (projectName(scopeId) ?? undefined) : undefined)}</p>
                <p className="ticket-task__notice-detail">{list.error.message}</p>
                <div className="ticket-task__notice-actions">
                  <Button size="sm" onClick={() => load(true)}>
                    Retry
                  </Button>
                  {list.error.code !== 'JIRA_UNREACHABLE' && <EditInSettings onClose={onClose} />}
                </div>
              </div>
            )}
            {list.phase === 'ok' && visible.length === 0 && (
              <div className="ticket-task__notice">
                <p className="ticket-task__notice-line">{tickets.length === 0 ? 'No tickets match your query' : 'No ticket matches this filter'}</p>
                {tickets.length === 0 && (
                  <div className="ticket-task__notice-actions">
                    <EditInSettings onClose={onClose} />
                  </div>
                )}
              </div>
            )}
            {visible.map((t, i) => (
              <TicketRow
                key={refUid(t)}
                id={`ticket-row-${i}`}
                ticket={t}
                meta={ticketMetaLine(t, projectName(t.projectId))}
                worked={cohorteRowLine(t, cohorteRootOf(t.projectId), cohorteRoots, ticketLink) ?? workedLine(t, sessions, now)}
                selected={selected !== null && refUid(t) === refUid(selected)}
                cursor={i === cursor}
                onSelect={() => {
                  setCursor(i);
                  fetchDetail(t);
                }}
              />
            ))}
          </div>
          {list.phase === 'ok' && list.data.truncated && (
            <p className="ticket-task__truncated">
              {truncatedLine(list.data.tickets.length, list.data.total)}
            </p>
          )}
          <p className="ticket-task__jql" title="The query Settings › Jira lists">
            {settings.jql}
          </p>
        </div>

        <div className="ticket-task__detail-pane">
          {detail === null && <p className="ticket-task__placeholder">Pick a ticket to see its brief.</p>}
          {detail?.phase === 'loading' && (
            <div className="ticket-task__detail-skeleton" aria-busy="true">
              <span className="ticket-task__bar ticket-task__bar--short" />
              <span className="ticket-task__bar" />
              <span className="ticket-task__bar ticket-task__bar--block" />
            </div>
          )}
          {detail?.phase === 'error' && (
            <div className="ticket-task__notice">
              <p className="ticket-task__notice-line">
                {detail.error.code === 'JIRA_TICKET_NOT_FOUND'
                  ? `${selected?.key} no longer exists in Jira (or you lost access)`
                  : detail.error.code === 'JIRA_PROJECT_NOT_MAPPED'
                    ? `${selected?.key.split('-')[0]} is not mapped to a project — Settings › Jira`
                    : site
                      ? `Couldn't reach ${site}`
                      : "Couldn't reach Jira"}
              </p>
              <p className="ticket-task__notice-detail">{detail.error.message}</p>
              <div className="ticket-task__notice-actions">
                {selected && (
                  <Button size="sm" onClick={() => fetchDetail(selected)}>
                    Retry
                  </Button>
                )}
              </div>
            </div>
          )}
          {ticket && draft && plan && (
            <div className="ticket-task__detail">
              <div className="ticket-task__detail-head">
                <TicketKey value={ticket.key} />
                <span className="ticket-task__detail-meta truncate">{detailMetaLine(ticket, now)}</span>
                <a className="ticket-task__open" href={ticket.url} target="_blank" rel="noreferrer">
                  Open in Jira <Icon name="external" size={12} />
                </a>
              </div>
              {ticket.movedTo && <p className="ticket-task__hint">Moved to {ticket.movedTo}</p>}
              <h3 className="ticket-task__summary">{ticket.summary}</h3>

              {tc.filing ? (
                <>
                    <span className="ticket-task__eyebrow">The ticket</span>
                    <div className="ticket-task__brief" tabIndex={0} aria-label="The ticket">
                      {ticket.description || ticket.summary}
                    </div>
                    <p className="ticket-task__hint">Read from Jira. Attachments stay there.</p>
                </>
              ) : (
                <>
                  <div className="ticket-task__section-head">
                    <span className="ticket-task__eyebrow">Brief — the session's first message</span>
                    <button type="button" className="ticket-task__link" onClick={() => setEditingBrief(!editingBrief)}>
                      {editingBrief ? 'Done' : 'Edit'}
                    </button>
                  </div>
                  {editingBrief ? (
                    <textarea
                      className="ticket-task__brief ticket-task__brief--edit"
                      aria-label="Brief"
                      value={draft.brief}
                      autoFocus
                      onChange={(e) => setDraft({ ...draft, brief: e.target.value })}
                    />
                  ) : (
                    <div className="ticket-task__brief" tabIndex={0} aria-label="Brief">
                      {draft.brief}
                    </div>
                )}
                {briefErr && <p className="ticket-task__error">{briefErr}</p>}
                <p className="ticket-task__hint">
                  Built from the description, its acceptance criteria and {ticket.comments.length}{' '}
                  {ticket.comments.length === 1 ? 'comment' : 'comments'}. Attachments stay in Jira.
                </p>
                </>
              )}

              <ThroughCohorte tc={tc} ticket={ticket} projectName={project?.name ?? ''} onOpen={onClose} />

              {!tc.filing && (
                <div className="ticket-task__fields">
                  <div className="ticket-task__field">
                    <span className="ticket-task__label">Project</span>
                    <div className="ticket-task__readonly">
                      <span>{project?.name ?? 'Unknown project'}</span>
                      {project && <span className="ticket-task__readonly-path truncate">{project.root}</span>}
                    </div>
                  </div>
                  <label className="ticket-task__field ticket-task__field--grow">
                    <span className="ticket-task__label">Branch, in a dedicated worktree</span>
                    <input
                      className="ticket-task__input ticket-task__input--mono"
                      aria-label="Branch"
                      value={draft.branch}
                      onChange={(e) => setDraft({ ...draft, branch: e.target.value, branchTouched: true })}
                    />
                  </label>
                  <div className="ticket-task__field ticket-task__field--model">
                    <span className="ticket-task__label">Model</span>
                    <ModelPicker
                      models={models}
                      modelId={modelId}
                      loading={modelsLoading}
                      providerHeading={providerHeading}
                      onChange={(id) => {
                        setModelId(id);
                        setModelTouched(true);
                      }}
                    />
                    <ModelCatalogStatus state={catalogState} />
                  </div>
                </div>
              )}
              {branchErr && !tc.filing && <p className="ticket-task__error">{branchErr}</p>}
              {project && !project.rootExists && <p className="ticket-task__error">The project's folder is missing — fix it in Settings › Projects.</p>}

              <p className="ticket-task__hint ticket-task__mapping">
                {mapping?.jiraProjectKey ?? ticket.key.split('-')[0]} is mapped to {project?.name ?? 'a project'} in Settings › Jira. The session is named{' '}
                <input
                  className="ticket-task__name"
                  aria-label="Session name"
                  value={draft.sessionName}
                  size={Math.max(8, draft.sessionName.length)}
                  onChange={(e) => setDraft(withSessionName(draft, ticket, settings, e.target.value))}
                />{' '}
                and carries {ticket.key} everywhere it appears.
              </p>
              {nameErr && <p className="ticket-task__error">{nameErr}</p>}

              {plan.shown && !tc.filing && !cohorteDrives && (
                <div className="ticket-task__writes">
                  <span className="ticket-task__eyebrow">When work starts — writes to Jira</span>
                  <div className={plan.disabled ? 'ticket-task__write ticket-task__write--disabled' : 'ticket-task__write'}>
                    <div className="ticket-task__write-text">
                      <span className="ticket-task__write-title">
                        Move {ticket.key} to {plan.to}
                      </span>
                      <span className="ticket-task__write-sub">{plan.note ?? `${plan.from} → ${plan.to}`}</span>
                    </div>
                    <Switch
                      on={!plan.disabled && startTicked}
                      disabled={plan.disabled || submitting}
                      label={`Move ${ticket.key} to ${plan.to}`}
                      onChange={setStartTicked}
                    />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {tc.step === 'confirm' && tc.offer && (
        <div className="through-cohorte__strip">
          <ConfirmStrip root={tc.offer.root} />
        </div>
      )}
      <div className="new-task__footer">
        {tc.result ? (
          <span className="new-task__footer-note new-task__footer-note--error">
            {tc.result.message}
            {tc.result.cohorteId && tc.offer && (
              <>
                {' '}
                <button
                  type="button"
                  className="ticket-task__link"
                  onClick={() => {
                    onClose();
                    openFeature(tc.offer!.root, tc.result!.cohorteId!);
                  }}
                >
                  Open in cohorte
                </button>
              </>
            )}
          </span>
        ) : (
          <span className={submitError ? 'new-task__footer-note new-task__footer-note--error' : 'new-task__footer-note'}>
            {submitError ? submitError.message : tc.filing ? filingFooter(tc.title) : 'Nothing is written to Jira until you start.'}
          </span>
        )}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" shortcut="⌘⏎" onClick={() => void start()} disabled={!canStart} busy={submitting}>
          {ticket ? (tc.filing ? `Take ${ticket.key} with the lead` : `Start work on ${ticket.key}`) : 'Start work'}
        </Button>
      </div>
    </>
  );
}

function EditInSettings({ onClose }: { onClose: () => void }): JSX.Element {
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => {
        onClose();
        requestJiraSettings();
      }}
    >
      Edit in Settings
    </Button>
  );
}
