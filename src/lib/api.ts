import type {
  CohorteActData,
  CohorteActPayload,
  CohorteConfirmCancelPayload,
  CohorteConfirmInputPayload,
  CohorteConfirmStartData,
  CohorteConfirmStartPayload,
  CohorteDetectPayload,
  CohorteDetection,
  CohorteEvent,
  CohorteHealth,
  CohorteMetrics,
  CohorteOpenPayload,
  CohorteRefreshPayload,
  CohorteRootPayload,
  CohorteRun,
  CohorteRunPayload,
  CohorteTicketsData,
  CohorteTicketsPayload,
} from '../../contract/cohorte-native-v4';
import type {
  JiraConnection,
  JiraConnectionId,
  JiraConnectInput,
  JiraEvent,
  JiraHandBackData,
  JiraHandBackInput,
  JiraKeyInput,
  JiraListData,
  JiraListInput,
  JiraProjectRef,
  JiraRenameConnectionInput,
  JiraSettings,
  JiraStartData,
  JiraStartInput,
  JiraStatusesData,
  JiraTicketDetail,
  JiraTicketInput,
  RequestReportInput,
  SetCriterionInput,
  TicketWork,
} from '../../contract/jira-tickets';
import type { CohorteDraftData, CohorteDraftInput, CohorteHostInput, Cp4State, JiraCohorteSettings } from '../../contract/jira-cohorte-bridge';
import type { EpicSnapshot, JiraEpicDetail, JiraEpicInput, JiraEpicRefreshInput, JiraEpicStartInput, JiraEpicsData, JiraEpicsInput } from '../../contract/jira-epic-cohorte';
import type { OpenTargetRequest, OpenTargetResponse } from '../../contract/open-target';
import type { SessionProjectHealthResponse, SessionTrustFolderResponse } from '../../contract/claude-project-health';
import type { ContextBreakdownResponse } from '../../contract/token-viewer';
import { invalidateRequestReplies } from './request-replies';
import type { SessionModelsInput, SessionModelsResponse } from '../../contract/session-engine';
// Typed wrappers over the Tauri session commands + the session event stream.
// Each command resolves a Result<T> (never rejects) per the contract.

import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { AccountId, AdvisorModel, AgentInfo, AgentStep, BlockId, McpServerInfo, PermissionMode, ProjectId, ResponseMode, Result, SessionEvent, SessionId, SessionMeta, SkillInfo, SlashCommandInfo, WorkflowRun, WorkflowRunId } from '../../contract/common';
import type {
    GithubCreateWorktreeRequest,
    GithubCreateWorktreeResponse,
    GithubFetchResponse,
    GithubGetCommitRequest,
    GithubGetCommitResponse,
    GithubGetJobRequest,
    GithubGetJobResponse,
    GithubGetPullRequest,
    GithubGetPullResponse,
    GithubGetStepLogRequest,
    GithubGetStepLogResponse,
    GithubListBranchesResponse,
    GithubListChecksRequest,
    GithubListChecksResponse,
    GithubListCommitsRequest,
    GithubListCommitsResponse,
    GithubListPullsRequest,
    GithubListPullsResponse,
    GithubMergePullRequest,
    GithubMergePullResponse,
    GithubOpenUrlRequest,
    GithubOpenUrlResponse,
    GithubPruneRequest,
    GithubPruneResponse,
    GithubRepoInfoResponse,
    GithubRerunFailedRequest,
    GithubRerunFailedResponse,
    GithubUpdatePullBranchRequest,
    GithubUpdatePullBranchResponse,
    GithubWorktreeDiskUsageResponse,
} from '../../contract/github-page';
import type {
    AccountAddCodexPayload,
    AccountAddCodexResponse,
    AccountAddEndpointPayload,
    AccountAddEndpointResponse,
    AccountAddGrokPayload,
    AccountAddGrokResponse,
    AccountAddPayload,
    AccountAddResponse,
    AccountCliToolsResponse,
    AccountCodexLoginPayload,
    AccountCodexLoginResponse,
    AccountEvent,
    AccountGrokLoginPayload,
    AccountGrokLoginResponse,
    AccountInstallCliPayload,
    AccountInstallCliResponse,
    AccountListResponse,
    AccountLoginAck,
    AccountLoginCancelPayload,
    AccountLoginResizePayload,
    AccountLoginWritePayload,
    AccountRemoveResponse,
    AccountRenameResponse,
    AccountSetDefaultResponse,
    AccountTestEndpointPayload,
    AccountTestEndpointResponse,
    AccountUpdateEndpointPayload,
    AccountUpdateEndpointResponse
} from '../../contract/multi-account';
import type { PermissionDecision, PermissionRule, PermissionTier } from '../../contract/permission-guardrails';
import type {
    GroupId,
    ProjectAssignGroupResponse,
    ProjectAwareSessionCreateRequest,
    ProjectCreateGroupResponse,
    ProjectCreateRequest,
    ProjectListResponse,
    ProjectMeta,
    ProjectRemoveGroupResponse,
    ProjectRenameGroupResponse,
    ProjectStandards,
    ProjectUpdateRequest,
    StandardsRead,
} from '../../contract/projects';
import type { SessionCreateInput } from '../../contract/session-engine';
import type {
    ProfileCreateInput,
    ProfileRemoveInput,
    ProfileUpdateInput,
    SessionProfile
} from '../../contract/session-profiles';
import type { RepoBrief } from '../../contract/session-welcome';
import type { NewSessionRequest, PickDirectoryData } from '../../contract/sessions-sidebar';
import type {
    WorkflowAgentTranscript,
    WorkflowDetail,
    WorkflowDetailEvent,
    WorkflowScript,
} from '../../contract/workflow-details';
import { demoInvoke, demoListen } from '../demo/demo';
// pi-turn-controls §5: session_submit / session_clear_queue payload types.
import type { AgentEvent, AgentTranscript } from '../../contract/agent-tab';
import type { DndState } from '../../contract/audio-cues';
import type {
    CloudAdoptData,
    CloudAdoptRequest,
    CloudEvent,
    CloudListData,
    CloudResolveData,
    CloudResolveRequest,
} from '../../contract/cloud-sessions';
import type { StepDetail, StepDetailPayload } from '../../contract/command-inspect';
import type { GetTranscriptRequest, TranscriptPage } from '../../contract/conversation-view';
import type { CommitResult, DiffEvent, DiffSummary, FileDiff } from '../../contract/diff-view';
import type {
    CloseStreamRequest,
    CloseStreamResponse,
    ConsentRequest,
    ConsentResponse,
    DetectExtensionsRequest,
    DetectExtensionsResponse,
    ExtensionEvent,
    ListExtensionsRequest,
    ListExtensionsResponse,
    OpenStreamRequest,
    OpenStreamResponse,
    PanelRequest,
    PanelResponse,
    SetExtensionEnabledRequest,
    SetExtensionEnabledResponse,
} from '../../contract/extensions';
import type { McpApprovalState, McpAttachRequest, McpDecision, McpRegistryEntry, McpServerDetail } from '../../contract/mcp-panel';
import type { EditorListData, OpenInEditorRequest } from '../../contract/open-in-vscode';
import type {
  EditorCloseRequest,
  EditorCloseResponse,
  EditorEvent,
  EditorFilesRequest,
  EditorFilesResponse,
  EditorOpenExternalRequest,
  EditorOpenExternalResponse,
  EditorOpenRequest,
  EditorOpenResponse,
  EditorSaveRequest,
  EditorSaveResponse,
} from '../../contract/code-editor';
import type {
  EditorBlameRequest,
  EditorBlameResponse,
  EditorReplaceRequest,
  EditorReplaceResponse,
  EditorSearchRequest,
  EditorSearchResponse,
} from '../../contract/code-editor-workspace';
import type {
  LspCancelRequest,
  LspCancelResponse,
  LspEvent,
  LspNotifyRequest,
  LspNotifyResponse,
  LspRequestRequest,
  LspRequestResponse,
  LspStartRequest,
  LspStartResponse,
  LspStatusRequest,
  LspStatusResponse,
  LspStopRequest,
  LspStopResponse,
  LspTrustRequest,
  LspTrustResponse,
} from '../../contract/code-editor-lsp';
import type {
  VsxContributionsResponse,
  VsxDetailsRequest,
  VsxDetailsResponse,
  VsxInstallRequest,
  VsxInstallResponse,
  VsxListResponse,
  VsxSearchRequest,
  VsxSearchResponse,
  VsxSetEnabledRequest,
  VsxSetEnabledResponse,
  VsxUninstallRequest,
  VsxUninstallResponse,
} from '../../contract/code-editor-vsx';
import type { RemoteControlEvent, RemoteControlStatus } from '../../contract/remote-control';
import type { ApplyUpdateResult, CheckUpdateResult } from '../../contract/self-update';
import type {
    Attachment,
    ClearAttachmentsResult,
    ClearScope,
    CommitAttachmentsResult,
    PickAttachmentsResponse,
} from '../../contract/session-attachments';
import type { SessionRenameRequest, SessionRenameResponse } from '../../contract/session-rename';
import type { SessionUpdateSettingsRequest, SessionUpdateSettingsResponse } from '../../contract/session-settings-sheet';
import type { WorktreeProbeData, WorktreeProbeRequest, WorktreeStatusData } from '../../contract/session-worktree';
import type {
    ShellCreatePayload,
    ShellDisposePayload,
    ShellEnsureData,
    ShellEnsurePayload,
    ShellEvent,
    ShellId,
    ShellInfo,
    ShellOwner,
    ShellRenamePayload,
    ShellResizePayload,
    ShellRestartData,
    ShellRestartPayload,
    ShellWritePayload,
} from '../../contract/shell-terminal';
import type {
  DecideInput,
  EditPlanInput,
  FleetState,
  OrchestratorConfig,
  OrchestratorCreateInput,
  OrchestratorEvent,
  OrchestratorIdInput,
  SetLimitsInput,
  SetPausedInput,
  SpawnPlan,
  SpawnRequestState,
  StepInput,
} from '../../contract/orchestrator';
import type { SkillsEvent, SkillsRunRequest } from '../../contract/skills-panel';
import type { AppEvent, UsageRefreshAck, UsageSnapshot } from '../../contract/usage-bar';

