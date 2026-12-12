// cohorte-lisible-front FR-3 (CL-6) — a text cut to three lines, with the button that shows the
// rest. The button appears only when the text is really cut, measured where it is laid out.

import { useEffect, useRef, useState } from 'react';
import { isClipped } from './panel-model';
import './cohorte-panel.css';

export default function ClampedText({ text, className, more }: { text: string; className: string; more: string }): JSX.Element {
  const ref = useRef<HTMLParagraphElement>(null);
  // the text it was opened for: a new question starts cut again
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [clipped, setClipped] = useState(false);
  const open = openFor === text;

  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setClipped(isClipped(el));
    measure();
    // the panel and the fonts both change the line count
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [text, open]);

  return (
    <>
      <p ref={ref} className={open ? className : `${className} cohorte-clamped`}>
        {text}
      </p>
      {(open || clipped) && (
        <button type="button" className="cohorte-clamped__more" aria-expanded={open} onClick={() => setOpenFor(open ? null : text)}>
          {open ? 'Show less' : more}
        </button>
      )}
    </>
  );
}
