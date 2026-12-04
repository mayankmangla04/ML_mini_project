import assert from "node:assert/strict";

// Mock browser globals for audioAlert.js unit verification before importing it
let intervalCounter = 0;
let activeIntervals = new Set();
globalThis.setInterval = ((fn) => {
  intervalCounter += 1;
  const id = intervalCounter;
  activeIntervals.add(id);
  return id;
});
globalThis.clearInterval = ((id) => {
  activeIntervals.delete(id);
});

class MockOscillator {
  constructor() {
    this.type = "sine";
    this.frequency = { setValueAtTime() {}, linearRampToValueAtTime() {} };
    this.onended = null;
  }
  connect() {}
  start() {}
  stop() {}
  disconnect() {}
}
class MockGain {
  constructor() {
    this.gain = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  }
  connect() {}
}
class MockAudioContext {
  constructor() {
    this.state = "suspended";
    this.currentTime = 0;
    this.destination = {};
  }
  async resume() {
    this.state = "running";
  }
  createOscillator() {
    return new MockOscillator();
  }
  createGain() {
    return new MockGain();
  }
}

globalThis.window = { AudioContext: MockAudioContext };

const audioAlert = await import("../src/utils/audioAlert.js");
const gpsStops = await import("../src/utils/gpsStops.js");

// 1. Single audio instance verification (no overlapping siren intervals)
const blockedBeforeGesture = audioAlert.startEmergencyAlarmLoop();
assert.equal(blockedBeforeGesture.blocked, true);
assert.equal(activeIntervals.size, 0);

const unlocked = await audioAlert.unlockAudioAlert();
assert.equal(unlocked, true);

const firstLoop = audioAlert.startEmergencyAlarmLoop();
const secondLoop = audioAlert.startEmergencyAlarmLoop();
const thirdLoop = audioAlert.startEmergencyAlarmLoop();
assert.equal(firstLoop.started, true);
assert.equal(secondLoop.started, true);
assert.equal(thirdLoop.started, true);
assert.equal(activeIntervals.size, 1, "Emergency alarm must maintain strictly ONE interval loop");
assert.equal(audioAlert.getAudioPlaybackState().emergencyPlaying, true);

audioAlert.stopEmergencyAlarm();
assert.equal(activeIntervals.size, 0);
assert.equal(audioAlert.getAudioPlaybackState().emergencyPlaying, false);

// 2. GPS throttling prevents API spam while allowing immediate escalation
const p0 = { lat: 27.4924, lon: 77.6737, accuracyMeters: 25, timestampMs: 1_000_000 };
const initial = gpsStops.shouldFetchNearbyStops({
  nextPosition: p0,
  nowMs: 1_000_000,
  hasLoadedOnce: false,
});
assert.equal(initial.shouldFetch, true);
assert.equal(initial.reason, "initial_gps_lock");

// Stationary GPS jitter 5s later must be throttled
const pJitter = { lat: 27.4925, lon: 77.6738, accuracyMeters: 25, timestampMs: 1_005_000 };
const throttled = gpsStops.shouldFetchNearbyStops({
  nextPosition: pJitter,
  lastFetchPosition: p0,
  lastFetchAtMs: 1_000_000,
  nowMs: 1_005_000,
  warningLevel: "NORMAL",
  lastWarningLevel: "NORMAL",
  hasLoadedOnce: true,
});
assert.equal(throttled.shouldFetch, false);
assert.equal(throttled.reason, "throttled");

// Escalation NORMAL -> CRITICAL after >= 10s allows immediate refresh
const escalated = gpsStops.shouldFetchNearbyStops({
  nextPosition: pJitter,
  lastFetchPosition: p0,
  lastFetchAtMs: 1_000_000,
  nowMs: 1_012_000,
  warningLevel: "CRITICAL",
  lastWarningLevel: "NORMAL",
  hasLoadedOnce: true,
});
assert.equal(escalated.shouldFetch, true);
assert.equal(escalated.reason, "warning_escalation");

// Significant movement >= 0.4km triggers refresh after cooldown
const pMoved = { lat: 27.501, lon: 77.6737, accuracyMeters: 25, timestampMs: 1_015_000 };
const movedDecision = gpsStops.shouldFetchNearbyStops({
  nextPosition: pMoved,
  lastFetchPosition: p0,
  lastFetchAtMs: 1_000_000,
  nowMs: 1_015_000,
  warningLevel: "NORMAL",
  lastWarningLevel: "NORMAL",
  hasLoadedOnce: true,
});
assert.equal(movedDecision.shouldFetch, true);
assert.equal(movedDecision.reason, "moved_threshold");

// 3. Stale & poor accuracy detection
const staleQuality = gpsStops.evaluateGpsQuality(
  { lat: 27.49, lon: 77.67, accuracyMeters: 2500, timestampMs: 1_000_000 },
  1_200_000
);
assert.equal(staleQuality.isStale, true);
assert.equal(staleQuality.isPoorAccuracy, true);

// 4. Priority ordering in NORMAL vs CRITICAL
const sampleStops = [
  { id: "c1", name: "Mini Mart", category: "convenience_stores", distance_from_current_km: 0.7 },
  { id: "r1", name: "Highway Rest Area", category: "rest_areas", distance_from_current_km: 0.9 },
  { id: "f1", name: "Fuel Stop", category: "petrol_pumps", distance_from_current_km: 1.5 },
];
const normalSorted = gpsStops.prioritizeNearbyStops(sampleStops, "NORMAL");
assert.equal(normalSorted[0].id, "c1");

const criticalSorted = gpsStops.prioritizeNearbyStops(sampleStops, "CRITICAL");
assert.equal(criticalSorted[0].id, "r1", "CRITICAL mode prioritizes designated rest area within close range");

// 5. Geolocation error fallback messages
assert.equal(gpsStops.mapGeolocationError({ code: 1 }).code, "PERMISSION_DENIED");
assert.equal(gpsStops.mapGeolocationError({ code: 2 }).code, "POSITION_UNAVAILABLE");
assert.equal(gpsStops.mapGeolocationError({ code: 3 }).code, "TIMEOUT");

console.log("ALL FRONTEND AUDIO & GPS UNIT TESTS PASSED");
