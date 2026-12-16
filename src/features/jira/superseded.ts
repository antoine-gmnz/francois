// A Jira read whose answer was replaced by a newer request for the same account (`detail.superseded`,
// FRAN-106): not a failure to show — the newer answer is on its way.

import type { AppError } from '../../../contract/common';

export function isSuperseded(e: AppError): boolean {
  return (e.detail as { superseded?: unknown } | undefined)?.superseded === true;
}
