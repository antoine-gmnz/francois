// Test builders for the cohorte-native-v4 contract shapes.

import type {
  CohorteFeature,
  CohorteFeatureState,
  CohorteTicket,
  CohorteWaiting,
} from '../../../contract/cohorte-native-v4';

export function ticket(over: Partial<CohorteTicket> = {}): CohorteTicket {
  return {
    id: 'T-42',
    title: 'Add dark mode',
    type: 'feature',
    status: 'building',
    priority: 'medium',
    size: 'M',
    requester: 'ana',
    need: 'n',
    criteria: [],
    parent: null,
    pr: null,
    updated: '2026-12-03T10:00:00Z',
    ...over,
  };
}

export function feature(over: Partial<CohorteFeature> = {}): CohorteFeature {
  return {
    id: 'T-42',
    ticketId: 'T-42',
    title: 'Add dark mode',
    phase: 'autopilot',
    checkpoint: null,
    worktree: null,
    branch: null,
    pr: null,
    rounds: 0,
    costUsd: 0,
    error: null,
    warning: null,
    updatedAt: '2026-12-03T10:00:00Z',
    ...over,
  };
}

export function featureState(
  waiting: Partial<CohorteWaiting> = {},
  over: Partial<CohorteFeature> = {},
  extra: Partial<CohorteFeatureState> = {},
): CohorteFeatureState {
  return {
    feature: feature(over),
    waiting: { code: 'none', word: '', reason: null, ...waiting },
    drive: null,
    accountId: null,
    polledAt: 1,
    ...extra,
  };
}