// Exported so other invoke sites (e.g. ShellTerminal.tsx, which redefines this
// byte-identically) can share the one wrapper instead of redeclaring it.
// __FRANCOIS_DEMO__ is a compile-time literal (vite.config.ts), so the demo
// branch — and all of src/demo/ — vanishes from a normal build. It must be
// tested inline like this rather than through an imported const; see demo.ts.
export function ipc<T>(cmd: string, args?: object): Promise<T> {
  if (__FRANCOIS_DEMO__) return demoInvoke<T>(cmd, args);
  return invoke<T>(cmd, args as Record<string, unknown> | undefined);
}

/**
 * One subscription helper for every core→frontend stream, so the demo backend
 * has a single seam to intercept. Unwraps Tauri's event envelope; the demo bus
 * hands the payload over directly.
 */
function stream<T>(channel: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  if (__FRANCOIS_DEMO__) return demoListen<T>(channel, cb);
  return listen<T>(channel, (e) => cb(e.payload));
}

// francois:app:setWindowTheme — repaint the native caption bar to match the theme.
export const appSetWindowTheme = (theme: 'light' | 'dark') =>
  ipc<Result<null>>('app_set_window_theme', { theme });

// audio-cues FR-14/FR-20 — OS Do Not Disturb probe. Never rejects on a domain
// failure per FR-15; the frontend TTL cache (sound.ts) treats a transport
// error the same as `Ok`.
export const appDndState = () => ipc<Result<DndState>>('app_dnd_state');

export const sessionList = () => ipc<Result<SessionMeta[]>>('session_list');
// Account-scoped discovery; core owns cache freshness and validation.
export const sessionModels = (input: SessionModelsInput = {}) =>
  ipc<SessionModelsResponse>('session_models', input);
// projects FR-19: session_create gained an optional projectId, stored verbatim —
// the frontend (NewSessionModal) resolves the project and applies its defaults.
// session-worktree: session_create also gained an optional `worktree` (spec §5),
// sourced from the canonical SessionCreateInput field rather than re-declared here.
// session-profiles FR-15: session_create also gained systemPrompt/extraArgs/profileId —
// the frontend sends the RESOLVED (post-edit) values plus the profile id, and the core
// snapshots the profile's name from the registry itself.
// response-mode FR-17: and an optional responseMode — omitted for 'default', which
// IS the absence of an instruction rather than an instruction to be normal.
// pi-skills-capabilities §5: and an optional resourcePolicy — REQUIRED by the
// core for a Pi account (INVALID_INPUT otherwise); the New Session form only
// ever sends it for a Pi account (PiPolicyField).
// pi-models-metrics FR-4: `modelId` widened to optional here — a Pi account
// sends `runtimeModel` (SessionCreateInput's own field) INSTEAD, never both;
// `NewSessionRequest.modelId` stays required for every other caller of that
// shared shape.
// session-env: and an optional `env` (allow-listed HAMEAU_* keys only — the core
// refuses anything else with SESSION_ENV_DENIED). No UI sends it yet.
export const sessionCreate = (
  req: Omit<NewSessionRequest, 'modelId'> & { modelId?: string } &
    Pick<ProjectAwareSessionCreateRequest, 'projectId'> &
    Pick<SessionCreateInput, 'worktree' | 'systemPrompt' | 'extraArgs' | 'profileId' | 'responseMode' | 'resourcePolicy' | 'piProfile' | 'runtimeModel' | 'env'>,
) => ipc<Result<SessionMeta>>('session_create', req);
export const sessionRemove = (sessionId: SessionId) => ipc<Result<null>>('session_remove', { sessionId });
// session-rename §5: mutate a session's display name. The core validates/cleans it
// (FR-1) and emits session.meta — the frontend's single update path (FR-13).
export const sessionRename = (req: SessionRenameRequest) => ipc<SessionRenameResponse>('session_rename', req);
// session-settings-sheet §5: one atomic patch of changed keys — validate all →
// write all → persist once → emit ONE session.meta (FR-2). The frontend's
// single update path is that event, same as every switch verb; this Result is
// read only to surface a failure (or the no-op-success meta on an empty patch).
export const sessionUpdateSettings = (req: SessionUpdateSettingsRequest) =>
  ipc<SessionUpdateSettingsResponse>('session_update_settings', req);
// session-worktree §5: probe a candidate cwd for worktree isolation (FR-1).
export const sessionWorktreeProbe = (req: WorktreeProbeRequest) =>
  ipc<Result<WorktreeProbeData>>('session_worktree_probe', req);
