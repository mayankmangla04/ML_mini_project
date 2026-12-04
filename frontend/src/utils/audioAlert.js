let audioCtx = null;
let activeNodes = [];
let lastWarningPlayMs = 0;
let emergencyIntervalId = null;
let emergencyLoopActive = false;
let userGestureUnlocked = false;

const WARNING_CLIENT_COOLDOWN_MS = 3500;
const EMERGENCY_REPEAT_INTERVAL_MS = 1350;

function getAudioContext(createIfMissing = true) {
  if (typeof window === "undefined") return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx || audioCtx.state === "closed") {
    if (!createIfMissing) return null;
    audioCtx = new Ctx();
  }
  return audioCtx;
}

export function getAudioPlaybackState() {
  const ctx = getAudioContext(false);
  return {
    supported:
      typeof window !== "undefined" &&
      Boolean(window.AudioContext || window.webkitAudioContext),
    unlocked: Boolean(userGestureUnlocked && ctx && ctx.state === "running"),
    contextState: ctx?.state || "uninitialized",
    emergencyPlaying: emergencyLoopActive,
  };
}

/**
 * Must be called from an explicit user click/tap gesture to satisfy browser autoplay rules.
 */
export async function unlockAudioAlert() {
  const ctx = getAudioContext(true);
  if (!ctx) return false;
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      userGestureUnlocked = false;
      return false;
    }
  }
  userGestureUnlocked = ctx.state === "running";
  return userGestureUnlocked;
}

export function stopAllAudioAlerts() {
  for (const node of activeNodes) {
    try {
      if (typeof node.stop === "function") {
        node.stop();
      }
      node.disconnect();
    } catch {
      // Ignore already stopped oscillators
    }
  }
  activeNodes = [];
}

export function stopEmergencyAlarm() {
  if (emergencyIntervalId !== null) {
    clearInterval(emergencyIntervalId);
    emergencyIntervalId = null;
  }
  emergencyLoopActive = false;
  stopAllAudioAlerts();
}

export function resetAudioCooldown() {
  lastWarningPlayMs = 0;
  stopEmergencyAlarm();
}

function scheduleTone(ctx, { startOffsetSec, freqHz, endFreqHz = null, durationSec, type = "sine", peakGain = 0.16 }) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const startAt = ctx.currentTime + startOffsetSec;
  const stopAt = startAt + durationSec;

  osc.type = type;
  osc.frequency.setValueAtTime(freqHz, startAt);
  if (endFreqHz !== null && endFreqHz !== freqHz) {
    osc.frequency.linearRampToValueAtTime(endFreqHz, stopAt);
  }

  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(peakGain, startAt + 0.015);
  gain.gain.setValueAtTime(peakGain, Math.max(startAt + 0.02, stopAt - 0.02));
  gain.gain.exponentialRampToValueAtTime(0.0001, stopAt);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.onended = () => {
    activeNodes = activeNodes.filter((n) => n !== osc);
  };

  osc.start(startAt);
  osc.stop(stopAt);
  activeNodes.push(osc);
}

/**
 * Ordinary two-pulse gentle warning chime for non-critical WARNING state.
 */
export async function triggerWarningChime() {
  if (emergencyLoopActive) return false;

  const now = performance.now();
  if (now - lastWarningPlayMs < WARNING_CLIENT_COOLDOWN_MS) {
    return false;
  }

  const ctx = getAudioContext(false);
  if (!ctx || !userGestureUnlocked || ctx.state !== "running") {
    return false;
  }

  lastWarningPlayMs = now;
  stopAllAudioAlerts();

  scheduleTone(ctx, { startOffsetSec: 0.0, freqHz: 880, durationSec: 0.14, type: "sine", peakGain: 0.14 });
  scheduleTone(ctx, { startOffsetSec: 0.18, freqHz: 1120, durationSec: 0.18, type: "sine", peakGain: 0.14 });
  return true;
}

function playEmergencyBurstCycle(ctx) {
  if (!ctx || ctx.state !== "running") return;
  // Cancel any leftover audio nodes before starting the next cycle so alarms never overlap
  stopAllAudioAlerts();

  // Loud, urgent repeating dual-tone emergency klaxon (distinct from gentle sine chimes)
  scheduleTone(ctx, { startOffsetSec: 0.0, freqHz: 960, endFreqHz: 1480, durationSec: 0.18, type: "sawtooth", peakGain: 0.34 });
  scheduleTone(ctx, { startOffsetSec: 0.24, freqHz: 1480, endFreqHz: 960, durationSec: 0.18, type: "square", peakGain: 0.32 });
  scheduleTone(ctx, { startOffsetSec: 0.48, freqHz: 960, endFreqHz: 1560, durationSec: 0.24, type: "sawtooth", peakGain: 0.36 });
  scheduleTone(ctx, { startOffsetSec: 0.78, freqHz: 1480, durationSec: 0.22, type: "square", peakGain: 0.32 });
}

/**
 * Starts a single non-overlapping repeating Web Audio emergency alarm loop.
 * Requires prior explicit user gesture (unlockAudioAlert) to respect browser autoplay rules.
 */
export function startEmergencyAlarmLoop() {
  if (emergencyLoopActive) {
    return { started: true, blocked: false };
  }

  const ctx = getAudioContext(false);
  if (!ctx || !userGestureUnlocked || ctx.state !== "running") {
    return { started: false, blocked: true };
  }

  emergencyLoopActive = true;
  playEmergencyBurstCycle(ctx);
  emergencyIntervalId = setInterval(() => {
    if (!emergencyLoopActive) return;
    const activeCtx = getAudioContext(false);
    if (!activeCtx || activeCtx.state !== "running") {
      stopEmergencyAlarm();
      return;
    }
    playEmergencyBurstCycle(activeCtx);
  }, EMERGENCY_REPEAT_INTERVAL_MS);

  return { started: true, blocked: false };
}
