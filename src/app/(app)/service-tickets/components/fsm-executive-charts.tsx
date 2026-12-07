'use client';

import React, { useState } from 'react';
import type {
  BacklogAgingBucket,
  DistributionSlice,
  SlaBreakdownSummary,
  TrendBucket,
} from '@/lib/service-tickets/executive-analytics';

// ── 1. Work Order Volume, Resolution & Breach Trend Chart (SVG) ──────────────

export function VolumeTrendChart({ data }: { data: TrendBucket[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (!data.length) {
    return (
      <div className="h-56 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
        No work orders recorded in the selected date window.
      </div>
    );
  }

  const width = 680;
  const height = 220;
  const padL = 36;
  const padR = 16;
  const padT = 18;
  const padB = 30;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;

  const maxVal = Math.max(
    4,
    ...data.map((d) => Math.max(d.created, d.resolved, d.breached))
  );
  const yMax = Math.ceil(maxVal * 1.15);
  const stepX = chartW / Math.max(1, data.length);
  const barW = Math.max(4, Math.min(20, stepX * 0.34));

  const yPos = (val: number) => padT + chartH - (val / yMax) * chartH;
  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({
    val: Math.round(yMax * f),
    y: padT + chartH - f * chartH,
  }));

  const resolvedLinePath = data
    .map((d, i) => {
      const cx = padL + i * stepX + stepX / 2;
      const cy = yPos(d.resolved);
      return `${i === 0 ? 'M' : 'L'} ${cx.toFixed(1)} ${cy.toFixed(1)}`;
    })
    .join(' ');

  const labelEvery = data.length > 18 ? Math.ceil(data.length / 8) : data.length > 10 ? 2 : 1;
  const hovered = hoveredIdx !== null ? data[hoveredIdx] : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-4 text-slate-600 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-indigo-500 inline-block" /> Created
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-emerald-500 inline-block" /> Resolved
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-rose-500 inline-block" /> SLA Breached
          </span>
        </div>
        {hovered ? (
          <div className="text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 px-2.5 py-1 rounded-lg tabular-nums">
            <span className="font-semibold">{hovered.label}:</span> {hovered.created} created ·{' '}
            <span className="text-emerald-600 dark:text-emerald-400">{hovered.resolved} resolved</span> ·{' '}
            <span className="text-rose-600 dark:text-rose-400">{hovered.breached} breached</span>
          </div>
        ) : (
          <span className="text-[11px] text-slate-400">Hover any bar for bucket breakdown</span>
        )}
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-56 select-none"
          role="img"
          aria-label="Work order volume and resolution trend"
        >
          {/* Horizontal gridlines */}
          {gridTicks.map((t, idx) => (
            <g key={idx}>
              <line
                x1={padL}
                x2={width - padR}
                y1={t.y}
                y2={t.y}
                className="stroke-slate-200 dark:stroke-slate-800"
                strokeDasharray={idx === 0 ? undefined : '3 3'}
                strokeWidth={1}
              />
              <text
                x={padL - 6}
                y={t.y + 3}
                textAnchor="end"
                className="fill-slate-400 dark:fill-slate-500 text-[9px] tabular-nums"
              >
                {t.val}
              </text>
            </g>
          ))}

          {/* Created & Breached Bars */}
          {data.map((d, i) => {
            const cx = padL + i * stepX + stepX / 2;
            const createdH = (d.created / yMax) * chartH;
            const breachH = (d.breached / yMax) * chartH;
            const isHover = hoveredIdx === i;
            return (
              <g
                key={d.bucketKey}
                onMouseEnter={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx(null)}
                className="cursor-pointer"
              >
                {/* Invisible hit column */}
                <rect
                  x={padL + i * stepX}
                  y={padT}
                  width={stepX}
                  height={chartH}
                  fill={isHover ? 'rgba(99, 102, 241, 0.08)' : 'transparent'}
                />
                {/* Created bar */}
                <rect
                  x={cx - barW}
                  y={padT + chartH - createdH}
                  width={barW}
                  height={Math.max(0, createdH)}
                  rx={2}
                  className={isHover ? 'fill-indigo-400' : 'fill-indigo-500/85'}
                />
                {/* Breached bar */}
                <rect
                  x={cx + 1}
                  y={padT + chartH - breachH}
                  width={Math.max(3, barW * 0.7)}
                  height={Math.max(0, breachH)}
                  rx={2}
                  className="fill-rose-500/85"
                />
                {/* X-axis label */}
                {i % labelEvery === 0 && (
                  <text
                    x={cx}
                    y={height - 8}
                    textAnchor="middle"
                    className="fill-slate-500 dark:fill-slate-400 text-[9px]"
                  >
                    {d.label}
                  </text>
                )}
              </g>
            );
          })}

          {/* Resolved line overlay */}
          <path
            d={resolvedLinePath}
            fill="none"
            className="stroke-emerald-500"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {data.map((d, i) => {
            const cx = padL + i * stepX + stepX / 2;
            const cy = yPos(d.resolved);
            return (
              <circle
                key={`dot-${d.bucketKey}`}
                cx={cx}
                cy={cy}
                r={hoveredIdx === i ? 4 : 2.5}
                className="fill-emerald-500 stroke-white dark:stroke-slate-900"
                strokeWidth={1.2}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
}

// ── 2. 3-Milestone SLA Compliance Rings ──────────────────────────────────────

function MilestoneRing({
  label,
  pct,
  met,
  breached,
  evaluated,
}: {
  label: string;
  pct: number;
  met: number;
  breached: number;
  evaluated: number;
}) {
  const radius = 34;
  const circ = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = circ - (clamped / 100) * circ;
  const strokeCls =
    clamped >= 90
      ? 'stroke-emerald-500'
      : clamped >= 75
        ? 'stroke-amber-500'
        : 'stroke-rose-500';
  const textCls =
    clamped >= 90
      ? 'text-emerald-600 dark:text-emerald-400'
      : clamped >= 75
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-rose-600 dark:text-rose-400';

  return (
    <div className="flex flex-col items-center p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40">
      <div className="relative w-20 h-20 flex items-center justify-center">
        <svg viewBox="0 0 84 84" className="w-20 h-20 -rotate-90">
          <circle
            cx={42}
            cy={42}
            r={radius}
            fill="none"
            strokeWidth={7}
            className="stroke-slate-200 dark:stroke-slate-800"
          />
          <circle
            cx={42}
            cy={42}
            r={radius}
            fill="none"
            strokeWidth={7}
            strokeDasharray={circ}
            strokeDashoffset={offset}
            strokeLinecap="round"
            className={strokeCls}
          />
        </svg>
        <span className={`absolute text-sm font-bold tabular-nums ${textCls}`}>
          {evaluated > 0 ? `${clamped}%` : '—'}
        </span>
      </div>
      <div className="mt-2 text-xs font-semibold text-slate-900 dark:text-white">{label}</div>
      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
        {met} met · <span className={breached > 0 ? 'text-rose-600 dark:text-rose-400 font-medium' : ''}>{breached} breached</span>
      </div>
    </div>
  );
}

export function SlaMilestoneRings({ sla }: { sla: SlaBreakdownSummary }) {
  return (
    <div className="grid grid-cols-3 gap-3">
      <MilestoneRing
        label="Response SLA"
        pct={sla.response.pct}
        met={sla.response.met}
        breached={sla.response.breached}
        evaluated={sla.response.evaluated}
      />
      <MilestoneRing
        label="On-Site SLA"
        pct={sla.onsite.pct}
        met={sla.onsite.met}
        breached={sla.onsite.breached}
        evaluated={sla.onsite.evaluated}
      />
      <MilestoneRing
        label="Resolution SLA"
        pct={sla.resolution.pct}
        met={sla.resolution.met}
        breached={sla.resolution.breached}
        evaluated={sla.resolution.evaluated}
      />
    </div>
  );
}

// ── 3. Backlog Aging Bar Chart ───────────────────────────────────────────────

const AGING_COLORS: Record<BacklogAgingBucket['key'], string> = {
  UNDER_24H: 'bg-emerald-500',
  D1_TO_3: 'bg-sky-500',
  D3_TO_7: 'bg-amber-500',
  D7_TO_14: 'bg-orange-500',
  OVER_14D: 'bg-rose-500',
};

export function BacklogAgingChart({ buckets }: { buckets: BacklogAgingBucket[] }) {
  const maxCount = Math.max(1, ...buckets.map((b) => b.count));
  const totalOpen = buckets.reduce((s, b) => s + b.count, 0);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
        <span>Active Open Backlog</span>
        <span className="font-semibold text-slate-900 dark:text-white tabular-nums">{totalOpen} open requests</span>
      </div>
      <div className="space-y-2.5">
        {buckets.map((b) => {
          const widthPct = Math.round((b.count / maxCount) * 100);
          return (
            <div key={b.key} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">{b.label}</span>
                <div className="flex items-center gap-2 tabular-nums">
                  {b.criticalOrHigh > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-600 dark:text-rose-400 text-[10px] font-semibold">
                      {b.criticalOrHigh} Crit/High
                    </span>
                  )}
                  {b.paused > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[10px] font-semibold">
                      {b.paused} paused
                    </span>
                  )}
                  <span className="font-bold text-slate-900 dark:text-white w-7 text-right">{b.count}</span>
                </div>
              </div>
              <div className="h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${AGING_COLORS[b.key]}`}
                  style={{ width: `${b.count > 0 ? Math.max(4, widthPct) : 0}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── 4. Horizontal Distribution List ──────────────────────────────────────────

const PALETTE = [
  'bg-indigo-500',
  'bg-cyan-500',
  'bg-emerald-500',
  'bg-amber-500',
  'bg-violet-500',
  'bg-rose-500',
  'bg-slate-500',
];

export function HorizontalBarList({
  slices,
  colorMap,
  showCost,
  currency = 'AED',
}: {
  slices: DistributionSlice[];
  colorMap?: Record<string, string>;
  showCost?: boolean;
  currency?: string;
}) {
  if (!slices.length) {
    return <p className="text-xs text-slate-500 dark:text-slate-400 py-4 text-center">No data in range.</p>;
  }
  const maxPct = Math.max(1, ...slices.map((s) => s.pct));
  return (
    <div className="space-y-2.5">
      {slices.slice(0, 7).map((s, idx) => (
        <div key={s.key} className="space-y-1">
          <div className="flex items-center justify-between text-xs gap-2">
            <span className="text-slate-700 dark:text-slate-300 font-medium truncate">{s.label}</span>
            <span className="text-slate-600 dark:text-slate-400 tabular-nums whitespace-nowrap">
              <strong className="text-slate-900 dark:text-white">{s.count}</strong> ({s.pct}%)
              {showCost && typeof s.cost === 'number' && s.cost > 0
                ? ` · ${currency} ${s.cost.toLocaleString()}`
                : ''}
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full ${colorMap?.[s.key] ?? PALETTE[idx % PALETTE.length]}`}
              style={{ width: `${s.count > 0 ? Math.max(4, Math.round((s.pct / maxPct) * 100)) : 0}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
