import type { AccountId, AppError } from '../../../contract/common';
import { onAccountEvent } from '../../lib/api';
import type { CliAccountRoute } from './providers';

/**
 * A CLI login whose route `awaitsLoginEvents` (the Codex browser round-trip)
 * reports its terminal result on the account event stream, keyed by the
 * account's id. Subscribes BEFORE starting, so a fast exit cannot be missed.
 */
export function startEventLogin(
  login: CliAccountRoute['login'],
  accountId: AccountId,
  handlers: { onError: (error: AppError) => void; onSettled: () => void },
): () => void {
  let live = true;
  let unlisten: (() => void) | undefined;
  const stop = () => {
    live = false;
    unlisten?.();
    unlisten = undefined;
  };
  const settle = (error?: AppError) => {
    if (!live) return;
    stop();
    if (error) handlers.onError(error);
    handlers.onSettled();
  };
  void (async () => {
    try {
      const unsubscribe = await onAccountEvent((event) => {
        if (event.type === 'account.login.failed' && event.loginId === accountId) settle(event.error);
        else if (event.type === 'account.login.done' && event.loginId === accountId) settle();
      });
      if (!live) { unsubscribe(); return; }
      unlisten = unsubscribe;
      const result = await login({ accountId });
      if (!result.ok) settle(result.error);
    } catch {
      settle({ code: 'INTERNAL', message: 'Could not reach the core' });
    }
  })();
  return stop;
}
