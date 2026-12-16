import { beforeEach, describe, expect, it } from 'vitest';
import { started } from './cp0-sitting';
import { useCp0SittingStore } from './cp0SittingStore';

describe('cp0SittingStore', () => {
  beforeEach(() => useCp0SittingStore.setState({ sittings: {} }));

  it('begins empty for one plan, updates in place, and forgets on clear', () => {
    const st = useCp0SittingStore.getState();
    st.update('o1', (s) => started(s, 'k', 'c'));
    expect(useCp0SittingStore.getState().sittings).toEqual({});
    st.begin('o1', 'r1');
    expect(useCp0SittingStore.getState().sittings.o1).toMatchObject({ requestId: 'r1', answered: [], current: null, ended: null });
    st.update('o1', (s) => started(s, 'r1:1', 'c1'));
    expect(useCp0SittingStore.getState().sittings.o1?.current).toEqual({ stepKey: 'r1:1', confirmId: 'c1' });
    st.clear('o1');
    expect(useCp0SittingStore.getState().sittings.o1).toBeUndefined();
  });
});
