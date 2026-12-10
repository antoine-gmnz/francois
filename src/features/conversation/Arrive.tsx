// FRAN-42: a block-level wrapper that fades its content in when the block just
// arrived (./useArrive). It is ALWAYS rendered — only its class changes — so
// the tree shape never flips and the wrapped block is never remounted.

import type { ReactNode } from 'react';
import { arriveClass, arriveStyle, useArrive } from './useArrive';

export function Arrive({
  id,
  className,
  off,
  children,
}: {
  /** The block id the arrival is looked up by. */
  id: string;
  className: string;
  off?: boolean;
  children: ReactNode;
}) {
  const index = useArrive(id, off);
  return (
    <div className={className + arriveClass(index)} style={arriveStyle(index)}>
      {children}
    </div>
  );
}