// session-worktree §5: dirty/unpushed check before offering removal (FR-18).
export const sessionWorktreeStatus = (sessionId: SessionId) =>
  ipc<Result<WorktreeStatusData>>('session_worktree_status', { sessionId });
// session-worktree §5: `git worktree remove` + prune; never deletes the branch (FR-20).
// `force` removes a dirty/unpushed worktree anyway (uncommitted files are lost).
export const sessionWorktreeRemove = (sessionId: SessionId, force = false) =>
  ipc<Result<null>>('session_worktree_remove', { sessionId, force });
export const sessionPickDirectory = () => ipc<Result<PickDirectoryData>>('session_pick_directory');
export const sessionSend = (sessionId: SessionId, blockId: string, text: string) =>
  ipc<Result<{ queued: boolean; queuePosition?: number }>>('session_send', { sessionId, blockId, text });
// transcript-perf FR-17/19: retract a still-queued prompt before the turn
// drains it. `removed: false` means the turn already drained it (or it was
// never queued) — the caller leaves the composer alone.
export const sessionUnqueue = (sessionId: SessionId, blockId: string) =>
  ipc<Result<{ removed: boolean }>>('session_unqueue', { sessionId, blockId });
// Kill the running turn (⌃C). No-op if the session isn't running (core FR-23).
// Close frontend reply authority before interrupt can race an approval click.
export const sessionInterrupt = (sessionId: SessionId) => {
  invalidateRequestReplies(sessionId);
  return ipc<Result<null>>('session_interrupt', { sessionId });
};
// session-attachments (§5.2). Request/response only — no event channel. Each call
// resolves a Result; a refusal (too large, folder, io) is ok:false per file, so a
// multi-file drop keeps its successes (FR-9).
export const sessionAttachFile = (sessionId: SessionId, path: string) =>
  ipc<Result<Attachment>>('session_attach_file', { sessionId, path });
export const sessionAttachClipboardImage = (sessionId: SessionId, mime: string, dataBase64: string) =>
  ipc<Result<Attachment>>('session_attach_clipboard_image', { sessionId, mime, dataBase64 });
/**
 * Opens the native multi-select dialog IN THE CORE. Successes and per-file
 * refusals travel together (FR-9); a cancel is ok:true with both arrays empty.
 */
export const sessionPickAttachments = (sessionId: SessionId) =>
  ipc<Result<PickAttachmentsResponse>>('session_pick_attachments', { sessionId });
/** FR-13: deletes the copy immediately; a copied:false origin is never touched. */
export const sessionReleaseAttachment = (sessionId: SessionId, attachmentId: string) =>
  ipc<Result<null>>('session_release_attachment', { sessionId, attachmentId });
/** FR-15: refs present in the sent text become 'sent'; the rest are released. */
export const sessionCommitAttachments = (sessionId: SessionId, text: string) =>
  ipc<Result<CommitAttachmentsResult>>('session_commit_attachments', { sessionId, text });
/** FR-18: sweeps a session's or a whole project's attachments dirs. */
export const sessionClearAttachments = (scope: ClearScope) =>
  ipc<Result<ClearAttachmentsResult>>('session_clear_attachments', { scope });

// open-in-vscode (§5). App-scoped detection (FR-1) + a fire-and-forget launch
// (FR-8/12: no session mutation, no event, no disk write — observable only as a
// running process).
export const sessionEditorList = () => ipc<Result<EditorListData>>('session_editor_list');
export const sessionOpenInEditor = (req: OpenInEditorRequest) =>
  ipc<Result<null>>('session_open_in_editor', req);

// code-editor (§5, francois:editor:*). A root is always named (FR-3) — never a path.
export const editorFiles = (req: EditorFilesRequest) => ipc<EditorFilesResponse>('editor_files', req);
export const editorOpen = (req: EditorOpenRequest) => ipc<EditorOpenResponse>('editor_open', req);
export const editorSave = (req: EditorSaveRequest) => ipc<EditorSaveResponse>('editor_save', req);
export const editorClose = (req: EditorCloseRequest) => ipc<EditorCloseResponse>('editor_close', req);
export const editorOpenExternal = (req: EditorOpenExternalRequest) =>
  ipc<EditorOpenExternalResponse>('editor_open_external', req);
// code-editor-workspace (§5): search & replace in files, inline blame.
export const editorSearch = (req: EditorSearchRequest) => ipc<EditorSearchResponse>('editor_search', req);
export const editorReplace = (req: EditorReplaceRequest) => ipc<EditorReplaceResponse>('editor_replace', req);
export const editorBlame = (req: EditorBlameRequest) => ipc<EditorBlameResponse>('editor_blame', req);
// code-editor-lsp (§5, francois:lsp:*): language servers per (root, language).
export const lspStatus = (req: LspStatusRequest) => ipc<LspStatusResponse>('lsp_status', req);
export const lspTrust = (req: LspTrustRequest) => ipc<LspTrustResponse>('lsp_trust', req);
export const lspStart = (req: LspStartRequest) => ipc<LspStartResponse>('lsp_start', req);
export const lspStop = (req: LspStopRequest) => ipc<LspStopResponse>('lsp_stop', req);
export const lspRequest = (req: LspRequestRequest) => ipc<LspRequestResponse>('lsp_request', req);
export const lspCancel = (req: LspCancelRequest) => ipc<LspCancelResponse>('lsp_cancel', req);
export const lspNotify = (req: LspNotifyRequest) => ipc<LspNotifyResponse>('lsp_notify', req);

// code-editor-vsx (§5, francois:vsx:*): declarative VS Code extensions from Open VSX.
export const vsxSearch = (req: VsxSearchRequest) => ipc<VsxSearchResponse>('vsx_search', req);
export const vsxDetails = (req: VsxDetailsRequest) => ipc<VsxDetailsResponse>('vsx_details', req);
export const vsxInstall = (req: VsxInstallRequest) => ipc<VsxInstallResponse>('vsx_install', req);
export const vsxUninstall = (req: VsxUninstallRequest) => ipc<VsxUninstallResponse>('vsx_uninstall', req);
export const vsxSetEnabled = (req: VsxSetEnabledRequest) => ipc<VsxSetEnabledResponse>('vsx_set_enabled', req);
export const vsxList = () => ipc<VsxListResponse>('vsx_list');
export const vsxContributions = () => ipc<VsxContributionsResponse>('vsx_contributions');

// transcript-scale FR-5/FR-9: `before`/`limit` page backwards; omitted ⇒ the
// live tail the core holds in memory. `limit` is clamped by the core to
// 1..=500 (default 200) — never an INVALID_INPUT.
export const getTranscript = (sessionId: SessionId, page?: { before?: BlockId; limit?: number }) =>
  ipc<Result<TranscriptPage>>('conversation_get_transcript', { sessionId, ...page } satisfies GetTranscriptRequest);
// command-inspect FR-11: resolves one settled step's record by (sessionId, blockId). Never rides
// an event — pulled lazily on first open (FR-13), and memoized by the caller for the session's life.
export const stepDetail = (sessionId: SessionId, blockId: BlockId) =>
  ipc<Result<StepDetail>>('conversation_step_detail', { sessionId, blockId } satisfies StepDetailPayload);
export const sessionAnswerQuestion = (sessionId: SessionId, blockId: string, answers: Record<string, string>) =>
  ipc<Result<null>>('session_answer_question', { sessionId, blockId, answers });
