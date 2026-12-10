// FRAN-62 (TC-14): Settings › Appearance — how the app looks before any session
// says otherwise. The theme (the app bar's moon/sun, same store) and the
// transcript's default density: Focus folds the work, Detailed opens it all.
// A session the user toggled with `v` keeps its own choice; every other one
// follows this default.

import type { TranscriptDensity } from '../../lib/densityStore';
import { useDensityStore } from '../../lib/densityStore';
import { useStore } from '../../lib/store';
import type { Theme } from '../../lib/theme';
import { SettingsField, SettingsHeader, SettingsSelect } from '../../ui/Settings';

export default function AppearancePage() {
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const density = useDensityStore((s) => s.defaultDensity);
  const setDensity = useDensityStore((s) => s.setDefaultDensity);
  return (
    <>
      <SettingsHeader crumbs={['App', 'Appearance']} title="Appearance" lede="How Francois looks, before a session says otherwise." />
      <div className="settings-view__fields">
        <SettingsField label="Theme">
          <SettingsSelect value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </SettingsSelect>
        </SettingsField>
        <SettingsField
          label="Transcript density"
          hint="Focus folds finished steps and turns into one line each; Detailed shows every step. Press v in a transcript to switch that session alone."
        >
          <SettingsSelect value={density} onChange={(e) => setDensity(e.target.value as TranscriptDensity)}>
            <option value="focus">Focus</option>
            <option value="detailed">Detailed</option>
          </SettingsSelect>
        </SettingsField>
      </div>
    </>
  );
}
