let audioCtx = null;
let activeNodes = [];
let lastPlayTimestampMs = 0;

const CLIENT_COOLDOWN_MS = 3500;

function getAudioContext() {
  if (typeof window === "undefined") return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx || audioCtx.state === "closed") {
    audioCtx = new Ctx();
  }
  return audioCtx;
}

export async function unlockAudioAlert() {
  const ctx = getAudioContext();
  if (!ctx) return false;
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      return false;
    }
  }
  return ctx.state === "running";
}

export function stopAllAudioAlerts() {
  for (const node of activeNodes) {
    try {
      node.stop();
      node.disconnect();
    } catch {
      // Ignore already stopped oscillators
    }
  }
  activeNodes = [];
}

export function resetAudioCooldown() {
  lastPlayTimestampMs = 0;
  stopAllAudioAlerts();
}

export async function triggerWarningChime() {
  const now = performance.now();
  if (now - lastPlayTimestampMs < CLIENT_COOLDOWN_MS) {
    return false;
  }

  const ctx = getAudioContext();
  if (!ctx) return false;

  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      return false;
    }
  }

  if (ctx.state !== "running") {
    return false;
  }

  lastPlayTimestampMs = now;
  stopAllAudioAlerts();

  const playTone = (startOffsetSec, freqHz, durationSec) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const startAt = ctx.currentTime + startOffsetSec;
    const stopAt = startAt + durationSec;

    osc.type = "sine";
    osc.frequency.setValueAtTime(freqHz, startAt);

    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.exponentialRampToValueAtTime(0.18, startAt + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, stopAt);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.onended = () => {
      activeNodes = activeNodes.filter((n) => n !== osc);
    };

    osc.start(startAt);
    osc.stop(stopAt);
    activeNodes.push(osc);
  };

  // Clean two-pulse automotive alert chime
  playTone(0.0, 980, 0.16);
  playTone(0.2, 1240, 0.22);
  return true;
}