// permission-guardrails (§5.1). decide answers a parked approval card; the other
// four are the rules editor and each RETURNS THE FRESHLY RE-READ LIST (FR-18),
// so the editor never renders a stale view.
export const permissionsDecide = (
  sessionId: SessionId,
  blockId: string,
  decision: PermissionDecision,
  tier?: PermissionTier,
) => ipc<Result<null>>('permissions_decide', { sessionId, blockId, decision, tier });
export const permissionsList = (sessionId: SessionId) =>
  ipc<Result<PermissionRule[]>>('permissions_list', { sessionId });
export const permissionsSetEnabled = (sessionId: SessionId, ruleId: string, enabled: boolean) =>
  ipc<Result<PermissionRule[]>>('permissions_set_enabled', { sessionId, ruleId, enabled });
export const permissionsRemove = (sessionId: SessionId, ruleId: string) =>
  ipc<Result<PermissionRule[]>>('permissions_remove', { sessionId, ruleId });
export const permissionsSetTier = (sessionId: SessionId, ruleId: string, tier: PermissionTier) =>
  ipc<Result<PermissionRule[]>>('permissions_set_tier', { sessionId, ruleId, tier });

// projects (§5.3). Six commands, no event channel: every mutation resolves with
// the new state. getStandards/setStandards read and write the managed block in
// <root>/CLAUDE.md; setStandards resolves a FRESH RE-READ of the file (FR-16),
// never the payload it was given.
// project-groups §5: project_list's response shape changed from ProjectMeta[]
// to { projects, groups } (ProjectRegistrySnapshot) — every caller updated.
export const projectList = () => ipc<ProjectListResponse>('project_list');
export const projectCreate = (req: ProjectCreateRequest) => ipc<Result<ProjectMeta>>('project_create', req);
export const projectUpdate = (req: ProjectUpdateRequest) => ipc<Result<ProjectMeta>>('project_update', req);
export const projectRemove = (projectId: ProjectId) => ipc<Result<null>>('project_remove', { projectId });
export const projectGetStandards = (projectId: ProjectId) =>
  ipc<Result<StandardsRead>>('project_get_standards', { projectId });
export const projectSetStandards = (projectId: ProjectId, standards: ProjectStandards) =>
  ipc<Result<StandardsRead>>('project_set_standards', { projectId, standards });
// session-welcome: the SESSION header's repo facts. Read-only, keyed by session
// because the core owns the cwd (and the git routing that follows from it).
export const projectRepoBrief = (sessionId: SessionId) =>
  ipc<Result<RepoBrief>>('project_repo_brief', { sessionId });

// project-groups (§5). Four commands, no event channel: every mutation
// resolves with the new state, same pattern as the rest of the project domain.
export const projectCreateGroup = (name: string) =>
  ipc<ProjectCreateGroupResponse>('project_create_group', { name });
export const projectRenameGroup = (groupId: GroupId, name: string) =>
  ipc<ProjectRenameGroupResponse>('project_rename_group', { groupId, name });
export const projectRemoveGroup = (groupId: GroupId) =>
  ipc<ProjectRemoveGroupResponse>('project_remove_group', { groupId });
export const projectAssignGroup = (projectId: ProjectId, groupId: GroupId | null) =>
  ipc<ProjectAssignGroupResponse>('project_assign_group', { projectId, groupId });

// session-profiles (§5.2). Four commands, no event channel: every mutation is
// initiated by this frontend and resolves with the new state (spec §5 preamble).
// pi-migration-rollout §5: create/update now take the SessionProfile union
// (ProfileCreateInput/ProfileUpdateInput), and a fifth command — copyToPi —
// spins a reviewed Pi copy off a legacy profile (FR-4) without touching it.
export const profilesList = () => ipc<Result<SessionProfile[]>>('profiles_list');
export const profilesCreate = (req: ProfileCreateInput) => ipc<Result<SessionProfile>>('profiles_create', req);
export const profilesUpdate = (req: ProfileUpdateInput) => ipc<Result<SessionProfile>>('profiles_update', req);
export const profilesRemove = (req: ProfileRemoveInput) => ipc<Result<null>>('profiles_remove', req);

// slash-menu FR-1/4: merged per-session command registry (francois:session:listCommands)
export const sessionListCommands = (sessionId: SessionId) =>
  ipc<Result<SlashCommandInfo[]>>('session_list_commands', { sessionId });

export const sessionSwitchModel = (sessionId: SessionId, modelId: string) =>
  ipc<Result<SessionMeta>>('session_switch_model', { sessionId, modelId });
// session-permission-mode FR-1: the twin of sessionSwitchModel above — sets
// SessionMeta.permissionMode for the session's NEXT turn (FR-6: a running
// turn is unaffected). The frontend's only update path is the session.meta
// event that accompanies this Result (FR-12); the Result itself is used only
// to surface a failure (FR-13).
export const sessionSwitchPermissionMode = (sessionId: SessionId, mode: PermissionMode) =>
  ipc<Result<SessionMeta>>('session_switch_permission_mode', { sessionId, mode });
// rework-top-bar (design 11c): the third member of the switch family — the effort
// level lives INSIDE the model row of the run chip's panel, because effort is a
// property of the model rather than a setting beside it. `null` clears it and hands
// the model back its own default. Same update path as its two siblings: the
// accompanying session.meta event, never the Result.
export const sessionSwitchEffort = (sessionId: SessionId, effort: string | null) =>
  ipc<Result<SessionMeta>>('session_switch_effort', { sessionId, effort });
// advisor-switch: Claude Code's server-side advisor for the session's NEXT turn.
// `null` clears the override so the account's own `advisorModel` setting applies;
// 'off' disables it. Same single update path: the accompanying session.meta event.
export const sessionSwitchAdvisor = (sessionId: SessionId, advisorModel: AdvisorModel | null) =>
  ipc<Result<SessionMeta>>('session_switch_advisor', { sessionId, advisorModel });
// response-mode FR-2: the fourth member of the switch family — HOW the model is
// told to write, from the next turn on (FR-4: a running turn is unaffected). The
// `mode` is re-validated by the core, so this wrapper's narrowing is a convenience
// and never the check (FR-3). Same single update path as its siblings: the
// accompanying session.meta event, never this Result (FR-18) — which is read only
// to surface a failure inline.
export const sessionSwitchResponseMode = (sessionId: SessionId, mode: ResponseMode) =>
  ipc<Result<SessionMeta>>('session_switch_response_mode', { sessionId, mode });
export const sessionOpenRequestUrl = (req: import('../../contract/permission-guardrails').OpenRequestUrlRequest) => ipc<Result<null>>('session_open_request_url', { sessionId: req.sessionId, blockId: req.blockId });
export const sessionCompact = (sessionId: SessionId) => ipc<Result<null>>('session_compact', { sessionId });
export const sessionClear = (sessionId: SessionId) => ipc<Result<null>>('session_clear', { sessionId });

export const agentsList = (sessionId: SessionId) => ipc<Result<AgentInfo[]>>('agents_list', { sessionId });
export const agentsDispatch = (sessionId: SessionId, task: string) =>
  ipc<Result<{ agentId: string }>>('agents_dispatch', { sessionId, task });
