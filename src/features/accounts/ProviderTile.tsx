// Settings / Accounts — the 28px tile that stands in for a provider in the rail
// (Figma "Mark", 140:7685), on the neutral --bg-strong fill. FRAN-57: Anthropic
// and OpenAI draw their 24px provider mark centred in it (the mark the rest of
// the app uses); the others keep their `GO`/`OR`/… monogram until they have an
// official one. Identity only — status is the rail row's own glyph.

import { ProviderMark } from '../../ui/ProviderMark';
import { providerTileMark, type ProviderSpec } from './providers';
import './accounts-page.css';

export function ProviderTile({ spec }: { spec: ProviderSpec }): JSX.Element {
  const mark = providerTileMark(spec.id);
  return (
    <span className="acc-tile" aria-hidden="true">
      {mark ? <ProviderMark provider={mark} size={24} title="" /> : spec.monogram}
    </span>
  );
}
