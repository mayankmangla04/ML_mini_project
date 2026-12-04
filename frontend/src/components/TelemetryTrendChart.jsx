import React from "react";
import StatusBadge from "./StatusBadge";

export default function TelemetryTrendChart({ samples = [] }) {
  if (!samples || samples.length < 2) {
    return (
      <div className="rounded-xl border border-slate-800 bg-navy-900/90 p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Real-Time Drowsiness Probability Trend
          </h3>
          <StatusBadge label="AWAITING SAMPLES" tone="slate" />
        </div>
        <div className="mt-3 flex h-36 items-center justify-center rounded-lg border border-dashed border-slate-800 bg-navy-950/60 px-4 text-center text-xs text-slate-500">
          Awaiting real timestamped model predictions from the active webcam stream (at least 2 valid face frames required).
        </div>
      </div>
    );
  }

  const width = 640;
  const height = 160;
  const padX = 28;
  const padY = 16;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const points = samples.map((sample, idx) => {
    const x = padX + (idx / (samples.length - 1)) * innerW;
    const clampedProb = Math.max(0, Math.min(100, Number(sample.drowsyProb || 0)));
    const y = padY + ((100 - clampedProb) / 100) * innerH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const warningY = padY + ((100 - 65) / 100) * innerH;
  const latest = samples[samples.length - 1];

  return (
    <div className="rounded-xl border border-slate-800 bg-navy-900/90 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Real-Time Drowsiness Probability Trend
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Last {samples.length} real ML inference frames | Warning threshold at 65%
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-teal-300">
            Latest: {Number(latest.drowsyProb).toFixed(1)}%
          </span>
          <StatusBadge label="LIVE ML SERIES" tone="teal" />
        </div>
      </div>

      <div className="mt-3 overflow-hidden rounded-lg border border-slate-800 bg-navy-950/80 p-2">
        <svg viewBox={`0 0 ${width} ${height}`} className="h-36 w-full">
          {/* Grid lines */}
          {[0, 25, 50, 75, 100].map((pct) => {
            const gy = padY + ((100 - pct) / 100) * innerH;
            return (
              <g key={pct}>
                <line
                  x1={padX}
                  y1={gy}
                  x2={width - padX}
                  y2={gy}
                  stroke="#1e293b"
                  strokeWidth="1"
                />
                <text x="4" y={gy + 3} fill="#64748b" fontSize="9" fontFamily="monospace">
                  {pct}
                </text>
              </g>
            );
          })}

          {/* 65% warning threshold */}
          <line
            x1={padX}
            y1={warningY}
            x2={width - padX}
            y2={warningY}
            stroke="#f43f5e"
            strokeDasharray="4 4"
            strokeWidth="1"
            opacity="0.7"
          />

          {/* Probability polyline */}
          <polyline
            fill="none"
            stroke="#2dd4bf"
            strokeWidth="2.2"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={points.join(" ")}
          />
        </svg>
      </div>
    </div>
  );
}
