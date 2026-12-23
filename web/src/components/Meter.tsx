// How far something has got: a budget spent, a goal saved up for. The
// figure is always written beside it; a budget nearly or wholly spent also
// says so in words.

export function Meter({ percent, tone = 'plain', label }: { percent: number; tone?: 'plain' | 'warn' | 'over'; label: string }) {
  const filled = Math.max(0, Math.min(100, percent));
  return (
    <div className="vault-meter" data-tone={tone} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(filled)} aria-valuetext={`${Math.floor(percent)}%`}>
      <span style={{ width: `${filled}%` }} />
    </div>
  );
}

/** A budget's state at `percent` spent: from 80% it is nearly used, past 100% it is over. */
export function budgetTone(percent: number): 'plain' | 'warn' | 'over' {
  return percent > 100 ? 'over' : percent >= 80 ? 'warn' : 'plain';
}
