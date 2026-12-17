// Go-Back-N ARQ simulation engine (v2).
// Single source of truth for packets, timers, ACKs, losses, retransmissions,
// sender window (S_f, S_n, N), receiver state (R_n), event log and statistics.
//
// Sequence numbers on the wire wrap modulo 2^m. The sender and receiver only
// compare wire numbers, exactly like the real protocol, so a window of N = 2^m
// produces the textbook sequence-number ambiguity. Internally every packet also
// keeps its absolute index, which lets the simulator *detect* (not prevent) the
// case where an old copy is wrongly accepted as new data.
//
// Pure JavaScript, no DOM access, so it can be unit-tested in Node.

export const START_TIME = 1000; // ms, so the first event reads 00:00:01.000

export const DEFAULT_CONFIG = {
  m: 2,                     // sequence-number bits; wire numbers are 0 .. 2^m - 1
  windowSize: 3,            // sender window N
  packetSize: 2048,         // bytes
  transmissionDelay: 800,   // ms, sender -> receiver travel time
  ackDelay: 600,            // ms, receiver -> sender travel time
  timeout: 2000,            // ms, sender retransmission timeout (must exceed the round trip)
  sendInterval: 200,        // ms, spacing between consecutive frame transmissions
  dataLossMode: 'none',     // 'list' | 'random' | 'none'
  dataLossList: [],         // absolute packet indexes lost on their first transmission
  dataLossPercent: 0,
  ackLossMode: 'none',      // 'list' | 'random' | 'none'
  ackLossList: [],          // R_n values whose first ACK is lost
  ackLossPercent: 0,
  seed: 42,                 // seed for reproducible random loss
  maxTime: 180000,          // ms of simulated time before a run is abandoned
};

// Split a file of `totalBytes` into [{seq, offset, size}]. The final packet may be smaller.
export function packetize(totalBytes, packetSize) {
  const size = Math.max(1, Math.floor(packetSize));
  const count = Math.ceil(totalBytes / size);
  const packets = new Array(count);
  for (let seq = 0; seq < count; seq++) {
    const offset = seq * size;
    packets[seq] = { seq, offset, size: Math.min(size, totalBytes - offset) };
  }
  return packets;
}

