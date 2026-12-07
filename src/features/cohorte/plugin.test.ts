import { describe, expect, it } from 'vitest';
import type { CohorteDetection } from '../../../contract/cohorte-native-v4';
import { barExtensions } from '../extensions/ext-bar';
import { hiddenExtensionIds, pluginReplaced } from './plugin';

const det = (state: CohorteDetection['state']): CohorteDetection => ({ state, supportedRange: '>=4.2.0 <5.0.0' });

describe('plugin coexistence (FR-40)', () => {
  it('hides the plugin only when the native integration is detected', () => {
    expect(hiddenExtensionIds(det('detected'))).toEqual(['cohorte']);
    for (const s of ['not-detected', 'cli-missing', 'cli-incompatible'] as const) {
      expect(pluginReplaced(det(s))).toBe(false);
      expect(hiddenExtensionIds(det(s))).toEqual([]);
    }
    expect(hiddenExtensionIds(null)).toEqual([]);
  });
});

describe('the bar honours the hidden ids', () => {
  const ext = (id: string) => ({ id, label: id, enabled: true, detected: true }) as unknown as import('../../../contract/extensions').ExtensionInfo;
  it('drops a replaced extension even when pinned or active', () => {
    const list = [ext('cohorte'), ext('docker')];
    expect(barExtensions(list, ['cohorte', 'docker'], [], 'cohorte', ['cohorte']).map((e) => e.id)).toEqual(['docker']);
    expect(barExtensions(list, ['cohorte', 'docker'], [], null).map((e) => e.id)).toEqual(['cohorte', 'docker']);
  });
});
