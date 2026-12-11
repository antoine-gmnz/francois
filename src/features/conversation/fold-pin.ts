// FRAN-60: the pin a visible step calls when the user opens it, so it does not
// fold into the work line under them. Its own module because Block.tsx (the
// caller) and WorkLine.tsx (which renders Block's rows) would otherwise import
// each other.

import { createContext, useContext } from 'react';

/**
 * Provided around a turn's VISIBLE steps only. Rows inside the open work line
 * get no provider — they are already in the line and must not jump out of it.
 */
export const FoldPinContext = createContext<((blockId: string) => void) | null>(null);

/** The pin callback for a visible step; null outside a Focus turn. */
export function useFoldPin(): ((blockId: string) => void) | null {
  return useContext(FoldPinContext);
}
