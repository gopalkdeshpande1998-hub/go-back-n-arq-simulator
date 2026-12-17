import React, { useState, useRef, useEffect, useReducer } from 'react';
import {
  GBNSimulation, START_TIME, packetize, fmtTime, formatBytes,
  detectFileType, makeSampleFile, reassembleInfo, sha256Hex,
} from './gbnEngine.js';
import { DEFAULT_SETTINGS, CASES, PACKET_SIZE, DEMO_FILE_SIZE, caseConfig } from './cases.js';

// Fixed animation pace: simulation ms per real ms (automatic) and arrow time per NEXT STEP.
const SIM_PER_MS = 0.3;   // slower: 1 s of protocol time takes about 3.3 s on screen
const STEP_MS = 2200;      // each NEXT STEP arrow takes 2.2 s

const C = {
  blue: '#1d4ed8', orange: '#ea7a0c', green: '#15803d', red: '#dc2626',
  grey: '#9ca3af', ink: '#111827', hl: '#facc15',
};

// Sequence-diagram geometry (SVG user units)
const W = 640;
const H = 760;
const TIME_LINE_X = 100;
const S_X = 250;
const R_X = 520;
const STRIP_Y = 40;
const BOX = 26;
const BW = 30;
const LANE_TOP = 118;
const BOTTOM = H - 10;
const SPAN = 4200;       // ms visible by default
const MAX_SPAN = 9000;   // longer runs scroll, newest events at the bottom

const secs = (t) => `${(t / 1000).toFixed(3)}s`;
const caseKeys = ['A', 'B'];

function demoFileObject() {
  const bytes = makeSampleFile(DEMO_FILE_SIZE);
  return { name: 'GBN_Demo_File.txt', size: bytes.length, mime: 'text/plain', bytes };
}

const EVENT_NAME = {
  SEND: 'Send', RETRANSMIT: 'Retransmit', RECEIVE: 'Accept', LOSS: 'Packet lost', DISCARD: 'Discard',
  ACK: 'ACK sent', ACK_RECV: 'ACK received', DUP_ACK: 'Duplicate ACK', ACK_LOST: 'ACK lost',
  TIMEOUT: 'Timeout', WRONG_ACCEPT: 'Wrong accept', DONE: 'Done',
};

// Progress of an arrow: wall clock for packets created by NEXT STEP, simulation clock otherwise.
function progress(f, view, now, manualMs) {
  if (f.stamp != null) return Math.min(1, Math.max(0, (now - f.stamp) / manualMs));
  const dur = Math.max(1, f.arrive - f.depart);
  return Math.min(1, Math.max(0, (view - f.depart) / dur));
}

