import React from "react";
import { AlertTriangle, Info } from "lucide-react";

export default function EmptyState({
  title,
  description,
  variant = "info",
  action = null,
}) {
  const isError = variant === "error";
  const Icon = isError ? AlertTriangle : Info;

  return (
    <div
      className={`rounded-xl border p-6 text-center ${
        isError
          ? "border-rose-500/30 bg-rose-950/20 text-rose-200"
          : "border-slate-800 bg-navy-900/60 text-slate-300"
      }`}
    >
      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-slate-700/80 bg-navy-850">
        <Icon className={`h-5 w-5 ${isError ? "text-rose-400" : "text-teal-400"}`} />
      </div>
      <h3 className="mt-3 text-sm font-semibold text-slate-100">{title}</h3>
      {description && <p className="mx-auto mt-1 max-w-md text-xs text-slate-400">{description}</p>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}
