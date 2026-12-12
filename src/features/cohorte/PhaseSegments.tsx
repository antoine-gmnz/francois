// FRAN-79 (CL-4) — the ten segments of the phase bar, one per Cohorte phase, named on hover.
// Shared by the feature view and the session panel (CL-6).

import type { CohorteFeature } from '../../../contract/cohorte-native-v4';
import { phaseSegments } from './feature-layout';
import './feature-compartments.css';

export default function PhaseSegments({ feature }: { feature: CohorteFeature }): JSX.Element {
  return (
    <ol className="cohorte-phases__bar" aria-label={`Phase ${feature.phase}`}>
      {phaseSegments(feature).map((s) => (
        <li key={s.id} className={`cohorte-phases__seg cohorte-phases__seg--${s.state}`} title={s.id} aria-current={s.state === 'live' ? 'step' : undefined} />
      ))}
    </ol>
  );
}
