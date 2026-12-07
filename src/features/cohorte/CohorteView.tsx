// cohorte-native-v4 FR-33/FR-34 — the main-pane body for a `cohorte:` tab: the
// Tickets list or a feature view, resolved against the detected roots.

import { useCohorteStore, detectedRoots } from '../../lib/cohorteStore';
import { Button } from '../../ui/Button';
import { EmptyPane } from '../../ui/EmptyPane';
import { closeCohorteTab } from './actions';
import FeatureView from './FeatureView';
import { parseCohorteTab } from './tab';
import TicketsView from './TicketsView';

export default function CohorteView({ tab }: { tab: string }): JSX.Element {
  const detections = useCohorteStore((s) => s.detections);
  const ref = parseCohorteTab(tab, detectedRoots({ detections }));
  if (!ref) {
    return (
      <EmptyPane>
        <span>This Cohorte project is not available.</span>
        <Button size="sm" variant="ghost" onClick={closeCohorteTab}>
          Back to the session
        </Button>
      </EmptyPane>
    );
  }
  return ref.ticket ? <FeatureView key={`${ref.root}/${ref.ticket}`} root={ref.root} ticketId={ref.ticket} /> : <TicketsView key={ref.root} root={ref.root} />;
}
