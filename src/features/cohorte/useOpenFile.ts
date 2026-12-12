// cohorte-lisible-front FR-16/FR-18 (FRAN-83, CL-8) — open the feature's spec or the drive's
// log in the IDE, and keep the reason when it does not open. The core finds the path.

import { useState } from 'react';
import type { CohorteOpenTarget } from '../../../contract/cohorte-native-v4';
import { openFile } from './actions';

export function useOpenFile(root: string, ticket: string, target: CohorteOpenTarget): { open: () => void; error: string | null } {
  const [error, setError] = useState<string | null>(null);
  const open = () => {
    setError(null);
    void openFile(root, ticket, target).then(setError);
  };
  return { open, error };
}
