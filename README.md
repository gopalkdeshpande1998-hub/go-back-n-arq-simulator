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

## How to run in VS Code

1. Install [VS Code](https://code.visualstudio.com/), [Node.js](https://nodejs.org/) and [Python](https://www.python.org/downloads/) (tick *Add Python to PATH* during installation).
2. Open VS Code → **File → Open Folder…** and select the project folder (the one that contains `index.html`).
3. **Run the web simulator**
   - Install the **Live Server** extension (Extensions icon, search "Live Server", Install).
   - Right-click `index.html` in the Explorer → **Open with Live Server**. The simulator opens in the browser at `http://127.0.0.1:5500`.
   - Without the extension you can also right-click `index.html` → **Reveal in File Explorer** and double-click it.
4. **Run the tests and rebuild** – open the terminal with **Terminal → New Terminal** (`` Ctrl+` ``) and type:
   ```
   npm install
   npm test
   npm run build
   ```
5. **Run the Python versions**
   - Install the **Python** extension (Microsoft).
   - Open `gbn_simple.py` or `gbn_protocol.py` and press the **Run Python File** button (▷) at the top right, or type `python gbn_simple.py` in the terminal.
   - The output appears in the terminal panel at the bottom.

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
