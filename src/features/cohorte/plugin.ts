// cohorte-native-v4 FR-40 — one view per project, never two. When the native
// integration is `detected` for a project the `francois-plugin-cohorte`
// extension's tab and pin step aside; any other detection state leaves it be.

import type { CohorteDetection } from '../../../contract/cohorte-native-v4';

/** The id the plugin registers under (the retired build already special-cased it by this name). */
export const PLUGIN_EXTENSION_ID = 'cohorte';
export const REPLACED_NOTE = 'Replaced by the built-in Cohorte integration';

export function pluginReplaced(detection: CohorteDetection | null | undefined): boolean {
  return detection?.state === 'detected';
}

/** Extension ids hidden from the bar for this project. */
export function hiddenExtensionIds(detection: CohorteDetection | null | undefined): readonly string[] {
  return pluginReplaced(detection) ? [PLUGIN_EXTENSION_ID] : [];
}
