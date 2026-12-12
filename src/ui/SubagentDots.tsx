// A session's running subagents — on the roster's head line (FRAN-68) and the fleet cards (FRAN-85).

import './subagent-dots.css';

const DOTS = [1, 2, 3];

/** One dot per running subagent, three at most, then the count. The dots stay mounted so each fades in and out. */
export function SubagentDots({ count }: { count: number }): JSX.Element {
  return (
    <span
      className={count > 0 ? 'subagent-dots subagent-dots--on' : 'subagent-dots'}
      title={count > 0 ? `${count} ${count === 1 ? 'subagent' : 'subagents'} running` : undefined}
      aria-hidden={count === 0}
    >
      {DOTS.map((n) => (
        <i key={n} className={n <= count ? 'subagent-dots__dot subagent-dots__dot--on' : 'subagent-dots__dot'} />
      ))}
      {count > 0 && <span>{count}</span>}
    </span>
  );
}