export const agentsKill = (agentId: string) => ipc<Result<null>>('agents_kill', { agentId });
// async-agents §5: the agent's activity trail (≤200 steps, FR-12 window).
export const agentsActivity = (agentId: string) =>
  ipc<Result<AgentStep[]>>('agents_activity', { agentId });
// agent-tab §5: the agent's OWN transcript (≤400 blocks, FR-5 window) + the
// count evicted past it — what the dynamic agent tab renders.
export const agentsTranscript = (agentId: string) =>
  ipc<Result<AgentTranscript>>('agents_transcript', { agentId });

// workflow-panel §5: this session's `Workflow` runs, in first-seen order. The
// panel is read-only — a run is dispatched by the assistant during a turn, so
// there is no create/stop verb to wrap here.
export const workflowsList = (sessionId: SessionId) =>
  ipc<Result<WorkflowRun[]>>('workflows_list', { sessionId });

// workflow-details §5: what the run's DIRECTORY says — its agents, their spans
// and tokens, and any ask attributed to the run. `detail` also starts the core's
// filesystem watch (FR-6), so the live stream below follows from this one call.
export const workflowsDetail = (runId: WorkflowRunId) =>
  ipc<Result<WorkflowDetail>>('workflows_detail', { runId });
/** FR-8: one agent's own transcript, in the agent-tab block vocabulary. */
export const workflowsAgent = (runId: WorkflowRunId, agentId: string) =>
  ipc<Result<WorkflowAgentTranscript>>('workflows_agent', { runId, agentId });
/** FR-9: the script the harness wrote to disk, capped at 200 KB. */
export const workflowsScript = (runId: WorkflowRunId) =>
  ipc<Result<WorkflowScript>>('workflows_script', { runId });

// orchestrator (§5). Snake_case Tauri commands per the repo's binding (the spec's camelCase
// verbs are the logical channel names). Every fleet change also arrives as fleet.update.
export const orchestratorCreate = (input: OrchestratorCreateInput) =>
  ipc<Result<SessionMeta>>('orchestrator_create', input);
export const orchestratorConfig = (input: OrchestratorIdInput) =>
  ipc<Result<OrchestratorConfig>>('orchestrator_config', input);
export const orchestratorFleet = (input: OrchestratorIdInput) =>
  ipc<Result<FleetState>>('orchestrator_fleet', input);
export const orchestratorEditPlan = (input: EditPlanInput) =>
  ipc<Result<SpawnPlan>>('orchestrator_edit_plan', input);
export const orchestratorDecide = (input: DecideInput) =>
  ipc<Result<SpawnRequestState>>('orchestrator_decide', input);
export const orchestratorStartNow = (input: StepInput) =>
  ipc<Result<FleetState>>('orchestrator_start_now', input);
/** jira-epic-cohorte FR-43a: relaunch a failed ticket's drive (`cohorte autopilot <id> --detach`). */
export const orchestratorRetryStep = (input: StepInput) =>
  ipc<Result<FleetState>>('orchestrator_retry_step', input);
export const orchestratorDropStep = (input: StepInput) =>
  ipc<Result<FleetState>>('orchestrator_drop_step', input);
export const orchestratorSetPaused = (input: SetPausedInput) =>
  ipc<Result<FleetState>>('orchestrator_set_paused', input);
export const orchestratorStopAll = (input: OrchestratorIdInput) =>
  ipc<Result<FleetState>>('orchestrator_stop_all', input);
export const orchestratorSetLimits = (input: SetLimitsInput) =>
  ipc<Result<FleetState>>('orchestrator_set_limits', input);

/** Subscribe to francois://orchestrator/event (fleet.update, orchestrator §5). */
export function onOrchestratorEvent(cb: (e: OrchestratorEvent) => void): Promise<UnlistenFn> {
  return stream<OrchestratorEvent>('francois://orchestrator/event', cb);
}

/** Subscribe to francois://workflows/event (workflow.detail, FR-6/FR-23). */
export function onWorkflowEvent(cb: (e: WorkflowDetailEvent) => void): Promise<UnlistenFn> {
  return stream<WorkflowDetailEvent>('francois://workflows/event', cb);
}

/** Subscribe to francois://agents/event (agent.block, agent-tab FR-8). */
export function onAgentEvent(cb: (e: AgentEvent) => void): Promise<UnlistenFn> {
  return stream<AgentEvent>('francois://agents/event', cb);
}

export const mcpList = (sessionId: SessionId) => ipc<Result<McpServerInfo[]>>('mcp_list', { sessionId });
export const mcpDetail = (sessionId: SessionId, name: string) => ipc<Result<McpServerDetail>>('mcp_detail', { sessionId, name });
export const mcpReconnect = (sessionId: SessionId, name: string) => ipc<Result<null>>('mcp_reconnect', { sessionId, name });
export const mcpDetach = (sessionId: SessionId, name: string) => ipc<Result<null>>('mcp_detach', { sessionId, name });
export const mcpRegistry = () => ipc<Result<McpRegistryEntry[]>>('mcp_registry');
export const mcpAttach = (sessionId: SessionId, entry: McpAttachRequest) =>
  ipc<Result<null>>('mcp_attach', { sessionId, entry });
// claude-project-health: folder trust as `claude -p` reads it + Cohorte guard
// interpreter check. `sessionTrustFolder` writes the account's .claude.json —
// only ever from an explicit click.
export const sessionProjectHealth = (sessionId: SessionId) =>
  ipc<SessionProjectHealthResponse>('session_project_health', { sessionId });
export const sessionTrustFolder = (sessionId: SessionId) =>
  ipc<SessionTrustFolderResponse>('session_trust_folder', { sessionId });

// token-viewer FR-12: the context window broken down by category, measured by a
// short-lived `claude -p` probe. `refresh: false` reuses a fresh core cache.
export const sessionContextBreakdown = (sessionId: SessionId, refresh = false) =>
  ipc<Result<ContextBreakdownResponse>>('session_context_breakdown', { sessionId, refresh });

export const mcpApprovals = (sessionId: SessionId) => ipc<Result<McpApprovalState>>('mcp_approvals', { sessionId });
export const mcpDecide = (sessionId: SessionId, decision: McpDecision) =>
  ipc<Result<McpApprovalState>>('mcp_decide', { sessionId, ...decision });

export const skillsList = (sessionId: SessionId) => ipc<Result<SkillInfo[]>>('skills_list', { sessionId });
export const skillsInstall = (sessionId: SessionId, name: string) => ipc<Result<null>>('skills_install', { sessionId, name });
// pi-skills-capabilities §5 / pr-142 §6: `invocation`/`delivery` REQUIRED for a
// Pi session, ignored by every other runtime — every caller builds the whole
// request with skills-run.ts's buildSkillsRunRequest (which carries the LISTED
// entry's own `invocation`, never the derived `name` alone), so it's safe to
// send them unconditionally rather than branching on agentRuntime.
export const skillsRun = (request: SkillsRunRequest) => ipc<Result<null>>('skills_run', request);

/** Subscribe to francois://skills/event (skills.changed). */
export function onSkillsEvent(cb: (e: SkillsEvent) => void): Promise<UnlistenFn> {
  return stream<SkillsEvent>('francois://skills/event', cb);
}

export const diffGetSummary = (sessionId: SessionId) => ipc<Result<DiffSummary>>('diff_get_summary', { sessionId });
export const diffGetFileDiff = (sessionId: SessionId, path: string) =>
  ipc<Result<FileDiff>>('diff_get_file_diff', { sessionId, path });
