# Go-Back-N ARQ Protocol Simulator

An interactive simulator that shows how the Go-Back-N ARQ protocol works, with two experiments side by side:

- **Case A** – window size `N = 3 < 2^m`: correct operation. Packet 1 is lost, the receiver discards packets 2 and 3, the timeout resends 1, 2, 3.
- **Case B** – window size `N = 4 = 2^m`: sequence-number ambiguity. All ACKs of the first window are lost and the resent old packets are wrongly accepted as new data.

Both use `m = 2` (sequence numbers 0..3) and a 1.5 MB demo file split into 5 packets of 300 KB.

## Requirements

- A web browser (Chrome, Edge or Firefox) – enough to just **use** the simulator
- [Node.js](https://nodejs.org/) 18 or newer – only to rebuild the app or run the tests
- Python 3.8 or newer – only for the Python versions of the protocol (no extra packages)

## How to use the simulator

1. Download or clone the repository:
   ```
   git clone https://github.com/gopalkdeshpande1998-hub/go-back-n-arq-simulator.git
   cd go-back-n-arq-simulator
   ```
2. Open `index.html` in the browser (double-click it). `app.js` is a ready-made bundle, so no server and no internet are needed.
3. Use the buttons at the top of the page:
   | Button | What it does |
   |---|---|
   | **START** | Starts both cases and runs them automatically |
   | **RESUME** | Continues after the simulation was paused |
   | **NEXT STEP** | Advances both cases by one protocol event (pauses automatic mode) |
   | **RESET** | Returns both cases to the initial state |
   | **choose another file** | Transfers a different file instead of the built-in demo file |
4. Read the display: the time-sequence diagram (blue = data packet, green = ACK, orange = timeout / resend, red = loss), the sender window (`S_f`, `S_n`, `N`) and the receiver window (`R_n`, size 1) below it.

## Rebuild the app (optional)

```
npm install
npm run build
```

This rebuilds `app.js` and the `dist/` folder from the sources in `src/`.

## Run the tests

```
npm test
```

The last line printed is `ALL ENGINE TESTS PASSED`.

## Python versions

```
python gbn_simple.py      # small function: the Go-Back-N idea in about 30 lines
python gbn_protocol.py    # full event-driven port of the simulator engine
```

## Project files

| File | Purpose |
|---|---|
| `src/gbnEngine.js`, `src/cases.js` | Protocol engine and the two experiments |
| `src/App.jsx`, `styles.css` | Web interface |
| `tests/engine.test.mjs` | Automated tests of the engine |
| `gbn_simple.py` | Small Go-Back-N function in Python |
| `gbn_protocol.py` | Full Go-Back-N protocol in Python |
