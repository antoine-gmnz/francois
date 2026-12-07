// cohorte-native-v4 FR-8/FR-20/FR-36 — the feed: events land in the store; a
// feature that newly blocks raises one notice; a snapshot never does.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = vi.hoisted(() => ({ onEvent: null as null | ((e: unknown) => void) }));
const api = vi.hoisted(() => ({
  onCohorteEvent: vi.fn((cb: (e: unknown) => void) => {
    handlers.onEvent = cb;
    return Promise.resolve(() => {});
  }),
  cohorteDetect: vi.fn(),
  cohorteTickets: vi.fn(),
  cohorteRefresh: vi.fn(),
}));
const notify = vi.hoisted(() => ({ notifyDesktop: vi.fn(), isWindowFocused: vi.fn(() => false) }));
const sound = vi.hoisted(() => ({ playAttentionCue: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: () => Promise.resolve({ ok: true, data: null }) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }));
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), ...api }));
vi.mock('../notifications/notifications', () => notify);
vi.mock('../notifications/sound', () => sound);

import { useCohorteStore } from '../../lib/cohorteStore';
import { useNotificationsStore } from '../../lib/notificationsStore';
import { detectDir, forgetClosedDirs, initCohorteFeed } from './cohorteFeed';
import { featureState, ticket } from './cohorte.testutil';

const ROOT = '/repo/orbit';
const get = () => useCohorteStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  useCohorteStore.setState({ detections: {}, roots: {}, drafts: {}, busy: {}, confirms: {}, pendingConfirm: {}, dismissed: {}, pausePending: {}, menu: null });
  useNotificationsStore.setState((s) => ({ enabled: { ...s.enabled, attention: true, turnDone: true } }));
});

describe('initCohorteFeed', () => {
  it('subscribes once and feeds the store; a snapshot raises no notice', async () => {
    initCohorteFeed();
    initCohorteFeed();
    expect(api.onCohorteEvent).toHaveBeenCalledTimes(1);
    handlers.onEvent!({ type: 'snapshot', root: ROOT, tickets: [ticket()], features: { 'T-42': featureState({ code: 'question', word: 'question' }) } });
    expect(get().roots[ROOT].tickets).toHaveLength(1);
    expect(notify.notifyDesktop).not.toHaveBeenCalled();
    expect(sound.playAttentionCue).not.toHaveBeenCalled();
  });

  it('a transition into a question notifies once, with the cue', () => {
    initCohorteFeed();
    handlers.onEvent!({ type: 'feature.changed', root: ROOT, previousWaiting: 'none', state: featureState({ code: 'question', word: 'question' }) });
    expect(notify.notifyDesktop).toHaveBeenCalledTimes(1);
    expect(notify.notifyDesktop.mock.calls[0][0]).toBe('Cohorte — T-42 asks a question');
    expect(sound.playAttentionCue).toHaveBeenCalledTimes(1);
    handlers.onEvent!({ type: 'feature.changed', root: ROOT, previousWaiting: 'question', state: featureState({ code: 'question', word: 'question' }) });
    expect(notify.notifyDesktop).toHaveBeenCalledTimes(1);
  });

  it('respects the attention toggle', () => {
    useNotificationsStore.setState((s) => ({ enabled: { ...s.enabled, attention: false } }));
    initCohorteFeed();
    handlers.onEvent!({ type: 'feature.changed', root: ROOT, previousWaiting: 'none', state: featureState({ code: 'lead', word: 'lead' }) });
    expect(notify.notifyDesktop).not.toHaveBeenCalled();
  });

  it('plays the attention cue with notifications off — the cue follows the sound setting alone', () => {
    useNotificationsStore.setState((s) => ({ enabled: { ...s.enabled, attention: false }, soundEnabled: true }));
    initCohorteFeed();
    handlers.onEvent!({ type: 'feature.changed', root: ROOT, previousWaiting: 'none', state: featureState({ code: 'question', word: 'question' }) });
    expect(notify.notifyDesktop).not.toHaveBeenCalled();
    expect(sound.playAttentionCue).toHaveBeenCalledTimes(1);
  });

  it('a failure notifies only while the window is unfocused', () => {
    initCohorteFeed();
    notify.isWindowFocused.mockReturnValueOnce(true);
    handlers.onEvent!({ type: 'feature.changed', root: ROOT, previousWaiting: 'none', state: featureState({ code: 'error', word: 'failed' }) });
    expect(notify.notifyDesktop).not.toHaveBeenCalled();
    handlers.onEvent!({ type: 'feature.changed', root: ROOT, previousWaiting: 'none', state: featureState({ code: 'error', word: 'failed' }) });
    expect(notify.notifyDesktop).toHaveBeenCalledTimes(1);
    expect(sound.playAttentionCue).not.toHaveBeenCalled();
  });
});

describe('detectDir (FR-22)', () => {
  it('detects each directory once, then hydrates the detected root', async () => {
    api.cohorteDetect.mockResolvedValue({ ok: true, data: { state: 'detected', root: ROOT, supportedRange: '>=4.2.0 <5.0.0' } });
    api.cohorteTickets.mockResolvedValue({ ok: true, data: { tickets: [ticket()], features: {} } });
    await detectDir('/repo/orbit/sub');
    await detectDir('/repo/orbit/sub');
    expect(api.cohorteDetect).toHaveBeenCalledTimes(1);
    expect(get().detections['/repo/orbit/sub'].state).toBe('detected');
    await vi.waitFor(() => expect(get().roots[ROOT]?.tickets).toHaveLength(1));
  });

  it('forgets a directory no longer open, so re-adding it detects again', async () => {
    api.cohorteDetect.mockResolvedValue({ ok: true, data: { state: 'not-detected', supportedRange: '>=4.2.0 <5.0.0' } });
    await detectDir('/repo/gone');
    await detectDir('/repo/kept');
    forgetClosedDirs(['/repo/kept']);
    await detectDir('/repo/kept');
    expect(api.cohorteDetect).toHaveBeenCalledTimes(2);
    await detectDir('/repo/gone');
    expect(api.cohorteDetect).toHaveBeenCalledTimes(3);
  });
});