// ---------------------------------------------------------------------------
// Textbook-style sequence diagram for one case
// ---------------------------------------------------------------------------
function SeqDiagram({ sim, preview, now, manualMs }) {
  const M = sim ? sim.M : preview.M;
  const N = sim ? sim.N : preview.N;
  const total = sim ? sim.total : preview.total;
  const base = sim ? sim.base : 0;
  const nextSeq = sim ? sim.nextSeq : 0;
  const expected = sim ? sim.expected : 0;
  const view = sim ? sim.clock : START_TIME;
  const log = sim ? sim.log : [];
  const flights = sim ? sim.flights : [];
  const timers = sim ? sim.timers : [];
  const current = log.length ? log[log.length - 1] : null;

  // Vertical time axis
  const need = view - START_TIME + 700;
  const span = Math.min(Math.max(SPAN, need), MAX_SPAN);
  const px = (BOTTOM - 14 - LANE_TOP) / span;
  const tTop = need <= span ? START_TIME - 150 : view - span * 0.85;
  const yOf = (t) => LANE_TOP + (t - tTop) * px;
  const visible = (t) => t >= tTop - 100 && t <= tTop + span + 100;

  // The diagram box scrolls on its own; keep the newest event in view as the run moves on.
  const svgRef = useRef(null);
  const curY = current ? yOf(current.time) : null;
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const box = svg.parentElement;
    if (curY == null) { box.scrollTop = 0; return; }
    const y = curY * (svg.clientHeight / H);
    if (y < box.scrollTop + 40 || y > box.scrollTop + box.clientHeight - 60) {
      box.scrollTo({ top: Math.max(0, y - box.clientHeight * 0.5), behavior: "smooth" });
    }
  }, [current ? current.id : -1]);

  // Sender window strip: one acknowledged box, the window, one box outside it
  const lo = Math.max(0, base - 1);
  const hi = Math.min(total, base + N + 1);
  const count = Math.max(0, hi - lo);
  const sx0 = S_X - (count * BW) / 2;
  const boxes = [];
  for (let s = lo; s < hi; s++) {
    const st = sim ? sim.tx[s] : { txCount: 0 };
    const inWin = s >= base && s < base + N;
    let cls;
    if (s < base) cls = 'acked';
    else if (!inWin) cls = 'outside';
    else if (st.txCount === 0) cls = 'ready';
    else if (st.txCount > 1) cls = 'retx';
    else cls = 'waiting';
    const hl = !!current && current.seq === s && ['SEND', 'RETRANSMIT', 'LOSS', 'TIMEOUT'].includes(current.type);
    boxes.push({ s, cls, x: sx0 + (s - lo) * BW, hl });
  }
  const winCount = Math.max(0, Math.min(N, total - base));
  const borderX = sx0 + (base - lo) * BW - 3;

  // Receiver slots 0 .. 2^m - 1
  const bwr = Math.min(30, Math.floor(230 / M));
  const rx0 = R_X - (M * bwr) / 2;
  const rn = expected % M;
  const lastAcc = sim ? sim.lastAcceptedWire : null;
  const rxHl = current && ['RECEIVE', 'DISCARD', 'WRONG_ACCEPT'].includes(current.type) ? current.wire : null;

  // TIME column rows, nudged apart when events share a timestamp
  const rows = [];
  let lastY = -Infinity;
  for (const e of log) {
    if (!visible(e.time)) continue;
    let y = yOf(e.time);
    if (y < LANE_TOP - 2 || y > BOTTOM - 4) continue;
    if (y < lastY + 14) y = lastY + 14;
    lastY = y;
    rows.push({ e, y });
  }
  const timeoutTimes = new Set(log.filter((e) => e.type === 'TIMEOUT').map((e) => e.time));

  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="seq-svg" role="img" aria-label="Go-Back-N sequence diagram">
      <defs>
        {[['b', C.blue], ['o', C.orange], ['g', C.green], ['r', C.red]].map(([k, col]) => (
          <marker key={k} id={`m${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0,0 L10,5 L0,10 z" fill={col} />
          </marker>
        ))}
        <marker id="mk" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="8" markerHeight="8" orient="auto">
          <path d="M0,0 L10,5 L0,10 z" fill={C.ink} />
        </marker>
      </defs>

      {/* headers */}
      <text x={S_X} y="18" textAnchor="middle" className="sd-head">Sender</text>
      <text x={R_X} y="18" textAnchor="middle" className="sd-head">Receiver</text>

      {/* sender sliding window */}
      {boxes.map((b) => (
        <g key={'s' + b.s}>
          {b.hl && <rect x={b.x - 3} y={STRIP_Y - 3} width={BOX + 6} height={BOX + 6} rx="4" fill={C.hl} />}
          <rect x={b.x} y={STRIP_Y} width={BOX} height={BOX} rx="2" className={`bx bx-${b.cls}`} />
          <text x={b.x + BOX / 2} y={STRIP_Y + 17} textAnchor="middle" className={`bx-t bx-t-${b.cls}`}>{b.s % M}</text>
        </g>
      ))}
      {winCount > 0 && (
        <rect
          x="0" y={STRIP_Y - 5} width={winCount * BW + 2} height={BOX + 10} rx="4"
          fill="none" stroke={C.blue} strokeWidth="2.2"
          style={{ transform: `translateX(${borderX}px)`, transition: 'transform 1s ease' }}
        />
      )}
      <text x={S_X} y={STRIP_Y + BOX + 22} textAnchor="middle" className="sd-var">
        S_f = {base % M}   S_n = {nextSeq % M}   N = {N}
      </text>

      {/* receiver slots */}
      {Array.from({ length: M }, (_, k) => {
        const x = rx0 + k * bwr;
        const cls = k === rn ? 'rn' : k === lastAcc ? 'acc' : 'free';
        return (
          <g key={'r' + k}>
            {rxHl === k && <rect x={x - 3} y={STRIP_Y - 3} width={bwr + 2} height={BOX + 6} rx="4" fill={C.hl} />}
            <rect x={x} y={STRIP_Y} width={bwr - 4} height={BOX} rx="2" className={`slot slot-${cls}`} />
            <text x={x + (bwr - 4) / 2} y={STRIP_Y + 17} textAnchor="middle" className="slot-t"
              style={{ fontSize: Math.min(12, bwr - 6) }}>{k}</text>
          </g>
        );
      })}
      <text x={R_X} y={STRIP_Y + BOX + 22} textAnchor="middle" className="sd-var">R_n = {rn}   (receiver window = 1)</text>

      {/* TIME axis */}
      <text transform={`translate(14, ${(LANE_TOP + BOTTOM) / 2}) rotate(90)`} textAnchor="middle" className="sd-timelabel">TIME</text>
      <line x1={TIME_LINE_X} y1={LANE_TOP - 8} x2={TIME_LINE_X} y2={BOTTOM - 4} stroke={C.ink} strokeWidth="1" markerEnd="url(#mk)" />
      {rows.map(({ e, y }) => (
        <text key={'t' + e.id} x={TIME_LINE_X - 6} y={y + 3.5} textAnchor="end"
          className={`sd-time ${current && current.id === e.id ? 'sd-time-cur' : ''}`}>{fmtTime(e.time)}</text>
      ))}

      {/* dashed sender / receiver timelines */}
      <line x1={S_X} y1={LANE_TOP - 8} x2={S_X} y2={BOTTOM} stroke={C.ink} strokeWidth="1.2" strokeDasharray="5 4" />
      <line x1={R_X} y1={LANE_TOP - 8} x2={R_X} y2={BOTTOM} stroke={C.ink} strokeWidth="1.2" strokeDasharray="5 4" />

      {/* timers on the sender timeline */}
      {timers.map((t) => {
        const end = t.end != null ? t.end : Math.min(view, t.deadline);
        if (!visible(t.start) && !visible(end)) return null;
        const y1 = Math.max(LANE_TOP - 6, yOf(t.start));
        const y2 = Math.min(BOTTOM, yOf(end));
        if (y2 < LANE_TOP - 6 || y1 > BOTTOM) return null;
        const showLabel = !timeoutTimes.has(t.start) && yOf(t.start) >= LANE_TOP - 4;
        return (
          <g key={'tm' + t.id}>
            <line x1={S_X - 7} y1={y1} x2={S_X - 7} y2={y2} stroke={C.orange} strokeWidth="4" opacity="0.55" />
            {showLabel && (
              <text x={S_X - 14} y={yOf(t.start) + 3.5} textAnchor="end" className="sd-timer">
                {t.restart ? 'timer restart' : 'timer start'}
              </text>
            )}
          </g>
        );
      })}

      {/* packets and ACKs */}
      {flights.map((f) => {
        if (!visible(f.depart) || f.depart > view + 0.5) return null;
        const isAck = f.kind === 'ack';
        const x1 = isAck ? R_X : S_X;
        const x2full = isAck ? S_X : R_X;
        const xEnd = f.lost ? (x1 + x2full) / 2 : x2full;
        const y1 = yOf(f.depart);
        const yEnd = yOf(f.arrive);
        if (y1 > BOTTOM + 40) return null;
        const p = progress(f, view, now, manualMs);
        const hx = x1 + (xEnd - x1) * p;
        const hy = y1 + (yEnd - y1) * p;
        let col = isAck ? C.green : f.retrans ? C.orange : C.blue;
        if (f.outcome === 'wrong') col = C.red;
        const mk = col === C.green ? 'url(#mg)' : col === C.orange ? 'url(#mo)' : col === C.red ? 'url(#mr)' : 'url(#mb)';
        const isCur = current && current.fid === f.id;
        const lx = x1 + (xEnd - x1) * 0.3;
        const ly = y1 + (yEnd - y1) * 0.3 - 6;
        const label = isAck
          ? `ACK ${f.wire} · ${secs(f.depart)}`
          : `Packet ${f.wire}${f.retrans ? ' (retx)' : ''} · ${secs(f.depart)}`;
        return (
          <g key={'f' + f.id}>
            {isCur && <line x1={x1} y1={y1} x2={hx} y2={hy} stroke={C.hl} strokeWidth="9" strokeLinecap="round" opacity="0.7" />}
            <line x1={x1} y1={y1} x2={xEnd} y2={yEnd} stroke={col} strokeWidth="1" opacity="0.2" />
            {p > 0 && (
              <line x1={x1} y1={y1} x2={hx} y2={hy} stroke={col} strokeWidth={isCur ? 2.6 : 1.7}
                markerEnd={p >= 1 && !f.lost ? mk : undefined} />
            )}
            <text x={lx} y={ly} textAnchor="middle" className="sd-lbl" fill={col}>{label}</text>
            {p < 1 && (
              <g>
                <rect x={hx - 17} y={hy - 8} width="34" height="16" rx={isAck ? 8 : 2} fill={col} />
                <text x={hx} y={hy + 4} textAnchor="middle" className="sd-box">{isAck ? `A${f.wire}` : `P${f.wire}`}</text>
              </g>
            )}
            {p >= 1 && f.lost && (
              <g>
                <line x1={hx - 7} y1={hy - 7} x2={hx + 7} y2={hy + 7} stroke={C.red} strokeWidth="3" strokeLinecap="round" />
                <line x1={hx + 7} y1={hy - 7} x2={hx - 7} y2={hy + 7} stroke={C.red} strokeWidth="3" strokeLinecap="round" />
                <text x={hx + 12} y={hy + 4} className="sd-tag" fill={C.red}>LOST</text>
              </g>
            )}
            {p >= 1 && !f.lost && !isAck && f.outcome && (
              <text x={R_X + 8} y={yEnd + 4} className="sd-tag" fill={frameTagColor(f.outcome)}>{frameTag(f.outcome)}</text>
            )}
            {p >= 1 && !f.lost && isAck && f.outcome && (
              <text x={S_X - 12} y={yEnd + 4} textAnchor="end" className="sd-tag" fill={f.outcome === 'dup' ? '#64748b' : C.green}>
                {f.outcome === 'dup' ? 'duplicate ACK' : 'window slides'}
              </text>
            )}
          </g>
        );
      })}

      {/* timeouts */}
      {log.filter((e) => e.type === 'TIMEOUT' && visible(e.time)).map((e) => {
        const y = yOf(e.time);
        if (y < LANE_TOP - 4 || y > BOTTOM) return null;
        return (
          <g key={'to' + e.id}>
            <rect x={S_X - 148} y={y - 9} width="136" height="17" rx="3" fill={C.orange} />
            <text x={S_X - 80} y={y + 3.5} textAnchor="middle" className="sd-banner">TIMEOUT – Packet {e.wire}</text>
          </g>
        );
      })}
    </svg>
  );
}

function frameTag(outcome) {
  switch (outcome) {
    case 'received': return '✓ accepted';
    case 'discarded': return '✗ out of order';
    case 'duplicate': return '✗ duplicate';
    case 'wrong': return '⚠ accepted as NEW';
    default: return '';
  }
}
function frameTagColor(outcome) {
  return outcome === 'received' ? C.green : C.red;
}

// ---------------------------------------------------------------------------
// Sliding-window simulation: numbered boxes, a sliding frame, packets going out and in
// ---------------------------------------------------------------------------
const STRIDE = 38;   // px from one box to the next
const CELL = 34;     // px box width
const VISIBLE = 7;   // boxes visible before the row starts to scroll

const SENDER_EVENTS = new Set(['SEND', 'RETRANSMIT', 'ACK_RECV', 'DUP_ACK', 'TIMEOUT', 'LOSS', 'ACK_LOST', 'DONE']);

function windowCaption(e, M) {
  if (!e) return 'Press START or NEXT STEP to watch the windows move.';
  const w = (n) => n % M;
  switch (e.type) {
    case 'SEND': return `Packet ${e.wire} goes OUT of the sender window → it is now "sent, waiting for ACK".`;
    case 'RETRANSMIT': return `Packet ${e.wire} goes OUT again (retransmission after timeout).`;
    case 'LOSS': return `Packet ${e.wire} was lost on the way – the receiver will not get it.`;
    case 'RECEIVE': return `Packet ${e.wire} comes IN to the receiver window: accepted and delivered, R_n moves right.`;
    case 'DISCARD': return `Packet ${e.wire} does not match R_n – it bounces off the receiver window (discarded).`;
    case 'WRONG_ACCEPT': return `Packet ${e.wire} is an old copy, but its number matches R_n – it is wrongly taken IN as new data.`;
    case 'ACK': return `Receiver sends ACK ${e.ack} OUT: "I expect packet ${e.ack} next".`;
    case 'ACK_LOST': return `ACK ${e.ack} was lost – the sender window cannot move.`;
    case 'ACK_RECV': return `ACK ${e.ack} comes IN: acknowledged packets leave the window on the left, new numbers enter on the right.`;
    case 'DUP_ACK': return `Duplicate ACK ${e.ack} comes IN – nothing new is acknowledged, the window stays.`;
    case 'TIMEOUT': return `TIMEOUT: every packet still inside the window will be sent again (go back to ${w(e.seq)}).`;
    case 'DONE': return 'All packets acknowledged – the window has slid past the last packet.';
    default: return e.desc;
  }
}

function WindowRow({ label, slots, cells, frameLeft, frameWidth, frameLabel, frameClass, pointers, fly, focus }) {
  const shift = slots > VISIBLE ? Math.max(0, Math.min(focus - 2, slots - VISIBLE)) * STRIDE : 0;
  return (
    <div className="ws-block">
      <div className="ws-label">{label}</div>
      <div className="ws-viewport">
        <div className="ws-row" style={{ width: slots * STRIDE, transform: `translateX(${-shift}px)` }}>
          {cells}
          <div className={`ws-frame ${frameClass || ''}`} style={{ left: frameLeft - 6, width: frameWidth + 12 }}>
            <span className="ws-frame-label">{frameLabel}</span>
          </div>
          {pointers.map((p) => (
            <div key={p.name} className={`ws-ptr ws-ptr-${p.row}`} style={{ left: p.at * STRIDE + CELL / 2 }}>
              ▲ {p.name}
            </div>
          ))}
          {fly}
        </div>
      </div>
    </div>
  );
}

function SlidingWindowSim({ sim, preview }) {
  const M = sim ? sim.M : preview.M;
  const N = sim ? sim.N : preview.N;
  const total = sim ? sim.total : preview.total;
  const base = sim ? sim.base : 0;
  const nextSeq = sim ? sim.nextSeq : 0;
  const expected = sim ? sim.expected : 0;
  const cur = sim && sim.log.length ? sim.log[sim.log.length - 1] : null;

  // ---- sender row: every packet, plus two empty slots to show numbers keep wrapping
  const sSlots = total + 2;
  const sCells = [];
  for (let s = 0; s < sSlots; s++) {
    const st = sim && s < total ? sim.tx[s] : { txCount: 0 };
    let cls;
    if (s >= total) cls = 'none';
    else if (s < base) cls = 'acked';
    else if (s >= base + N) cls = 'blocked';
    else if (st.txCount === 0) cls = 'ready';
    else if (st.txCount > 1) cls = 'retx';
    else cls = 'sent';
    sCells.push(
      <div key={s} className={`ws-cell ws-${cls}`} style={{ left: s * STRIDE }}>
        <span className="ws-num">{s % M}</span>
        <span className="ws-abs">{s < total ? `pkt ${s}` : '—'}</span>
      </div>
    );
  }
  let sFly = null;
  if (cur && SENDER_EVENTS.has(cur.type) && cur.type !== 'DONE') {
    const t = cur.type;
    const at = t === 'ACK_RECV' || t === 'DUP_ACK' || t === 'ACK_LOST' || t === 'TIMEOUT' ? base : cur.seq;
    const map = {
      SEND: ['ws-fly-out ws-c-blue', `P${cur.wire} ↗`],
      RETRANSMIT: ['ws-fly-out ws-c-orange', `P${cur.wire} ↗`],
      LOSS: ['ws-fly-out ws-c-red', `P${cur.wire} ✗`],
      ACK_RECV: ['ws-fly-in ws-c-green', `ACK ${cur.ack}`],
      DUP_ACK: ['ws-fly-in ws-c-grey', `ACK ${cur.ack}`],
      ACK_LOST: ['ws-fly-out ws-c-red', `ACK ${cur.ack} ✗`],
      TIMEOUT: ['ws-pop ws-c-orange', 'TIMEOUT'],
    };
    const [cls, text] = map[t];
    sFly = <div key={'sf' + cur.id} className={`ws-chip ${cls}`} style={{ left: at * STRIDE }}>{text}</div>;
  }

  // ---- receiver row: delivery positions; window of size 1 at R_n
  const rSlots = Math.max(total, expected + 1) + 2;
  const rCells = [];
  for (let p = 0; p < rSlots; p++) {
    let cls;
    if (p < expected) cls = sim && sim.deliveredFrom[p] !== p ? 'wrong' : 'delivered';
    else if (p === expected) cls = 'expect';
    else cls = 'future';
    rCells.push(
      <div key={p} className={`ws-cell ws-r-${cls}`} style={{ left: p * STRIDE }}>
        <span className="ws-num">{p % M}</span>
        <span className="ws-abs">{cls === 'wrong' ? 'old copy!' : cls === 'delivered' ? 'delivered' : p === expected ? 'expected' : ''}</span>
      </div>
    );
  }
  let rFly = null;
  if (cur && !SENDER_EVENTS.has(cur.type)) {
    const map = {
      RECEIVE: ['ws-fly-in ws-c-green', `P${cur.wire} ✓`, expected - 1],
      WRONG_ACCEPT: ['ws-fly-in ws-c-red', `P${cur.wire} ⚠`, expected - 1],
      DISCARD: ['ws-bounce ws-c-red', `P${cur.wire} ✗`, expected],
      ACK: ['ws-fly-out ws-c-green', `ACK ${cur.ack} ↖`, expected],
    };
    const m = map[cur.type];
    if (m) rFly = <div key={'rf' + cur.id} className={`ws-chip ${m[0]}`} style={{ left: Math.max(0, m[2]) * STRIDE }}>{m[1]}</div>;
  }

  const sWin = Math.max(1, Math.min(N, Math.max(1, total - base)));
  return (
    <div className="ws-panel">
      <div className="ws-stats">
        <span className="ws-stat">Total packets <b>{total}</b></span>
        <span className="ws-stat">Window size N <b>{N}</b></span>
        <span className="ws-stat ws-stat-hl">In window now <b>{Math.max(0, nextSeq - base)} / {N}</b></span>
        <span className="ws-stat">Acknowledged <b>{Math.min(base, total)} / {total}</b></span>
        <span className="ws-stat">Not sent <b>{Math.max(0, total - nextSeq)}</b></span>
      </div>
      <div className="ws-rows">
      <WindowRow
        label={`Sender window (N = ${N})`}
        slots={sSlots}
        cells={sCells}
        frameLeft={Math.min(base, sSlots - 1) * STRIDE}
        frameWidth={(base >= total ? 1 : sWin) * STRIDE - (STRIDE - CELL)}
        frameLabel={`window: ${base % M} … ${(base + N - 1) % M}`}
        frameClass={cur && cur.type === 'TIMEOUT' ? 'ws-frame-timeout' : ''}
        pointers={[{ name: `S_f = ${base % M}`, at: Math.min(base, sSlots - 1), row: 1 }, { name: `S_n = ${nextSeq % M}`, at: Math.min(nextSeq, sSlots - 1), row: 2 }]}
        fly={sFly}
        focus={base}
      />
      <WindowRow
        label="Receiver window (size 1)"
        slots={rSlots}
        cells={rCells}
        frameLeft={expected * STRIDE}
        frameWidth={CELL}
        frameLabel={`R_n = ${expected % M}`}
        pointers={[{ name: `R_n = ${expected % M}`, at: expected, row: 1 }]}
        fly={rFly}
        focus={expected}
      />
      </div>
      <div className="ws-caption">{windowCaption(cur, M)}</div>
    </div>
  );
}


// Each case has its own clock: it runs with its simulation and stops when that case finishes.
function CaseTimer({ sim, status }) {
  const t = sim ? sim.clock : START_TIME;
  let state;
  if (!sim) state = "not started";
  else if (sim.finished) state = "finished";
  else if (status === "running") state = "running";
  else state = "paused";
  return (
    <div className={`case-timer case-timer-${state.replace(" ", "-")}`}>
      <span className="case-timer-icon">⏱</span>
      <span className="case-timer-value">{fmtTime(t)}</span>
      <span className="case-timer-state">{state}</span>
    </div>
  );
}

function CaseCard({ which, sim, snap, total, now, status }) {
  const info = CASES[which];
  const M = 1 << DEFAULT_SETTINGS.m;
  const N = which === 'A' ? DEFAULT_SETTINGS.nA : DEFAULT_SETTINGS.nB;
  const wrong = snap ? snap.stats.wrongAccepts : 0;

  return (
    <div className="case-card">
      <div className="case-top">
        <div className="case-title">{info.title}</div>
        <CaseTimer sim={sim} status={status} />
      </div>
      <div className="case-heading">{info.heading} &nbsp;·&nbsp; m = 2, sequence numbers 0 … 3, window size N = {N}, total packets = {total}</div>
      <div className="seq-box">
        <SeqDiagram sim={sim} preview={{ M, N, total }} now={now} manualMs={STEP_MS} />
      </div>
      <div className="legend">
        <span><i className="sw sw-ready" />ready</span>
        <span><i className="sw sw-waiting" />sent, waiting</span>
        <span><i className="sw sw-acked" />acknowledged</span>
        <span><i className="sw sw-retx" />retransmitted</span>
        <span><i className="ln ln-b" />packet</span>
        <span><i className="ln ln-g" />ACK</span>
        <span><i className="ln ln-o" />timer / resend</span>
        <span><i className="ln ln-r" />loss / error</span>
      </div>
      <div className={`info ${which === 'A' ? 'info-blue' : 'info-red'} ${which === 'B' && wrong > 0 ? 'info-hit' : ''}`}>
        {info.info}
      </div>
      <SlidingWindowSim sim={sim} preview={{ M, N, total }} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------
export default function App() {
  const [file, setFile] = useState(() => demoFileObject());
  const [status, setStatus] = useState('idle');      // idle | running | paused | done
  const [snaps, setSnaps] = useState({ A: null, B: null });
  const [recon, setRecon] = useState({ A: null, B: null });
  const [, force] = useReducer((x) => x + 1, 0);

  const simsRef = useRef({ A: null, B: null });
  const viewRef = useRef(START_TIME);
  const statusRef = useRef('idle');
  const stampedRef = useRef({ A: 0, B: 0 });
  const animRef = useRef({ raf: 0, last: null, lastPub: 0, manualEnd: 0 });

  const total = packetize(file.size, PACKET_SIZE).length;
  const setStatusBoth = (s) => { statusRef.current = s; setStatus(s); };
  const sims = () => caseKeys.map((k) => simsRef.current[k]).filter(Boolean);
  const allDone = () => sims().length > 0 && sims().every((s) => s.finished);
  const publish = () => {
    const s = simsRef.current;
    setSnaps({ A: s.A ? s.A.snapshot() : null, B: s.B ? s.B.snapshot() : null });
  };

  function frame(ts) {
    const a = animRef.current;
    const dt = a.last == null ? 0 : Math.min(100, ts - a.last);
    a.last = ts;
    if (statusRef.current === 'running') {
      viewRef.current += dt * SIM_PER_MS;
      for (const sim of sims()) sim.runUntil(viewRef.current);
      if (allDone()) { setStatusBoth('done'); publish(); }
      else if (ts - a.lastPub > 250) { a.lastPub = ts; publish(); }
    }
    force();
    if (sims().length && (statusRef.current === 'running' || ts < a.manualEnd)) {
      a.raf = requestAnimationFrame(frame);
    } else {
      a.raf = 0;
      publish();
    }
  }

  function startLoop() {
    const a = animRef.current;
    a.last = null;
    if (!a.raf) a.raf = requestAnimationFrame(frame);
  }

  function createSims() {
    simsRef.current = {
      A: new GBNSimulation(file.bytes, caseConfig('A', DEFAULT_SETTINGS)),
      B: new GBNSimulation(file.bytes, caseConfig('B', DEFAULT_SETTINGS)),
    };
    viewRef.current = START_TIME;
    stampedRef.current = { A: 0, B: 0 };
    animRef.current.manualEnd = 0;
    setRecon({ A: null, B: null });
  }

  function onStart() {
    createSims();
    publish();
    setStatusBoth('running');
    startLoop();
  }

  function onPauseResume() {
    if (statusRef.current === 'running') { setStatusBoth('paused'); return; }
    if (statusRef.current === 'paused' && sims().length) {
      viewRef.current = Math.max(...sims().map((s) => s.clock));
      setStatusBoth('running');
      startLoop();
    }
  }

  function onNextStep() {
    if (statusRef.current === 'done') return;
    if (!sims().length) createSims();
    const now = performance.now();
    for (const k of caseKeys) {
      const sim = simsRef.current[k];
      if (!sim || sim.finished) continue;
      sim.stepOne();                                  // exactly one protocol event per diagram
      for (let i = stampedRef.current[k]; i < sim.flights.length; i++) sim.flights[i].stamp = now;
      stampedRef.current[k] = sim.flights.length;
    }
    animRef.current.manualEnd = now + STEP_MS + 150;
    setStatusBoth(allDone() ? 'done' : 'paused');
    publish();
    force();
    startLoop();
  }

  function onReset() {
    const a = animRef.current;
    if (a.raf) cancelAnimationFrame(a.raf);
    a.raf = 0;
    a.manualEnd = 0;
    simsRef.current = { A: null, B: null };
    viewRef.current = START_TIME;
    setSnaps({ A: null, B: null });
    setRecon({ A: null, B: null });
    setStatusBoth('idle');
  }

  async function onUpload(e) {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const bytes = new Uint8Array(await f.arrayBuffer());   // binary-safe
    setFile({ name: f.name, size: bytes.length, mime: detectFileType(f.name, f.type).mime, bytes });
    onReset();
  }

  // Rebuild each received file and compare SHA-256 once its transfer completes.
  const finA = !!(snaps.A && snaps.A.finished);
  const finB = !!(snaps.B && snaps.B.finished);
  useEffect(() => {
    const urls = [];
    let cancelled = false;
    (async () => {
      const next = {};
      for (const k of caseKeys) {
        const sim = simsRef.current[k];
        if (!sim || !sim.finished) continue;
        const { bytes } = reassembleInfo(sim);
        const [h1, h2] = await Promise.all([sha256Hex(sim.bytes), sha256Hex(bytes)]);
        const url = URL.createObjectURL(new Blob([bytes], { type: file.mime }));
        urls.push(url);
        next[k] = { match: h1 === h2, url, name: `received_case${k}_${file.name}` };
      }
      if (!cancelled) setRecon((r) => ({ ...r, ...next }));
    })();
    return () => { cancelled = true; urls.forEach((u) => URL.revokeObjectURL(u)); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finA, finB]);

  useEffect(() => () => { const a = animRef.current; if (a.raf) cancelAnimationFrame(a.raf); }, []);

  const now = performance.now();

  return (
    <div className="page">
      <header className="bar">
        <div className="bar-title">
          <h1>Go-Back-N ARQ</h1>
          <div className="file-line">
            File: <b>{file.name}</b> ({formatBytes(file.size)}) → <b>{total}</b> packet{total === 1 ? '' : 's'} of 300 KB
            <label className="link-btn">
              choose another file
              <input type="file" onChange={onUpload} />
            </label>
          </div>
        </div>
        <div className="bar-controls">
          <button className="btn primary" onClick={onStart} disabled={status === 'running'}>START</button>
          <button className="btn" onClick={onPauseResume} disabled={!(status === 'running' || status === 'paused')}>
            {status === 'running' ? 'PAUSE' : 'RESUME'}
          </button>
          <button className="btn accent" onClick={onNextStep} disabled={status === 'done'}>NEXT STEP</button>
          <button className="btn danger" onClick={onReset}>RESET</button>
        </div>
      </header>
      {total < 5 && (
        <p className="warn">This file makes only {total} packet{total === 1 ? '' : 's'} of 300 KB, so the diagrams will be short. The diagrams are designed for the 1.5 MB demo file (5 packets).</p>
      )}

      <div className="cases-grid">
        {caseKeys.map((k) => (
          <CaseCard key={k} which={k} sim={simsRef.current[k]} snap={snaps[k]} total={total} now={now} status={status} />
        ))}
      </div>
    </div>
  );
}
