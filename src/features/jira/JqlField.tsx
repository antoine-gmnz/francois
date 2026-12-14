// A query of Settings › Jira: the field, with its figure at the right. Leaving it commits, as does
// Enter. A long one wraps rather than scrolls (Figma 75g `468:57562`).

import './jira-settings.css';

export interface JqlFieldProps {
  label: string;
  value: string;
  figure: string | null;
  bad: boolean;
  onChange: (v: string) => void;
  onCommit: () => void;
}

export default function JqlField({ label, value, figure, bad, onChange, onCommit }: JqlFieldProps): JSX.Element {
  return (
    <div className={bad ? 'jira-jql jira-jql--bad' : 'jira-jql'}>
      <textarea
        className="jira-jql__input"
        rows={1}
        aria-label={label}
        aria-invalid={bad || undefined}
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\s*\n\s*/g, ' '))}
        onBlur={onCommit}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          e.currentTarget.blur();
        }}
      />
      {figure && (
        <span className="jira-jql__figure" aria-live="polite">
          {figure}
        </span>
      )}
    </div>
  );
}
