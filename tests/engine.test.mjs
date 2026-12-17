import { GBNSimulation, makeSampleFile, reassemble, reassembleInfo, sha256Hex, sha256Pure, packetize, fmtTime } from '../src/gbnEngine.js';
import { DEFAULT_SETTINGS, DEMO_FILE_SIZE, caseConfig } from '../src/cases.js';
import { createHash, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

const runAll = (sim) => { let g = 0; while (sim.stepOne() && g++ < 1e6); return sim; };
const trace = (label, sim) => {
  console.log(`--- ${label} ---`);
  for (const e of sim.log) console.log(fmtTime(e.time), e.type.padEnd(12), String(e.ref).padEnd(9), e.desc);
};

const file = makeSampleFile(DEMO_FILE_SIZE); // 1.5 MB -> 5 packets of 300 KB

// Case A: m = 2, N = 3 (safe), packet 1 lost once
{
  const sim = runAll(new GBNSimulation(file, caseConfig('A', DEFAULT_SETTINGS)));
  trace('Case A (N = 3, m = 2)', sim);
  assert.equal(sim.M, 4);
  assert.equal(sim.N, 3);
  assert.ok(sim.finished && !sim.aborted, 'Case A completes');
  assert.equal(sim.stats.wrongAccepts, 0, 'Case A never accepts an old frame');
  assert.ok(sim.stats.discarded >= 1, 'Case A discards out-of-order packets');
  assert.ok(sim.stats.timeouts >= 1 && sim.stats.retransmissions >= 1, 'Case A retransmits after timeout');
  assert.ok(sim.flights.every((f) => f.wire < 4), 'wire numbers stay in 0..3');
  assert.ok(sim.flights.some((f) => f.kind === 'frame' && f.seq >= 4 && f.wire === f.seq % 4), 'sequence numbers wrap');
  const rebuilt = reassemble(sim);
  const [h1, h2] = [await sha256Hex(file), await sha256Hex(rebuilt)];
  assert.equal(h1, h2);
  console.log('Case A stats', sim.stats);
  console.log('Case A SHA-256 match:', h1);
}

// Case B: m = 2, N = 4 (= 2^m), ACKs of the first window lost
{
  const sim = runAll(new GBNSimulation(file, caseConfig('B', DEFAULT_SETTINGS)));
  trace('Case B (N = 4, m = 2)', sim);
  assert.equal(sim.N, 4);
  assert.ok(sim.stats.wrongAccepts >= 1, 'Case B shows the ambiguity');
  const first = sim.log.find((e) => e.type === 'WRONG_ACCEPT');
  assert.equal(first.wire, 0, 'old packet 0 is the first one accepted as new data');
  const { bytes } = reassembleInfo(sim);
  assert.notEqual(await sha256Hex(bytes), await sha256Hex(file), 'Case B corrupts the file');
  console.log('Case B stats', sim.stats);
}

// Invalid mode off: Case B is clamped to N = 2^m - 1 and behaves correctly
{
  const s = { ...DEFAULT_SETTINGS, invalidMode: false };
  const sim = runAll(new GBNSimulation(file, caseConfig('B', s)));
  assert.equal(sim.N, 3);
  assert.equal(sim.stats.wrongAccepts, 0);
  assert.deepEqual(Buffer.from(reassemble(sim)), Buffer.from(file));
  console.log('Case B clamped to N = 3: no ambiguity, file intact');
}

// Pure-JS SHA-256 fallback matches Node crypto
for (const n of [0, 1, 55, 56, 63, 64, 65, 1000, 4096, 100003]) {
  const d = new Uint8Array(randomBytes(n));
  assert.equal(sha256Pure(d), createHash('sha256').update(d).digest('hex'), 'pure sha256 size ' + n);
}
console.log('pure SHA-256 fallback matches node:crypto');

// Safe configurations (N <= 2^m - 1) with random data AND ACK loss always deliver the exact file
let safeRuns = 0;
for (let m = 1; m <= 4; m++) {
  const M = 1 << m;
  for (const N of [1, Math.max(1, M - 1)]) {
    for (let seed = 1; seed <= 6; seed++) {
      const data = new Uint8Array(randomBytes(20000 + seed * 777));
      const sim = runAll(new GBNSimulation(data, {
        m, windowSize: N, packetSize: 700, dataLossMode: 'random', dataLossPercent: 25,
        ackLossMode: 'random', ackLossPercent: 25, seed: seed * 31 + m,
      }));
      assert.ok(sim.finished && !sim.aborted, `finished m=${m} N=${N} seed=${seed}`);
      assert.equal(sim.stats.wrongAccepts, 0, `no wrong accepts m=${m} N=${N}`);
      assert.deepEqual(Buffer.from(reassemble(sim)), Buffer.from(data), `intact m=${m} N=${N} seed=${seed}`);
      safeRuns++;
    }
  }
}
console.log(`${safeRuns} safe random-loss runs (m = 1..4, N <= 2^m - 1): all files intact, zero wrong accepts`);

// Unsafe N = 2^m with random ACK loss: count how often the file is corrupted
{
  let corrupted = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const data = new Uint8Array(randomBytes(15000));
    const sim = runAll(new GBNSimulation(data, {
      m: 2, windowSize: 4, packetSize: 500, ackLossMode: 'random', ackLossPercent: 40, seed,
    }));
    const { bytes } = reassembleInfo(sim);
    if (sim.stats.wrongAccepts > 0 || Buffer.compare(Buffer.from(bytes), Buffer.from(data)) !== 0) corrupted++;
  }
  console.log(`unsafe N = 2^m with 40% ACK loss: ${corrupted}/20 runs hit the ambiguity`);
  assert.ok(corrupted > 0);
}

assert.deepEqual(packetize(10000, 2048).map((p) => p.size), [2048, 2048, 2048, 2048, 1808]);
console.log('ALL ENGINE TESTS PASSED');