export const diffStageAll = (sessionId: SessionId) => ipc<Result<null>>('diff_stage_all', { sessionId });
export const diffCommit = (sessionId: SessionId, message: string, paths: string[] = []) =>
  ipc<Result<CommitResult>>('diff_commit', { sessionId, message, paths });

/** Subscribe to francois://diff/event (diff.changed). */
export function onDiffEvent(cb: (e: DiffEvent) => void): Promise<UnlistenFn> {
  return stream<DiffEvent>('francois://diff/event', cb);
}

// usage-bar (app domain, app-scoped plan limits). getUsage NEVER triggers a probe
// (FR-22); refreshUsage only acks — the result always arrives as a usage.state event.
// multi-account FR-27: both take an optional accountId; omitted means the payload
// itself is omitted (undefined), which the core reads as "the isDefault account".
export const appGetUsage = (accountId?: AccountId) =>
  ipc<Result<UsageSnapshot>>('app_get_usage', accountId ? { accountId } : undefined);
export const appRefreshUsage = (accountId?: AccountId) =>
  ipc<Result<UsageRefreshAck>>('app_refresh_usage', accountId ? { accountId } : undefined);

// self-update (§5). No payload either way, and NO event channel — the frontend
// drives both calls: once at shell mount (FR-7, silent) and on demand from the
// palette (FR-9). `app_apply_update` acks BEFORE the core starts shutting down
// (FR-16), so a refusal (UPDATE_BLOCKED / UPDATE_APPLY_FAILED) always reaches
// the webview.
export const appCheckUpdate = () => ipc<CheckUpdateResult>('app_check_update');
export const appApplyUpdate = () => ipc<ApplyUpdateResult>('app_apply_update');

/** Subscribe to francois://app/event (usage.state, extensible tagged union). */
export function onAppEvent(cb: (e: AppEvent) => void): Promise<UnlistenFn> {
  return stream<AppEvent>('francois://app/event', cb);
}

// multi-account (§5). Registry mutations resolve the FRESH re-read list (like
// permission-guardrails), so the caller never re-derives it from a stale copy.
// account:add starts (or FR-17 re-runs) an in-app login PTY; its bytes/outcome
// arrive on the shared francois://account/event stream, not the response.
export const accountList = () => ipc<AccountListResponse>('account_list');
export const accountAdd = (payload: AccountAddPayload = {}) => ipc<AccountAddResponse>('account_add', payload);
export const accountLoginWrite = (payload: AccountLoginWritePayload) => ipc<AccountLoginAck>('account_login_write', payload);
export const accountLoginResize = (payload: AccountLoginResizePayload) => ipc<AccountLoginAck>('account_login_resize', payload);
export const accountLoginCancel = (payload: AccountLoginCancelPayload) => ipc<AccountLoginAck>('account_login_cancel', payload);
export const accountRename = (accountId: AccountId, label: string) =>
  ipc<AccountRenameResponse>('account_rename', { accountId, label });
export const accountSetDefault = (accountId: AccountId) =>
  ipc<AccountSetDefaultResponse>('account_set_default', { accountId });
export const accountRemove = (accountId: AccountId) => ipc<AccountRemoveResponse>('account_remove', { accountId });
// multi-provider-endpoint (§5). Endpoint accounts add/update resolve the same
// FRESH re-read list every other mutation does; test is stateless (FR-9) and
// never touches the registry, so it carries no such list.
export const accountAddEndpoint = (payload: AccountAddEndpointPayload) =>
  ipc<AccountAddEndpointResponse>('account_add_endpoint', payload);
export const accountUpdateEndpoint = (payload: AccountUpdateEndpointPayload) =>
  ipc<AccountUpdateEndpointResponse>('account_update_endpoint', payload);
export const accountTestEndpoint = (payload: AccountTestEndpointPayload) =>
  ipc<AccountTestEndpointResponse>('account_test_endpoint', payload);
// multi-provider-codex (§5). `addCodex` resolves the same fresh list every other
// mutation does; `codexLogin` resolves as soon as the browser round-trip starts
// and the row's `signedIn` arrives later on account.list.
export const accountAddCodex = (payload: AccountAddCodexPayload) =>
  ipc<AccountAddCodexResponse>('account_add_codex', payload);
export const accountCodexLogin = (payload: AccountCodexLoginPayload) =>
  ipc<AccountCodexLoginResponse>('account_codex_login', payload);
// multi-provider-grok FR-20/FR-21. Same shape as the Codex pair above:
// `addGrok` resolves the fresh list, `grokLogin` resolves as soon as the
// browser round-trip starts and `signedIn` arrives later on account.list.
export const accountAddGrok = (payload: AccountAddGrokPayload) =>
  ipc<AccountAddGrokResponse>('account_add_grok', payload);
export const accountGrokLogin = (payload: AccountGrokLoginPayload) =>
  ipc<AccountGrokLoginResponse>('account_grok_login', payload);
// The vendor CLIs the login routes are driven by. `cliTools` re-probes PATH on
// every call (never cached — installing one in a terminal is the normal case);
// `installCli` resolves as soon as `npm i -g` is spawned, and its output plus
// its outcome arrive on the shared francois://account/event stream.
export const accountCliTools = () => ipc<AccountCliToolsResponse>('account_cli_tools');
export const accountInstallCli = (payload: AccountInstallCliPayload) =>
  ipc<AccountInstallCliResponse>('account_install_cli', payload);

/** Subscribe to francois://account/event (account.list + the login sub-stream). */
export function onAccountEvent(cb: (e: AccountEvent) => void): Promise<UnlistenFn> {
  return stream<AccountEvent>('francois://account/event', cb);
}

// Remote control uses the session's native runtime: Claude's owned PTY or
// Codex's existing App Server connection. Native status events and command
// responses share the same reducer; Codex returns a manual pairing code.
export const remoteStart = (sessionId: SessionId, name?: string) =>
  ipc<Result<RemoteControlStatus>>('remote_start', { sessionId, name });
export const remoteStop = (sessionId: SessionId) =>
  ipc<Result<RemoteControlStatus>>('remote_stop', { sessionId });
export const remoteGet = (sessionId: SessionId) =>
  ipc<Result<RemoteControlStatus>>('remote_get', { sessionId });

/** Subscribe to francois://remote/event (remote.status). */
export function onRemoteEvent(cb: (e: RemoteControlEvent) => void): Promise<UnlistenFn> {
  return stream<RemoteControlEvent>('francois://remote/event', cb);
}

// cloud-sessions (§5). Francois ADOPTS a Claude Code on the web session — a
// one-way pull that ends as an ordinary local session. `cloud_list` is a
// convenience that degrades to `{ sessions: [], degraded: true }` rather than
// failing (FR-2), so only the auth refusals ever resolve ok:false; `cloud_adopt`
// resolves once the adoption finished — its progress arrives on the event
// channel below (FR-7), which is what the modal renders instead of a spinner.
export const cloudList = (accountId?: AccountId) =>
  ipc<Result<CloudListData>>('cloud_list', accountId ? { accountId } : undefined);
export const cloudResolve = (req: CloudResolveRequest) => ipc<Result<CloudResolveData>>('cloud_resolve', req);
export const cloudAdopt = (req: CloudAdoptRequest) => ipc<Result<CloudAdoptData>>('cloud_adopt', req);

