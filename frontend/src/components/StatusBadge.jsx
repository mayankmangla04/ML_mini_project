import React from "react";

const TONE_CLASSES = {
  teal: "border-teal-500/30 bg-teal-500/10 text-teal-300",
  green: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  amber: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  red: "border-rose-500/30 bg-rose-500/10 text-rose-300",
  slate: "border-slate-700 bg-slate-800/70 text-slate-300",
};

export default function StatusBadge({ label, tone = "slate", dot = false }) {
  const cls = TONE_CLASSES[tone] || TONE_CLASSES.slate;
  const dotCls =
    tone === "green"
      ? "bg-emerald-400"
      : tone === "teal"
      ? "bg-teal-400"
      : tone === "amber"
      ? "bg-amber-400"
      : tone === "red"
      ? "bg-rose-400"
      : "bg-slate-400";

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide ${cls}`}
    >
      {dot && <span className={`h-1.5 w-1.5 rounded-full ${dotCls}`} />}
      {label}
    </span>
  );
}
