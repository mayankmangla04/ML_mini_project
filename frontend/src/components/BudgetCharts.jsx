import React from "react";
import StatusBadge from "./StatusBadge";
import { formatCurrency } from "../utils/formatters";

const SEGMENT_COLORS = {
  fuel: "#f59e0b",
  food: "#14b8a6",
  hotel: "#818cf8",
  misc: "#38bdf8",
};

export default function BudgetCharts({
  items = [],
  totalBudget = 0,
  totalEstimated = 0,
  totalActual = 0,
  hasAnyActual = false,
}) {
  const activeSpend = hasAnyActual ? totalActual : totalEstimated;
  const utilizationPct =
    totalBudget > 0 ? Math.max(0, (activeSpend / totalBudget) * 100) : null;
  const clampedBarPct = utilizationPct != null ? Math.min(100, utilizationPct) : 0;

  const radius = 52;
  const circumference = 2 * Math.PI * radius;

  let cumulativeOffset = 0;
  const segments = items.map((item) => {
    const val = Math.max(0, Number(item.estimated || 0));
    const fraction = totalEstimated > 0 ? val / totalEstimated : 0;
    const dashLength = fraction * circumference;
    const dashOffset = -cumulativeOffset;
    cumulativeOffset += dashLength;
    return {
      ...item,
      value: val,
      pct: totalEstimated > 0 ? (val / totalEstimated) * 100 : 0,
      dashLength,
      dashOffset,
      color: SEGMENT_COLORS[item.key] || "#94a3b8",
    };
  });

  const barToneClass =
    utilizationPct == null
      ? "bg-slate-600"
      : utilizationPct > 100
      ? "bg-rose-500"
      : utilizationPct > 80
      ? "bg-amber-400"
      : "bg-teal-400";

  return (
    <div className="space-y-4">
      {/* Budget Utilization Progress Indicator */}
      <div className="rounded-xl border border-slate-800 bg-navy-900/90 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">Budget Utilization</h2>
            <p className="text-xs text-slate-400">
              Comparing {hasAnyActual ? "logged actual spend" : "estimated expenses"} against your{" "}
              {formatCurrency(totalBudget)} budget cap
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-sm font-semibold text-slate-100">
              {utilizationPct != null ? `${utilizationPct.toFixed(1)}%` : "N/A"}
            </span>
            <StatusBadge
              label={
                utilizationPct == null
                  ? "NO CAP SET"
                  : utilizationPct > 100
                  ? "OVER BUDGET"
                  : utilizationPct > 80
                  ? "NEAR LIMIT"
                  : "ON TRACK"
              }
              tone={
                utilizationPct == null
                  ? "slate"
                  : utilizationPct > 100
                  ? "red"
                  : utilizationPct > 80
                  ? "amber"
                  : "green"
              }
            />
          </div>
        </div>

        <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-navy-950">
          <div
            className={`h-full rounded-full transition-all duration-300 ${barToneClass}`}
            style={{ width: `${clampedBarPct}%` }}
          />
        </div>
      </div>

      {/* Expense Breakdown Donut + Estimated vs Actual Comparison */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-xl border border-slate-800 bg-navy-900/90 p-5 lg:col-span-6">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Estimated Expense Breakdown</h2>
            <StatusBadge label="DONUT" tone="teal" />
          </div>

          <div className="mt-4 flex flex-col items-center gap-5 sm:flex-row">
            <div className="relative h-36 w-36 shrink-0">
              <svg viewBox="0 0 140 140" className="h-full w-full -rotate-90">
                <circle
                  cx="70"
                  cy="70"
                  r={radius}
                  fill="none"
                  stroke="#162238"
                  strokeWidth="18"
                />
                {totalEstimated > 0 &&
                  segments.map((seg) =>
                    seg.dashLength > 0 ? (
                      <circle
                        key={seg.key}
                        cx="70"
                        cy="70"
                        r={radius}
                        fill="none"
                        stroke={seg.color}
                        strokeWidth="18"
                        strokeDasharray={`${seg.dashLength} ${circumference}`}
                        strokeDashoffset={seg.dashOffset}
                      />
                    ) : null
                  )}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                <span className="text-[10px] uppercase tracking-wider text-slate-400">Est.</span>
                <span className="font-mono text-xs font-semibold text-slate-100">
                  {formatCurrency(totalEstimated)}
                </span>
              </div>
            </div>

            <div className="w-full flex-1 space-y-2.5">
              {segments.map((seg) => (
                <div key={seg.key} className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: seg.color }}
                    />
                    <span className="text-slate-300">{seg.label}</span>
                  </div>
                  <div className="font-mono text-slate-200">
                    {formatCurrency(seg.value)}{" "}
                    <span className="text-[11px] text-slate-400">({seg.pct.toFixed(0)}%)</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-navy-900/90 p-5 lg:col-span-6">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Estimated vs Actual Comparison</h2>
            <StatusBadge label={hasAnyActual ? "USER ACTUALS" : "AWAITING ACTUALS"} tone={hasAnyActual ? "teal" : "slate"} />
          </div>

          {!hasAnyActual ? (
            <div className="mt-4 flex h-36 items-center justify-center rounded-lg border border-dashed border-slate-800 bg-navy-950/60 px-4 text-center text-xs text-slate-500">
              Enter any actual expense amount below to compare planned estimates against actual trip spending.
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              {items.map((item) => {
                const estVal = Math.max(0, Number(item.estimated || 0));
                const actVal = item.actualValue != null ? Math.max(0, Number(item.actualValue)) : 0;
                const maxVal = Math.max(estVal, actVal, 1);
                const estPct = (estVal / maxVal) * 100;
                const actPct = (actVal / maxVal) * 100;

                return (
                  <div key={item.key} className="space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-300">{item.label}</span>
                      <span className="font-mono text-[11px] text-slate-400">
                        Est {formatCurrency(estVal)} / Act{" "}
                        {item.actualValue != null ? formatCurrency(actVal) : "—"}
                      </span>
                    </div>
                    <div className="space-y-1">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-navy-950">
                        <div
                          className="h-full rounded-full bg-amber-400/80"
                          style={{ width: `${estPct}%` }}
                        />
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-navy-950">
                        <div
                          className="h-full rounded-full bg-teal-400"
                          style={{ width: `${actPct}%` }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
