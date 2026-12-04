import React from "react";
import StatusBadge from "./StatusBadge";

export default function MetricCard({
  label,
  value,
  subtext,
  icon: Icon,
  badgeLabel,
  badgeTone = "slate",
  mono = true,
}) {
  return (
    <div className="rounded-xl border border-slate-800/90 bg-navy-900/90 p-4 transition-colors hover:border-slate-700">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-400">
          {Icon && <Icon className="h-4 w-4 text-teal-400" />}
          <span>{label}</span>
        </div>
        {badgeLabel && <StatusBadge label={badgeLabel} tone={badgeTone} />}
      </div>
      <div className={`mt-2.5 text-2xl font-semibold text-slate-100 ${mono ? "font-mono" : ""}`}>
        {value}
      </div>
      {subtext && <p className="mt-1 text-xs text-slate-400">{subtext}</p>}
    </div>
  );
}