// Format milliseconds as HH:MM:SS.mmm
export function fmtTime(ms) {
  const t = Math.max(0, Math.round(ms));
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const h = Math.floor(t / 3600000);
  const m = Math.floor(t / 60000) % 60;
  const s = Math.floor(t / 1000) % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(t % 1000, 3)}`;
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(2)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

// Seeded PRNG (mulberry32) so random loss is reproducible after RESET.
export function mulberry32(seed) {
  let a = seed | 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function parseLossList(text) {
  return String(text || '')
    .split(/[\s,]+/)
    .map((s) => parseInt(s, 10))
    .filter((n) => Number.isInteger(n) && n >= 0);
}

export function detectFileType(name, mime) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const table = {
    pdf: ['PDF Document', 'application/pdf'],
    txt: ['Plain Text (TXT)', 'text/plain'],
    jpg: ['JPEG Image', 'image/jpeg'],
    jpeg: ['JPEG Image', 'image/jpeg'],
    png: ['PNG Image', 'image/png'],
    mp3: ['MP3 Audio', 'audio/mpeg'],
    mp4: ['MP4 Video', 'video/mp4'],
    docx: ['Word Document (DOCX)', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  };
  if (table[ext]) return { label: table[ext][0], mime: mime || table[ext][1] };
  return { label: `Binary file (.${ext || 'bin'})`, mime: mime || 'application/octet-stream' };
}

// Sample file used by default so the demo works without uploading.
export function makeSampleFile(sizeBytes = 10240) {
  // Repeat a numbered block of text; each 4 KB block is unique, so packets differ from each other.
  const out = new Uint8Array(sizeBytes);
  const enc = new TextEncoder();
  let off = 0;
  let block = 0;
  while (off < sizeBytes) {
    const text = `Block ${String(block).padStart(6, '0')}: Go-Back-N ARQ lecture notes - sliding window, cumulative ACKs, timers.\n`.repeat(40);
    const bytes = enc.encode(text);
    const n = Math.min(bytes.length, sizeBytes - off);
    out.set(bytes.subarray(0, n), off);
    off += n;
    block++;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The simulator
// ---------------------------------------------------------------------------
export class GBNSimulation {
  constructor(bytes, options = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...options };
    this.cfg.m = Math.min(6, Math.max(1, Math.floor(this.cfg.m)));
    this.cfg.windowSize = Math.max(1, Math.floor(this.cfg.windowSize));
    this.M = 1 << this.cfg.m;            // size of the sequence-number space
    this.N = this.cfg.windowSize;        // sender window
    this.bytes = bytes;                  // Uint8Array of the original file
    this.packets = packetize(bytes.length, this.cfg.packetSize);
    this.total = this.packets.length;

    // Per-packet state (indexed by absolute packet number)
    this.tx = this.packets.map(() => ({ txState: 'notSent', txCount: 0, acked: false, delivered: false }));
    this.received = new Array(this.total).fill(null); // receiver's delivered data, by delivery position

    // Sender state (absolute counters; wire numbers are these mod M)
    this.base = 0;        // S_f: first unacknowledged
    this.nextSeq = 0;     // S_n: next new packet to send
    this.timerId = 0;
    this.timerActive = false;
    this.timers = [];     // {id, start, end, deadline, restart, base}
    this.retransQueue = [];
    this.sendScheduled = false;
    this.lastSendTime = -Infinity;

    // Receiver state
    this.expected = 0;    // R_n (absolute count of delivered packets)
    this.lastAcceptedWire = null;
    this.deliveredFrom = [];  // receiver position -> packet actually delivered there

    // Scheduler
    this.clock = START_TIME;
    this.queue = [];
    this.orderCounter = 0;
    this.idCounter = 0;

    // Outputs
    this.log = [];
    this.flights = [];   // animation records for packets and ACKs
    this.flightById = new Map();
    this.stats = {
      sent: 0, retransmissions: 0, received: 0, discarded: 0, lost: 0,
      acksSent: 0, acksReceived: 0, acksLost: 0, timeouts: 0, wrongAccepts: 0,
    };
    this.ackLostOnce = new Set();
    this.finished = this.total === 0;
    this.aborted = false;
    this.rand = mulberry32(this.cfg.seed);
    this.version = 0;

    if (this.total > 0) this.scheduleSend();
  }

  wire(seq) { return seq % this.M; }

  // ---- scheduler ---------------------------------------------------------
  schedule(time, type, data = {}) {
    this.queue.push({ time, order: this.orderCounter++, type, data });
  }

  nextIndex() {
    let mi = 0;
    const q = this.queue;
    for (let i = 1; i < q.length; i++) {
      const a = q[i], b = q[mi];
      if (a.time < b.time || (a.time === b.time && a.order < b.order)) mi = i;
    }
    return mi;
  }

  // Execute the single earliest event. Returns the log entry it produced, or null.
  step() {
    if (!this.queue.length) return null;
    const ev = this.queue.splice(this.nextIndex(), 1)[0];
    if (ev.time > START_TIME + this.cfg.maxTime) {
      this.queue = [];
      this.aborted = true;
      this.finished = true;
      return this.addLog('DONE', '-', 'Simulation stopped: time limit reached without completing the transfer');
    }
    this.clock = Math.max(this.clock, ev.time);
    this.version++;
    switch (ev.type) {
      case 'SEND': return this.handleSend();
      case 'LOSS': return this.handleLoss(ev.data);
      case 'ARRIVE': return this.handleArrive(ev.data);
      case 'ACK_SEND': return this.handleAckSend(ev.data);
      case 'ACK_ARRIVE': return this.handleAckArrive(ev.data);
      case 'ACK_LOST': return this.handleAckLost(ev.data);
      case 'TIMEOUT': return this.handleTimeout(ev.data);
      case 'DONE': {
        this.queue = []; // transfer complete: stale copies still in flight are ignored
        return this.addLog('DONE', 'ALL', 'ALL OUTSTANDING FRAMES ACKNOWLEDGED - transfer complete');
      }
      default: return null;
    }
  }

  // NEXT STEP: run events until exactly one visible event has been logged.
  stepOne() {
    let entry = null;
    while (!entry && this.queue.length) entry = this.step();
    return entry;
  }

  // AUTOMATIC mode: process every event scheduled up to time t.
  runUntil(t) {
    while (this.queue.length) {
      const next = this.queue[this.nextIndex()];
      if (next.time > t) break;
      this.step();
    }
    if (t > this.clock && !this.finished) this.clock = t;
    return this.clock;
  }

  addLog(type, ref, desc, extra = {}) {
    const entry = { id: this.log.length + 1, time: this.clock, type, ref, desc, ...extra };
    this.log.push(entry);
    return entry;
  }

  // ---- sender ------------------------------------------------------------
  canSendNew() {
    return this.nextSeq < this.total && this.nextSeq - this.base < this.N;
  }

  scheduleSend() {
    if (this.sendScheduled) return;
    const at = Math.max(this.clock, this.lastSendTime + this.cfg.sendInterval);
    this.sendScheduled = true;
    this.schedule(at, 'SEND');
  }

  closeActiveTimer() {
    const t = this.timers[this.timers.length - 1];
    if (t && t.end == null) t.end = this.clock;
  }

  startTimer() {
    this.closeActiveTimer();
    this.timerId++;
    this.timerActive = true;
    this.timers.push({
      id: this.timerId, start: this.clock, end: null, deadline: this.clock + this.cfg.timeout,
      restart: this.timers.length > 0, base: this.base,
    });
    this.schedule(this.clock + this.cfg.timeout, 'TIMEOUT', { id: this.timerId });
  }

  cancelTimer() {
    this.closeActiveTimer();
    this.timerId++;
    this.timerActive = false;
  }

  handleSend() {
    this.sendScheduled = false;
    while (this.retransQueue.length && this.retransQueue[0] < this.base) this.retransQueue.shift();

    let seq = -1;
    let isRetrans = false;
    if (this.retransQueue.length) {
      seq = this.retransQueue.shift();
      isRetrans = true;
    } else if (this.canSendNew()) {
      seq = this.nextSeq++;
      if (!this.timerActive) this.startTimer(); // the oldest outstanding packet gets a timer
    }
    if (seq < 0) return null;

    const entry = this.transmit(seq, isRetrans);
    this.lastSendTime = this.clock;
    if (this.retransQueue.length || this.canSendNew()) this.scheduleSend();
    return entry;
  }

  decideDataLoss(seq, isRetrans) {
    const c = this.cfg;
    if (c.dataLossMode === 'list') return !isRetrans && c.dataLossList.includes(seq);
    if (c.dataLossMode === 'random') return this.rand() * 100 < Math.min(90, c.dataLossPercent);
    return false;
  }

  decideAckLoss(n) {
    const c = this.cfg;
    if (c.ackLossMode === 'list') {
      if (c.ackLossList.includes(n) && !this.ackLostOnce.has(n)) {
        this.ackLostOnce.add(n);
        return true;
      }
      return false;
    }
    if (c.ackLossMode === 'random') return this.rand() * 100 < Math.min(90, c.ackLossPercent);
    return false;
  }

  transmit(seq, isRetrans) {
    const p = this.packets[seq];
    const st = this.tx[seq];
    st.txCount++;
    st.txState = 'inTransit';
    this.stats.sent++;
    if (isRetrans) this.stats.retransmissions++;

    const wire = this.wire(seq);
    const lost = this.decideDataLoss(seq, isRetrans);
    const travel = this.cfg.transmissionDelay;
    const flight = {
      id: ++this.idCounter, kind: 'frame', seq, wire, retrans: isRetrans, lost,
      depart: this.clock,
      arrive: this.clock + (lost ? travel / 2 : travel), // lost packets vanish halfway
      outcome: null,
    };
    this.flights.push(flight);
    this.flightById.set(flight.id, flight);

    if (lost) {
      this.schedule(flight.arrive, 'LOSS', { seq, fid: flight.id });
    } else {
      this.schedule(flight.arrive, 'ARRIVE', {
        seq, wire, fid: flight.id, data: this.bytes.subarray(p.offset, p.offset + p.size),
      });
    }

    const win = `S_f = ${this.wire(this.base)}, S_n = ${this.wire(this.nextSeq)}`;
    if (isRetrans) {
      return this.addLog('RETRANSMIT', `Packet ${wire}`,
        `Go-Back-N retransmission of outstanding packet ${wire} (${p.size} bytes); ${win}`, { seq, wire, fid: flight.id });
    }
    return this.addLog('SEND', `Packet ${wire}`,
      `Packet transmitted (${p.size} bytes); ${win}`, { seq, wire, fid: flight.id });
  }

  handleLoss({ seq, fid }) {
    this.stats.lost++;
    this.tx[seq].txState = 'lost';
    this.flightById.get(fid).outcome = 'lost';
    const wire = this.wire(seq);
    return this.addLog('LOSS', `Packet ${wire}`, 'Packet lost in the channel - it never reaches the receiver', { seq, wire, fid });
  }

  handleAckArrive({ w, fid }) {
    this.stats.acksReceived++;
    this.flightById.get(fid).outcome = 'delivered';

    // The sender only sees the wire number. It is a cumulative ACK for every
    // outstanding packet before wire number w.
    const outstanding = this.nextSeq - this.base;
    const delta = (w - this.wire(this.base) + this.M) % this.M;

    if (delta > 0 && delta <= outstanding) {
      const old = this.base;
      for (let s = old; s < old + delta; s++) this.tx[s].acked = true;
      this.base = old + delta;
      const entry = this.addLog('ACK_RECV', `ACK ${w}`,
        `Cumulative ACK ${w} received: window slides, S_f = ${this.wire(this.base)}`, { ack: w, fid });

      if (this.base >= this.total) {
        this.finished = true;
        this.cancelTimer();
        this.schedule(this.clock, 'DONE');
      } else if (this.base < this.nextSeq) {
        this.startTimer();          // restart the timer for the new oldest outstanding packet
      } else {
        this.cancelTimer();         // nothing outstanding
      }
      if (this.canSendNew()) this.scheduleSend();
      return entry;
    }

    this.flightById.get(fid).outcome = 'dup';
    return this.addLog('DUP_ACK', `ACK ${w}`,
      `Duplicate ACK ${w}: no new packet acknowledged (S_f stays ${this.wire(this.base)})`, { ack: w, fid });
  }

  handleAckLost({ w, fid }) {
    this.stats.acksLost++;
    this.flightById.get(fid).outcome = 'lost';
    return this.addLog('ACK_LOST', `ACK ${w}`, `ACK ${w} lost in the channel - the sender never sees it`, { ack: w, fid });
  }

  handleTimeout({ id }) {
    if (!this.timerActive || id !== this.timerId) return null; // stale timer
    if (this.base >= this.nextSeq) { this.cancelTimer(); return null; }
    this.stats.timeouts++;
    const first = this.wire(this.base);
    const last = this.wire(this.nextSeq - 1);
    const entry = this.addLog('TIMEOUT', `Packet ${first}`,
      `Timer expired for oldest unacknowledged packet ${first}: go back and resend packets ${first}..${last}`,
      { seq: this.base, wire: first });
    this.retransQueue = [];
    for (let s = this.base; s < this.nextSeq; s++) this.retransQueue.push(s);
    this.startTimer();
    this.scheduleSend();
    return entry;
  }

  // ---- receiver ----------------------------------------------------------
  handleArrive({ seq, wire, fid, data }) {
    const flight = this.flightById.get(fid);
    const rn = this.wire(this.expected);

    if (wire === rn) {
      // The receiver accepts anything carrying sequence number R_n.
      const stale = seq !== this.expected;
      this.deliveredFrom[this.expected] = seq;   // which packet filled this receiver position
      if (this.expected < this.total) this.received[this.expected] = data;
      this.expected++;
      this.lastAcceptedWire = wire;
      this.schedule(this.clock, 'ACK_SEND', { n: this.expected });

      if (stale) {
        this.stats.wrongAccepts++;
        const wasDelivered = this.tx[seq].delivered;
        this.tx[seq].txState = 'wrongAccepted';
        this.tx[seq].delivered = true;
        flight.outcome = 'wrong';
        return this.addLog('WRONG_ACCEPT', `Packet ${wire}`,
          wasDelivered
            ? `OLD FRAME INCORRECTLY ACCEPTED AS NEW DATA: this is an old copy, but its number ${wire} equals R_n = ${rn}`
            : `Accepted in the wrong position: earlier old copies already shifted R_n, so this packet lands in the wrong place`,
          { seq, wire, fid });
      }
      this.tx[seq].delivered = true;
      this.stats.received++;
      this.tx[seq].txState = 'received';
      flight.outcome = 'received';
      return this.addLog('RECEIVE', `Packet ${wire}`,
        `Accepted in sequence; R_n advances to ${this.wire(this.expected)}`, { seq, wire, fid });
    }

    // Go-Back-N receiver (window 1): anything that is not R_n is discarded.
    this.stats.discarded++;
    this.tx[seq].txState = 'discarded';
    const duplicate = seq < this.expected;
    flight.outcome = duplicate ? 'duplicate' : 'discarded';
    this.schedule(this.clock, 'ACK_SEND', { n: this.expected });
    return this.addLog('DISCARD', `Packet ${wire}`,
      duplicate
        ? `Duplicate packet ${wire} discarded (R_n = ${rn})`
        : `OUT OF ORDER - packet ${wire} discarded (receiver expects R_n = ${rn})`,
      { seq, wire, fid, duplicate });
  }

  handleAckSend({ n }) {
    this.stats.acksSent++;
    const w = this.wire(n);
    const lost = this.decideAckLoss(n);
    const flight = {
      id: ++this.idCounter, kind: 'ack', wire: w, ackAbs: n, lost,
      depart: this.clock,
      arrive: this.clock + (lost ? this.cfg.ackDelay / 2 : this.cfg.ackDelay),
      outcome: null,
    };
    this.flights.push(flight);
    this.flightById.set(flight.id, flight);
    this.schedule(flight.arrive, lost ? 'ACK_LOST' : 'ACK_ARRIVE', { w, fid: flight.id });
    return this.addLog('ACK', `ACK ${w}`, `Cumulative ACK sent - next expected R_n = ${w}`, { ack: w, fid: flight.id });
  }

  // ---- snapshot for the UI ----------------------------------------------
  snapshot() {
    return {
      version: this.version,
      clock: this.clock,
      base: this.base,
      nextSeq: this.nextSeq,
      expected: this.expected,
      total: this.total,
      M: this.M,
      N: this.N,
      m: this.cfg.m,
      finished: this.finished,
      aborted: this.aborted,
      timerActive: this.timerActive,
      stats: { ...this.stats },
      log: this.log.slice(),
      packets: this.packets.map((p, i) => ({ ...p, wire: this.wire(i), ...this.tx[i] })),
    };
  }
}

// Build the receiver's file from delivered data only (binary-safe copy at offsets).
// Missing positions are left as zero bytes and counted.
export function reassembleInfo(sim) {
  const out = new Uint8Array(sim.bytes.length);
  let missing = 0;
  for (let seq = 0; seq < sim.total; seq++) {
    const data = sim.received[seq];
    if (!data) { missing++; continue; }
    const p = sim.packets[seq];
    out.set(data.subarray(0, Math.min(data.length, p.size)), p.offset);
  }
  return { bytes: out, missing };
}

export function reassemble(sim) {
  return reassembleInfo(sim).bytes;
}

// ---------------------------------------------------------------------------
// SHA-256: Web Crypto when available, pure-JS fallback otherwise.
// ---------------------------------------------------------------------------
const K256 = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function toHex(u8) {
  return Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function sha256Pure(data) {
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  const len = data.length;
  const padLen = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(padLen);
  buf.set(data);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  const bitLen = len * 8;
  dv.setUint32(padLen - 4, bitLen >>> 0);
  dv.setUint32(padLen - 8, Math.floor(bitLen / 4294967296));

  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const W = new Uint32Array(64);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K256[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  H.forEach((v, i) => odv.setUint32(i * 4, v >>> 0));
  return toHex(out);
}

export async function sha256Hex(bytes) {
  if (globalThis.crypto && globalThis.crypto.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return toHex(new Uint8Array(digest));
  }
  return sha256Pure(bytes);
}