/** Subscribe to francois://cloud/event (cloud.adopt). */
export function onCloudEvent(cb: (e: CloudEvent) => void): Promise<UnlistenFn> {
  return stream<CloudEvent>('francois://cloud/event', cb);
}

// multiple-shells (§5). The domain is keyed by ShellId end to end — every
// call below addresses a shell directly, never a session's "the" shell.
export const shellEnsure = (payload: ShellEnsurePayload) => ipc<Result<ShellEnsureData>>('shell_ensure', payload);
// unbound-panes FR-6: a shell's owner is a union now — `shellCreate` takes it
// directly rather than assuming a session.
export const shellCreate = (owner: ShellOwner, options?: Pick<ShellCreatePayload, 'runtime'>) =>
  ipc<Result<ShellInfo>>('shell_create', { owner, ...options } satisfies ShellCreatePayload);
export const shellRestart = (shellId: ShellId) =>
  ipc<Result<ShellRestartData>>('shell_restart', { shellId } satisfies ShellRestartPayload);
export const shellRename = (shellId: ShellId, name: string) =>
  ipc<Result<ShellInfo>>('shell_rename', { shellId, name } satisfies ShellRenamePayload);
export const shellDispose = (shellId: ShellId) =>
  ipc<Result<void>>('shell_dispose', { shellId } satisfies ShellDisposePayload);
export const shellWrite = (shellId: ShellId, data: string) =>
  ipc<Result<void>>('shell_write', { shellId, data } satisfies ShellWritePayload);
export const shellResize = (shellId: ShellId, cols: number, rows: number) =>
  ipc<Result<void>>('shell_resize', { shellId, cols, rows } satisfies ShellResizePayload);

// extensions (§5, amended by extension-install §5). Seven commands + one event
// channel. `setEnabled`, `detect` and `consent` all resolve the FULL refreshed
// list rather than an ack (FR-8/FR-57/FR-16), so the frontend never re-queries
// to learn what changed. extension-install FR-24 removed `probe`/`launch` —
// no panel mutates anything anymore.
export const extensionsList = (req: ListExtensionsRequest) =>
  ipc<ListExtensionsResponse>('extensions_list', req);
export const extensionsSetEnabled = (req: SetExtensionEnabledRequest) =>
  ipc<SetExtensionEnabledResponse>('extensions_set_enabled', req);
export const extensionsDetect = (req: DetectExtensionsRequest) =>
  ipc<DetectExtensionsResponse>('extensions_detect', req);
export const extensionsPanel = (req: PanelRequest) => ipc<PanelResponse>('extensions_panel', req);
export const extensionsOpenStream = (req: OpenStreamRequest) =>
  ipc<OpenStreamResponse>('extensions_open_stream', req);
export const extensionsCloseStream = (req: CloseStreamRequest) =>
  ipc<CloseStreamResponse>('extensions_close_stream', req);
// extension-install FR-16 — the only way `enabled` becomes true for a
// `never`/`stale` extension.
export const extensionsConsent = (req: ConsentRequest) => ipc<ConsentResponse>('extensions_consent', req);

/** Subscribe to francois://extensions/event (the log-tail stream, FR-44). */
export function onExtensionEvent(cb: (e: ExtensionEvent) => void): Promise<UnlistenFn> {
  return stream<ExtensionEvent>('francois://extensions/event', cb);
}

/** code-editor FR-12: subscribe to francois://editor/event (editor.changed / editor.deleted). */
export function onEditorEvent(cb: (e: EditorEvent) => void): Promise<UnlistenFn> {
  return stream<EditorEvent>('francois://editor/event', cb);
}

/** code-editor-lsp FR-16: subscribe to francois://lsp/event (lsp.status / lsp.diagnostics / lsp.progress). */
export function onLspEvent(cb: (e: LspEvent) => void): Promise<UnlistenFn> {
  return stream<LspEvent>('francois://lsp/event', cb);
}

/** Subscribe to francois://shell/event (shell.data / shell.exit). */
export function onShellEvent(cb: (e: ShellEvent) => void): Promise<UnlistenFn> {
  return stream<ShellEvent>('francois://shell/event', cb);
}

/** Subscribe to the core→frontend session event stream. */
export function onSessionEvent(cb: (e: SessionEvent) => void): Promise<UnlistenFn> {
  return stream<SessionEvent>('francois://session/event', cb);
}

// ---------- cohorte-native-v4 (francois:cohorte:*) ----------

export const cohorteDetect = (p: CohorteDetectPayload) => ipc<Result<CohorteDetection>>('cohorte_detect', p);
export const cohorteRefresh = (p: CohorteRefreshPayload = {}) => ipc<Result<void>>('cohorte_refresh', p);
export const cohorteTickets = (p: CohorteTicketsPayload) => ipc<Result<CohorteTicketsData>>('cohorte_tickets', p);
export const cohorteHealth = (p: CohorteRootPayload) => ipc<Result<CohorteHealth>>('cohorte_health', p);
export const cohorteMetrics = (p: CohorteRootPayload) => ipc<Result<CohorteMetrics>>('cohorte_metrics', p);
export const cohorteRun = (p: CohorteRunPayload) => ipc<Result<CohorteRun | null>>('cohorte_run', p);
/** cohorte-lisible CL-8: the feature's spec or its drive's log, in the first detected IDE. */
export const cohorteOpen = (p: CohorteOpenPayload) => ipc<Result<null>>('cohorte_open', p);
export const cohorteAct = (p: CohorteActPayload) => ipc<Result<CohorteActData>>('cohorte_act', p);
export const cohorteConfirmStart = (p: CohorteConfirmStartPayload) => ipc<Result<CohorteConfirmStartData>>('cohorte_confirm_start', p);
/** FR-15/FR-16: the ONLY write path to a confirmation PTY — one caller, the card's typed-answer field. */
export const cohorteConfirmInput = (p: CohorteConfirmInputPayload) => ipc<Result<void>>('cohorte_confirm_input', p);
export const cohorteConfirmCancel = (p: CohorteConfirmCancelPayload) => ipc<Result<void>>('cohorte_confirm_cancel', p);

/** Subscribe to francois://cohorte/event. */
export function onCohorteEvent(cb: (e: CohorteEvent) => void): Promise<UnlistenFn> {
  return stream<CohorteEvent>('francois://cohorte/event', cb);
}

// ---------- jira-tickets (francois:jira:*) ----------

