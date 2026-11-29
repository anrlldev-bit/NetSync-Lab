# NetSync Lab

LAN collaborative workspace and network lab for the Computer Networks final project.

## How it fits together

    browser  <-- 127.0.0.1 only -->  netsync.py  <== TCP 5000 / UDP 5001 ==>  netsync.py  <-- 127.0.0.1 -->  browser
              (local IPC: HTTP + SSE)   (host)          (over the switch)       (client)

Every laptop runs its own node. Traffic between laptops uses native sockets only. The HTTP
bridge is bound to loopback so a browser can talk to the node on the same machine; it never
crosses the LAN.

| Traffic | Protocol | Format |
|---|---|---|
| Join, board changes, member list, TCP Lab | TCP | 4-byte big-endian length + JSON |
| File transfer | TCP, one extra connection per file on port 5000 | JSON header, then the raw bytes; SHA-256 checked |
| Heartbeat, cursors, UDP Lab | UDP | one JSON object per datagram |

The host orders all board changes, so every laptop converges (last write wins per item).
The host saves the board to `backend/board.json`.

Files go through the host: the sender uploads, the host verifies and lists the file, others
download it. Copies are kept in `backend/shared_files/` (1 GB per file, any type). The list is cleared
when the host stops.

## Run

Needs Python 3.10+ (no packages) and Node.js to build the UI once.

```powershell
cd frontend
```
```powershell
npm install
```
```powershell
npm run build
```
```powershell
python ../backend/netsync.py
```

Open http://127.0.0.1:8765 on each laptop. One chooses **Start hosting**; the others enter the
host's IP and room code. The host's firewall must allow inbound TCP 5000 and UDP 5001.

Two nodes on one machine: run a second one with `--ui-port 8766` and join `127.0.0.1`.

UI development: keep `netsync.py` running, then `npm run dev` in `frontend`.

## Test

```powershell
python backend/test_netsync.py
```

## Limits

- The room code and all messages are sent unencrypted. Use it on a trusted lab LAN only.
- Packet Inspector lists application messages and their payload sizes, not TCP segments,
  handshakes or headers. Capture those with Wireshark: `tcp.port == 5000 || udp.port == 5001`.
