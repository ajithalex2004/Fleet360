import React from 'react';

/**
 * A container number, always in a bold, high-contrast monospace font so it stands out wherever it appears.
 * `tone="theme"` (default) follows the web app's theme text colour (dark in light mode, bright in dark mode);
 * `tone="dark"` is for white cards such as the driver app (near-black text on any theme).
 */
export function ContainerNo({
  value,
  tone = 'theme',
  className = '',
}: {
  value: string | null | undefined;
  tone?: 'theme' | 'dark';
  className?: string;
}) {
  const colour = tone === 'dark' ? 'text-slate-950' : 'text-[var(--text-main)]';
  return (
    <span data-testid="container-no" className={`font-mono font-extrabold tracking-wide ${colour} ${className}`.trim()}>
      {value || '—'}
    </span>
  );
}
