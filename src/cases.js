// Engine configurations for the two side-by-side textbook diagrams.
// Shared by the UI and the tests so both run exactly the same scenarios.

export const PACKET_SIZE = 300 * 1024;          // fixed: 300 KB per packet
export const DEMO_FILE_SIZE = 5 * PACKET_SIZE; // built-in demo file: 1.5 MB = 5 packets

// Fixed parameters (not user-editable).
export const DEFAULT_SETTINGS = {
  m: 2,                    // sequence bits -> numbers 0..3
  nA: 3,                   // Case A window: 2^m - 1 (safe)
  nB: 4,                   // Case B window: 2^m (ambiguous)
  invalidMode: true,       // allow N > 2^m - 1 for the educational Case B
  packetSize: PACKET_SIZE,
  transmissionDelay: 800,
  ackDelay: 600,
  timeout: 2000,
  sendInterval: 200,
  dataLoss: 'preset',      // 'preset' | 'random' | 'none'
  ackLoss: 'preset',       // 'preset' | 'random' | 'none'
  dataLossPercent: 20,
  ackLossPercent: 20,
  speed: 'normal',
};

export const CASES = {
  A: {
    title: 'Window Size < 2^m – Correct Go-Back-N Operation',
    heading: 'Case A: Send Window Size < 2^m',
    info: 'CORRECT OPERATION – DUPLICATE FRAMES ARE DISCARDED',
    presetText: 'Preset: packet 1 is lost once; packet 2 arrives out of order and is discarded; timeout resends 1, 2, 3.',
  },
  B: {
    title: 'Window Size = 2^m – Sequence Number Ambiguity',
    heading: 'Case B: Send Window Size = 2^m',
    info: 'PROTOCOL AMBIGUITY – OLD FRAME INCORRECTLY ACCEPTED AS NEW DATA',
    presetText: 'Preset: all ACKs for the first window are lost; after the timeout the old packet 0 is resent and accepted as new data.',
  },
};

export function effectiveWindow(which, s) {
  const M = 1 << Number(s.m);
  let N = Math.max(1, Math.floor(Number(which === 'A' ? s.nA : s.nB)) || 1);
  if (!s.invalidMode) N = Math.min(N, M - 1);
  return Math.max(1, N);
}

export function caseConfig(which, s, seedOffset = 0) {
  const N = effectiveWindow(which, s);
  const presetData = which === 'A' ? [1] : [];
  const presetAck = which === 'A' ? [] : Array.from({ length: N }, (_, i) => i + 1);
  const mode = (sel, list) => (sel === 'preset' ? (list.length ? 'list' : 'none') : sel);
  return {
    m: Number(s.m),
    windowSize: N,
    packetSize: Number(s.packetSize),
    transmissionDelay: Number(s.transmissionDelay),
    ackDelay: Number(s.ackDelay),
    timeout: Number(s.timeout),
    sendInterval: Number(s.sendInterval),
    dataLossMode: mode(s.dataLoss, presetData),
    dataLossList: presetData,
    dataLossPercent: Number(s.dataLossPercent),
    ackLossMode: mode(s.ackLoss, presetAck),
    ackLossList: presetAck,
    ackLossPercent: Number(s.ackLossPercent),
    seed: 42 + seedOffset + (which === 'B' ? 1000 : 0),
  };
}