/** Every connection, at once; one still `checking` reports by a `connection` event. */
export const jiraStatus = () => ipc<Result<JiraConnection[]>>('jira_status');
/** Re-probe (the connection card's Test). */
export const jiraTest = (connectionId: JiraConnectionId) => ipc<Result<JiraConnection>>('jira_test', { connectionId });
/** FR-6b: the one call that carries the API token (frontend → core, once; never echoed). */
export const jiraConnect = (input: JiraConnectInput) => ipc<Result<JiraConnection>>('jira_connect', { input });
/** FR-6b: forgets the saved token; mappings and options are kept. */
export const jiraDisconnect = (connectionId: JiraConnectionId) => ipc<Result<JiraConnection>>('jira_disconnect', { connectionId });
/** jira-multi-account FR-8: forgets the connection itself. No session is touched. */
export const jiraRemoveConnection = (connectionId: JiraConnectionId) => ipc<Result<null>>('jira_remove_connection', { connectionId });
export const jiraRenameConnection = (input: JiraRenameConnectionInput) => ipc<Result<JiraConnection>>('jira_rename_connection', input);
export const jiraSettings = () => ipc<Result<JiraSettings>>('jira_settings');
/** Validates, writes jira.json, returns what was saved (FR-7). */
export const jiraSaveSettings = (settings: JiraSettings) => ipc<Result<JiraSettings>>('jira_save_settings', { settings });
/** The Jira projects one account can see. */
export const jiraProjects = (connectionId: JiraConnectionId) => ipc<Result<JiraProjectRef[]>>('jira_projects', { connectionId });
/** The status names of the projects mapped with one account. */
export const jiraProjectStatuses = (connectionId: JiraConnectionId) => ipc<Result<JiraStatusesData>>('jira_project_statuses', { connectionId });
export const jiraList = (input: JiraListInput = {}) => ipc<Result<JiraListData>>('jira_list', input);
/** FR-17: one ticket's detail and the core's brief draft (fetched when a picker row is selected). */
export const jiraGet = (input: JiraKeyInput) => ipc<Result<JiraTicketDetail>>('jira_get', input);
/** FR-18 (JI-4): create the worktree session with `ticket`, send the brief as its first turn, then the start write. */
export const jiraStart = (input: JiraStartInput) => ipc<Result<JiraStartData>>('jira_start', input);
/** JI-4: the sessions working one ticket (site + issue id), oldest first. */
export const jiraTicketSessions = (ticket: JiraTicketInput) =>
  ipc<Result<SessionMeta[]>>('jira_ticket_sessions', ticket);

/** FR-20: the ticket's work record (criteria checks, sessions). */
export const jiraWork = (ticket: JiraTicketInput) => ipc<Result<TicketWork>>('jira_work', ticket);
/** FR-26: the only way a criterion is ticked — a user click. */
export const jiraSetCriterion = (input: SetCriterionInput) => ipc<Result<TicketWork>>('jira_set_criterion', input);
/** FR-27: ask the session for evidence; its reply arrives as a `report` event. */
export const jiraRequestReport = (input: RequestReportInput) => ipc<Result<null>>('jira_request_report', input);

/**
 * JI-8: the hand-back writes (transition, comment, worklog) — sent only from a click in the Hand
 * back modal; each line present only if ticked. Per-line failures are results, not errors.
 */
export const jiraHandBack = (input: JiraHandBackInput) => ipc<Result<JiraHandBackData>>('jira_hand_back', input);

// ---------- jira-epic-cohorte (francois:jira:epic*) ----------
/** FR-1, FR-1a: one group per connection in scope, each with its own error; kept 30 s unless `refresh`. */
export const jiraEpics = (input: JiraEpicsInput = {}) => ipc<Result<JiraEpicsData>>('jira_epics', input);
/** FR-1b – FR-4: the epic and its tickets, read with the account its project is mapped with. Never cached. */
export const jiraEpic = (input: JiraEpicInput) => ipc<Result<JiraEpicDetail>>('jira_epic', input);
/** FR-24: one orchestrator per epic; nothing is filed before its order is approved. */
export const jiraEpicStart = (input: JiraEpicStartInput) => ipc<Result<SessionMeta>>('jira_epic_start', input);
/** FR-32: read the epic again by hand; never on a timer. */
export const jiraEpicRefresh = (input: JiraEpicRefreshInput) => ipc<Result<EpicSnapshot>>('jira_epic_refresh', input);

// ---------- jira-cohorte-bridge (francois:jira:cohorte*) — JI-9 ----------
/** FR-22/FR-23: `jira.json` › `cohorte`, defaults when absent (read only until JI-12). */
export const jiraCohorteSettings = () => ipc<Result<JiraCohorteSettings>>('jira_cohorte_settings');
export const jiraSaveCohorteSettings = (settings: JiraCohorteSettings) => ipc<Result<JiraCohorteSettings>>('jira_save_cohorte_settings', { settings });
/** FR-8: the `ticket create` a Jira ticket becomes; reads the issue, writes nothing. */
export const jiraCohorteDraft = (input: CohorteDraftInput) => ipc<Result<CohorteDraftData>>('jira_cohorte_draft', input);
/** FR-9b: the host session of a cohorte-driven ticket — no first turn, no Jira write. */
export const jiraCohorteHost = (input: CohorteHostInput) => ipc<Result<SessionMeta>>('jira_cohorte_host', input);

/** FR-20 (JI-11): the CP4 watch's current reading per linked ticket in `acceptance` — memory only in the core. */
export const jiraCp4Proposals = () => ipc<Result<Cp4State[]>>('jira_cp4_proposals');
/** Subscribe to francois://jira/event. */
export function onJiraEvent(cb: (e: JiraEvent) => void): Promise<UnlistenFn> {
  return stream<JiraEvent>('francois://jira/event', cb);
}

// ---------- github-page (francois:github:*) ----------

export const githubRepoInfo = (cwd: string) =>
  ipc<GithubRepoInfoResponse>('github_repo_info', { req: { cwd } });
export const githubFetch = (cwd: string) => ipc<GithubFetchResponse>('github_fetch', { req: { cwd } });
export const githubListPulls = (req: GithubListPullsRequest) =>
  ipc<GithubListPullsResponse>('github_list_pulls', { req });
export const githubGetPull = (req: GithubGetPullRequest) =>
  ipc<GithubGetPullResponse>('github_get_pull', { req });
export const githubUpdatePullBranch = (req: GithubUpdatePullBranchRequest) =>
  ipc<GithubUpdatePullBranchResponse>('github_update_pull_branch', { req });
export const githubMergePull = (req: GithubMergePullRequest) =>
  ipc<GithubMergePullResponse>('github_merge_pull', { req });
export const githubListCommits = (req: GithubListCommitsRequest) =>
  ipc<GithubListCommitsResponse>('github_list_commits', { req });
export const githubGetCommit = (req: GithubGetCommitRequest) =>
  ipc<GithubGetCommitResponse>('github_get_commit', { req });
export const githubListBranches = (cwd: string) =>
  ipc<GithubListBranchesResponse>('github_list_branches', { req: { cwd } });
export const githubWorktreeDiskUsage = (cwd: string) =>
  ipc<GithubWorktreeDiskUsageResponse>('github_worktree_disk_usage', { req: { cwd } });
export const githubCreateWorktree = (req: GithubCreateWorktreeRequest) =>
  ipc<GithubCreateWorktreeResponse>('github_create_worktree', { req });
export const githubPrune = (req: GithubPruneRequest) => ipc<GithubPruneResponse>('github_prune', { req });
export const githubOpenUrl = (req: GithubOpenUrlRequest) => ipc<GithubOpenUrlResponse>('github_open_url', { req });
export const githubListChecks = (req: GithubListChecksRequest) =>
  ipc<GithubListChecksResponse>('github_list_checks', { req });
export const githubGetJob = (req: GithubGetJobRequest) => ipc<GithubGetJobResponse>('github_get_job', { req });
export const githubGetStepLog = (req: GithubGetStepLogRequest) =>
  ipc<GithubGetStepLogResponse>('github_get_step_log', { req });
export const githubRerunFailed = (req: GithubRerunFailedRequest) =>
  ipc<GithubRerunFailedResponse>('github_rerun_failed', { req });

export const editorOpenTarget = (req: OpenTargetRequest) => ipc<OpenTargetResponse>('editor_open_target', { req });
