#!/usr/bin/env python3
"""NetSync Lab node: native TCP + UDP between laptops, loopback-only bridge to the browser UI.

Laptop to laptop traffic is raw sockets only:
  TCP: 4-byte big-endian length + UTF-8 JSON (join, board operations, TCP Lab)
  UDP: one JSON object per datagram (heartbeat, cursors, UDP Lab)
The HTTP server binds 127.0.0.1 and is local IPC between this process and its own browser.
"""
import argparse
import hashlib
import json
import mimetypes
import os
import queue
import re
import secrets
import socket
import struct
import tempfile
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

ROOT = Path(__file__).resolve().parent
DIST = ROOT.parent / "frontend" / "dist"
KINDS = ("note", "link")
MAX_FRAME = 4 * 1024 * 1024
MAX_ITEMS = 2000
MAX_VALUE = 4000
BEAT_SECONDS = 2
BACKGROUND = {"beat", "beat_ack", "peers"}  # periodic traffic, kept in its own short log
PEER_TIMEOUT = 30  # a big transfer can crowd out heartbeats for a while
MAX_FILE = 1024 * 1024 * 1024
FILE_TIMEOUT = 120  # seconds of silence before a transfer is given up
MAX_FILES = 100
CHUNK = 256 * 1024


def encode(msg):
    return json.dumps(msg, separators=(",", ":")).encode()


def recv_exact(sock, size):
    data = b""
    while len(data) < size:
        chunk = sock.recv(size - len(data))
        if not chunk:
            raise ConnectionError("connection closed")
        data += chunk
    return data


def recv_frame(sock):
    size = struct.unpack(">I", recv_exact(sock, 4))[0]
    if size > MAX_FRAME:
        raise ConnectionError(f"frame too large: {size}")
    msg = json.loads(recv_exact(sock, size))
    if not isinstance(msg, dict):
        raise ConnectionError("frame is not an object")
    return msg, size + 4


def local_ip(toward):
    """The address of the interface used to reach `toward`."""
    # connect() on UDP sends nothing; it only asks the routing table.
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect((toward, 9))
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def lan_ips():
    """Every IPv4 address of this machine. A cable-only LAN has no default route, so ask for all."""
    try:
        found = {a[4][0] for a in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)}
    except OSError:
        found = set()
    route = local_ip("10.255.255.255")
    found.add(route)
    # Best guess first: not VirtualBox, the routed adapter, not a ".1" virtual switch, then bare-cable.
    usable = sorted(
        (ip for ip in found if not ip.startswith("127.")),
        key=lambda ip: (ip.startswith("192.168.56."), ip != route, ip.endswith(".1"), ip.startswith("169.254."), ip),
    )
    return usable or ["127.0.0.1"]


def safe_name(name):
    """A file name from another laptop must never choose where it is written."""
    name = re.sub(r'[\x00-\x1f<>:"/\\|?*]', "_", str(name).replace("\\", "/").rsplit("/", 1)[-1]).strip(" .")
    return name[-120:] or "file"


def receive_to(path, read, size, progress=lambda done: None):
    """Stream `size` bytes from read(n) into path. Returns their SHA-256; removes partial files."""
    digest = hashlib.sha256()
    try:
        with open(path, "wb") as out:
            left = size
            while left:
                chunk = read(min(CHUNK, left))
                if not chunk:
                    raise ConnectionError("transfer cut off")
                out.write(chunk)
                digest.update(chunk)
                left -= len(chunk)
                progress(size - left)
    except BaseException:
        Path(path).unlink(missing_ok=True)
        raise
    return digest.hexdigest()


def send_file(sock, path, progress=lambda done: None):
    done = 0
    with open(path, "rb") as source:
        while chunk := source.read(CHUNK):
            sock.sendall(chunk)
            done += len(chunk)
            progress(done)


def transfer_stats(name, size, digest, started):
    seconds = max(time.perf_counter() - started, 1e-6)
    return {"name": name, "size": size, "sha256": digest, "verified": True,
            "seconds": round(seconds, 3), "mbps": round(size * 8 / seconds / 1e6, 2)}


def roomy(sock):
    """Bigger buffers, so a burst of probes is not dropped by this machine itself."""
    for option in (socket.SO_RCVBUF, socket.SO_SNDBUF):
        sock.setsockopt(socket.SOL_SOCKET, option, 4 * 1024 * 1024)
    return sock


class Link:
    """A framed TCP connection with a send lock."""

    def __init__(self, sock):
        self.sock = sock
        self.lock = threading.Lock()
        self.addr = "%s:%s" % sock.getpeername()
        self.local = "%s:%s" % sock.getsockname()

    def send(self, msg):
        body = encode(msg)
        with self.lock:
            self.sock.sendall(struct.pack(">I", len(body)) + body)
        return len(body) + 4

    def close(self):
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.sock.close()


class Node:
    def __init__(self, data_file=None):
        self.data_file = Path(data_file) if data_file else None
        self.files_dir = (self.data_file.parent / "shared_files") if self.data_file \
            else Path(tempfile.mkdtemp(prefix="netsync-"))
        self.lock = threading.RLock()
        self.listeners = []
        self.packets = deque(maxlen=300)
        self.beats = deque(maxlen=60)
        self.series = deque(maxlen=60)
        self.totals = {"TCP": {"count": 0, "bytes": 0}, "UDP": {"count": 0, "bytes": 0}}
        self.window = {"TCP": 0, "UDP": 0}
        self.packet_id = 0
        self._reset()
        threading.Thread(target=self._sample, daemon=True).start()

    def _reset(self):
        self.mode = "idle"
        self.name = ""
        self.my_id = ""
        self.room = ""
        self.host_addr = ""
        self.tcp_port = 5000
        self.udp_port = 5001
        self.doc = {k: {} for k in KINDS}
        self.peers = {}      # host: id -> peer record
        self.roster = []     # what the UI shows
        self.rtt = None
        self.error = ""
        self.stop = threading.Event()
        self.server = None
        self.udp = None
        self.link = None
        self.token = ""
        self.pending = {}    # lab tests awaiting replies
        self.files = {}      # id -> shared file record (host is authoritative)
        self.paths = {}      # id -> copy on this laptop
        self.dirty = False

    # ---------- events to the UI ----------

    def emit(self, kind, data):
        for q in list(self.listeners):
            try:
                q.put_nowait((kind, data))
            except queue.Full:
                pass

    def status(self):
        link = self.link
        # A client knows exactly which address it uses; a host may be reachable on several.
        ip = link.local.rsplit(":", 1)[0] if link else " or ".join(lan_ips())
        return {"mode": self.mode, "name": self.name, "id": self.my_id, "room": self.room,
                "ip": ip, "hostAddr": self.host_addr, "tcpPort": self.tcp_port,
                "udpPort": self.udp_port, "rtt": self.rtt, "error": self.error}

    def snapshot(self):
        with self.lock:
            return {"status": self.status(), "doc": self.doc, "peers": self.roster,
                    "files": list(self.files.values()), "packets": sorted([*self.packets, *self.beats], key=lambda p: p["n"]), "series": list(self.series), "totals": self.totals}

    def record(self, proto, src, dst, size, info, listed=True):
        with self.lock:
            self.totals[proto]["count"] += 1
            self.totals[proto]["bytes"] += size
            self.window[proto] += size
            if not listed:
                return
            self.packet_id += 1
            packet = {"n": self.packet_id, "time": time.time(), "proto": proto,
                      "src": src, "dst": dst, "size": size, "info": info}
            (self.beats if info in BACKGROUND else self.packets).append(packet)
        self.emit("packet", packet)

    def _sample(self):
        while True:
            time.sleep(1)
            with self.lock:
                point = {"time": time.time(), "TCP": self.window["TCP"], "UDP": self.window["UDP"]}
                self.window = {"TCP": 0, "UDP": 0}
                self.series.append(point)
                totals = json.loads(json.dumps(self.totals))
            self.emit("stats", {"point": point, "totals": totals})

    # ---------- shared socket helpers ----------

    def _tcp_send(self, link, msg):
        size = link.send(msg)
        self.record("TCP", link.local, link.addr, size, msg["t"])

    def _udp_send(self, sock, msg, addr):
        body = encode(msg)
        sock.sendto(body, addr)
        self.record("UDP", f"{local_ip(addr[0])}:{sock.getsockname()[1]}", "%s:%s" % addr, len(body),
                    msg["t"], listed=msg["t"] != "cursor")

    def _udp_loop(self, sock, stop, handler):
        while not stop.is_set():
            try:
                data, addr = sock.recvfrom(65535)
            except ConnectionResetError:
                continue  # Windows reports ICMP port-unreachable here
            except OSError:
                break
            try:
                msg = json.loads(data)
                kind = msg["t"]
                self.record("UDP", "%s:%s" % addr, f"local:{sock.getsockname()[1]}", len(data),
                            str(kind), listed=kind != "cursor")
                handler(msg, addr)
            except (ValueError, KeyError, TypeError, OSError):
                continue

    # ---------- board ----------

    def apply(self, op):
        """Apply one operation. Returns False if the operation is invalid."""
        if not isinstance(op, dict):
            return False
        kind, item, action = op.get("kind"), op.get("id"), op.get("action")
        if kind not in KINDS or not isinstance(item, str) or not 0 < len(item) <= 64:
            return False
        with self.lock:
            items = self.doc[kind]
            if action == "del":
                items.pop(item, None)
            elif action == "put":
                value = op.get("value")
                if not isinstance(value, dict) or len(encode(value)) > MAX_VALUE:
                    return False
                if item not in items and sum(map(len, self.doc.values())) >= MAX_ITEMS:
                    return False
                items[item] = value
            else:
                return False
            self.dirty = True
        return True

    def commit(self, op):
        """Local edit. The host orders operations; clients apply optimistically."""
        if self.mode == "client":
            if self.apply(op):
                self.emit("op", op)
                self._tcp_send(self.link, {"t": "op", "op": op})
        else:
            self._host_apply(op)

    def _host_apply(self, op):
        # Held while broadcasting so every peer sees operations in the same order.
        with self.lock:
            if not self.apply(op):
                return
            self.emit("op", op)
            self._broadcast({"t": "op", "op": op})

    def _load(self):
        if self.data_file and self.data_file.exists():
            try:
                saved = json.loads(self.data_file.read_text("utf-8"))
                self.doc = {k: dict(saved.get(k, {})) for k in KINDS}
            except (ValueError, AttributeError, TypeError) as exc:
                self.data_file.replace(self.data_file.with_suffix(".broken"))
                self.error = f"Saved board unreadable, kept as .broken: {exc}"

    def _save(self):
        with self.lock:
            if not (self.dirty and self.data_file and self.mode == "host"):
                return
            tmp = self.data_file.with_suffix(".tmp")
            tmp.write_bytes(encode(self.doc))
            tmp.replace(self.data_file)
            self.dirty = False

    # ---------- host ----------

    def host(self, name, tcp_port=5000, udp_port=5001, bind="0.0.0.0"):
        self.leave()
        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        udp = roomy(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
        try:
            if os.name != "nt":  # on Windows this flag would let a second host steal the port
                server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            server.bind((bind, tcp_port))
            server.listen(16)
            udp.bind((bind, udp_port))
        except OSError:
            server.close()
            udp.close()
            raise
        with self.lock:
            self.server, self.udp = server, udp
            self.mode, self.name, self.my_id = "host", name, "host"
            self.tcp_port, self.udp_port = server.getsockname()[1], udp.getsockname()[1]
            self.room = "".join(secrets.choice("ABCDEFGHJKMNPQRSTUVWXYZ23456789") for _ in range(6))
            self.host_addr = lan_ips()[0]
            self._load()
            stop = self.stop
        threading.Thread(target=self._accept_loop, args=(server, stop), daemon=True).start()
        threading.Thread(target=self._udp_loop, args=(udp, stop, self._host_udp), daemon=True).start()
        threading.Thread(target=self._host_tick, args=(stop,), daemon=True).start()
        self._publish_roster()
        self.emit("snapshot", self.snapshot())

    def _accept_loop(self, server, stop):
        while not stop.is_set():
            try:
                conn, _ = server.accept()
            except OSError:
                break
            threading.Thread(target=self._serve_peer, args=(conn, stop), daemon=True).start()

    def _serve_peer(self, conn, stop):
        pid = None
        link = None
        try:
            conn.settimeout(10)
            link = Link(conn)
            hello, size = recv_frame(conn)
            self.record("TCP", link.addr, link.local, size, str(hello.get("t")))
            kind = hello.get("t")
            if kind not in ("hello", "file_put", "file_get") or str(hello.get("room", "")).upper() != self.room:
                self._tcp_send(link, {"t": "reject", "reason": "Wrong room code"})
                return
            if kind != "hello":
                self._serve_file(link, hello, stop)
                return
            conn.settimeout(None)
            pid = secrets.token_hex(4)
            peer = {"link": link, "name": str(hello.get("name", "Peer"))[:32], "ip": link.addr.rsplit(":", 1)[0],
                    "token": secrets.token_hex(8), "udp": None, "rtt": None, "seen": time.time()}
            with self.lock:
                if stop.is_set():
                    return
                self._tcp_send(link, {"t": "welcome", "id": pid, "token": peer["token"],
                                      "udpPort": self.udp_port, "doc": self.doc,
                                      "files": list(self.files.values())})
                self.peers[pid] = peer
            self._publish_roster()
            while not stop.is_set():
                msg, size = recv_frame(conn)
                self.record("TCP", link.addr, link.local, size, str(msg.get("t")))
                if msg.get("t") == "op":
                    self._host_apply(msg.get("op"))
                elif msg.get("t") == "echo":
                    self._tcp_send(link, {"t": "echo_reply", "seq": msg.get("seq"), "text": msg.get("text")})
        except (OSError, ValueError):
            pass
        finally:
            if link:
                link.close()
            else:
                conn.close()
            if pid and not stop.is_set():
                with self.lock:
                    self.peers.pop(pid, None)
                self._publish_roster()

    def _host_udp(self, msg, addr):
        with self.lock:
            found = next(((i, p) for i, p in self.peers.items() if p["token"] == msg.get("token")), None)
        if not found:
            return  # unknown sender
        pid, peer = found
        peer["udp"], peer["seen"] = addr, time.time()
        if msg["t"] == "beat":
            peer["rtt"] = msg.get("rtt")
            self._udp_send(self.udp, {"t": "beat_ack", "ts": msg.get("ts")}, addr)
        elif msg["t"] == "probe":
            self._udp_send(self.udp, {"t": "probe_ack", "run": msg.get("run"), "seq": msg.get("seq"),
                                      "pad": msg.get("pad", "")}, addr)
        elif msg["t"] == "cursor":
            cursor = {"id": pid, "name": peer["name"], "board": msg.get("board"),
                      "x": msg.get("x"), "y": msg.get("y")}
            self.emit("cursor", cursor)
            self._relay_cursor(cursor, skip=pid)

    def _relay_cursor(self, cursor, skip=None):
        with self.lock:
            targets = [p["udp"] for i, p in self.peers.items() if i != skip and p["udp"]]
        for addr in targets:
            self._udp_send(self.udp, {"t": "cursor", **cursor}, addr)

    def _broadcast(self, msg):
        with self.lock:
            links = [p["link"] for p in self.peers.values()]
        for link in links:
            try:
                self._tcp_send(link, msg)
            except OSError:
                link.close()  # its reader thread removes the peer

    def _publish_roster(self):
        with self.lock:
            if self.mode != "host":
                return
            # Show the address a connected laptop actually reached us on.
            used = next((p["link"].local.rsplit(":", 1)[0] for p in self.peers.values()), self.host_addr)
            self.roster = [{"id": "host", "name": self.name, "ip": used, "role": "Host", "rtt": 0}]
            self.roster += [{"id": i, "name": p["name"], "ip": p["ip"], "role": "Client", "rtt": p["rtt"]}
                            for i, p in self.peers.items()]
            roster = self.roster
            self._broadcast({"t": "peers", "peers": roster})
        self.emit("peers", roster)

    def _host_tick(self, stop):
        while not stop.wait(BEAT_SECONDS):
            with self.lock:
                stale = [p["link"] for p in self.peers.values() if time.time() - p["seen"] > PEER_TIMEOUT]
            for link in stale:
                link.close()
            if self.peers:
                self._publish_roster()
            try:
                self._save()
            except OSError as exc:
                self.error = f"Could not save board: {exc}"
                self.emit("status", self.status())

    # ---------- client ----------

    def join(self, name, host, room, tcp_port=5000):
        self.leave()
        sock = socket.create_connection((host, tcp_port), timeout=5)
        udp = None
        try:
            link = Link(sock)
            self._tcp_send(link, {"t": "hello", "name": name, "room": room})
            welcome, size = recv_frame(sock)
            self.record("TCP", link.addr, link.local, size, str(welcome.get("t")))
            if welcome.get("t") != "welcome":
                raise ValueError(welcome.get("reason", "Host refused the connection"))
            sock.settimeout(None)
            udp = roomy(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
            udp.bind(("0.0.0.0", 0))
        except Exception:
            sock.close()
            if udp:
                udp.close()
            raise
        with self.lock:
            self.link, self.udp = link, udp
            self.mode, self.name, self.my_id, self.token = "client", name, welcome["id"], welcome["token"]
            self.room, self.host_addr = room.upper(), sock.getpeername()[0]
            self.tcp_port, self.udp_port = tcp_port, welcome["udpPort"]
            self.doc = {k: welcome["doc"].get(k, {}) for k in KINDS}
            self.files = {f["id"]: f for f in welcome.get("files", [])}
            stop = self.stop
        threading.Thread(target=self._client_tcp, args=(link, stop), daemon=True).start()
        threading.Thread(target=self._udp_loop, args=(udp, stop, self._client_udp), daemon=True).start()
        threading.Thread(target=self._client_tick, args=(stop,), daemon=True).start()
        self.emit("snapshot", self.snapshot())

    def _host_udp_addr(self):
        return (self.host_addr, self.udp_port)

    def _client_tcp(self, link, stop):
        try:
            while not stop.is_set():
                msg, size = recv_frame(link.sock)
                self.record("TCP", link.addr, link.local, size, str(msg.get("t")))
                if msg.get("t") == "op" and self.apply(msg.get("op")):
                    self.emit("op", msg["op"])
                elif msg.get("t") == "peers":
                    self.roster = msg["peers"]
                    self.emit("peers", self.roster)
                elif msg.get("t") == "files":
                    self.files = {f["id"]: f for f in msg["files"]}
                    self.emit("files", msg["files"])
                elif msg.get("t") == "echo_reply":
                    wait = self.pending.get(("tcp", msg.get("seq")))
                    if wait:
                        wait["reply"] = msg.get("text")
                        wait["done"].set()
        except (OSError, ValueError, KeyError):
            pass
        if not stop.is_set():
            self.leave("Lost connection to the host")

    def _client_udp(self, msg, addr):
        if addr[0] != self.host_addr:
            return
        if msg["t"] == "beat_ack":
            self.rtt = round((time.perf_counter() - msg["ts"]) * 1000, 2)
            self.emit("status", self.status())
        elif msg["t"] == "probe_ack":
            wait = self.pending.get(("udp", msg.get("run")))
            if wait and msg.get("seq") in wait["sent"]:
                wait["rtt"].setdefault(msg["seq"], (time.perf_counter() - wait["sent"][msg["seq"]]) * 1000)
                if len(wait["rtt"]) == wait["count"]:
                    wait["done"].set()
        elif msg["t"] == "cursor":
            self.emit("cursor", {k: msg.get(k) for k in ("id", "name", "board", "x", "y")})

    def _client_tick(self, stop):
        while not stop.is_set():
            try:
                self._udp_send(self.udp, {"t": "beat", "token": self.token, "rtt": self.rtt,
                                          "ts": time.perf_counter()}, self._host_udp_addr())
            except OSError:
                pass
            stop.wait(BEAT_SECONDS)

    # ---------- file transfer: one extra TCP connection per file, same port ----------

    def _local_path(self, file_id, name):
        self.files_dir.mkdir(parents=True, exist_ok=True)
        return self.files_dir / f"{file_id}_{name}"

    def _progress(self, name, phase, size):
        """Callback that reports a transfer to the UI at most four times a second."""
        last = 0

        def report(done):
            nonlocal last
            if done >= size or time.monotonic() - last >= 0.25:
                last = time.monotonic()
                self.emit("transfer", {"name": name, "phase": phase, "done": done, "size": size})

        return report

    def _publish_file(self, record, path):
        with self.lock:
            self.files[record["id"]] = record
            self.paths[record["id"]] = path
            files = list(self.files.values())
        self.emit("files", files)
        self._broadcast({"t": "files", "files": files})

    def _check_room_for_file(self, size):
        if not 0 <= size <= MAX_FILE:
            raise ValueError(f"File is larger than {MAX_FILE // 1073741824} GB")
        if len(self.files) >= MAX_FILES:
            raise ValueError("The room already holds the maximum number of files")

    def _serve_file(self, link, head, stop):
        link.sock.settimeout(FILE_TIMEOUT)
        if head["t"] == "file_put":
            try:
                size = int(head["size"])
                self._check_room_for_file(size)
            except (ValueError, KeyError, TypeError) as exc:
                self._tcp_send(link, {"t": "reject", "reason": str(exc)})
                return
            file_id, name = secrets.token_hex(6), safe_name(head.get("name"))
            path = self._local_path(file_id, name)
            started = time.perf_counter()
            self._tcp_send(link, {"t": "file_go"})
            got = 0

            def read(n):
                nonlocal got
                chunk = link.sock.recv(n)
                got += len(chunk)
                return chunk

            try:
                digest = receive_to(path, read, size, self._progress(name, "Receiving", size))
            except OSError as exc:
                # Say why (disk full, antivirus, timeout) instead of just hanging up on the sender.
                print(f"[file] could not receive {name}: {exc}", flush=True)
                while got < size and read(min(CHUNK, size - got)):
                    pass
                self._tcp_send(link, {"t": "reject", "reason": f"Host could not save the file: {exc}"})
                return
            self.record("TCP", link.addr, link.local, size, "file bytes")
            if digest != head.get("sha256") or stop.is_set():
                path.unlink(missing_ok=True)
                self._tcp_send(link, {"t": "reject", "reason": "Checksum mismatch"})
                return
            self._publish_file({"id": file_id, "name": name, "size": size, "sha256": digest,
                                "from": str(head.get("from", "Peer"))[:32],
                                "seconds": round(time.perf_counter() - started, 3)}, path)
            self._tcp_send(link, {"t": "file_ok", "id": file_id})
        else:
            record, path = self.files.get(head.get("id")), self.paths.get(head.get("id"))
            if not record or not path or not path.is_file():
                self._tcp_send(link, {"t": "reject", "reason": "That file is no longer available"})
                return
            self._tcp_send(link, {"t": "file_data", **record})
            send_file(link.sock, path)
            self.record("TCP", link.local, link.addr, record["size"], "file bytes")

    def _file_link(self, head):
        """Open a transfer connection to the host and return (link, first reply)."""
        sock = socket.create_connection((self.host_addr, self.tcp_port), timeout=FILE_TIMEOUT)
        try:
            link = Link(sock)
            self._tcp_send(link, {**head, "room": self.room})
            reply, size = recv_frame(sock)
            self.record("TCP", link.addr, link.local, size, str(reply.get("t")))
            if reply.get("t") == "reject":
                raise ValueError(reply.get("reason", "Host refused the file"))
            return link, reply
        except BaseException:
            sock.close()
            raise

    def add_file(self, name, read, size):
        """Share a file: `read(n)` yields its bytes (from the local browser)."""
        if self.mode == "idle":
            raise ValueError("Host or join a room first")
        self._check_room_for_file(size)
        name, local_id = safe_name(name), secrets.token_hex(6)
        path = self._local_path(local_id, name)
        digest = receive_to(path, read, size, self._progress(name, "Preparing", size))
        started = time.perf_counter()
        if self.mode == "host":
            self._publish_file({"id": local_id, "name": name, "size": size, "sha256": digest,
                                "from": self.name, "seconds": None}, path)
            return {"name": name, "size": size, "sha256": digest, "verified": True, "seconds": None, "mbps": None}
        link, _ = self._file_link({"t": "file_put", "name": name, "size": size, "sha256": digest, "from": self.name})
        try:
            try:
                send_file(link.sock, path, self._progress(name, "Sending", size))
                self.record("TCP", link.local, link.addr, size, "file bytes")
                reply, _ = recv_frame(link.sock)  # sent only after the host verified the checksum
            except OSError as exc:
                raise ValueError(f"The connection to the host broke while sending ({exc}). "
                                 "Check the cable, that the host is still running, and its terminal for a [file] line.")
            if reply.get("t") != "file_ok":
                raise ValueError(reply.get("reason", "Host did not accept the file"))
            self.paths[reply["id"]] = path
        finally:
            link.close()
        return transfer_stats(name, size, digest, started)

    def fetch_file(self, file_id):
        """Make sure this laptop has a verified copy of a shared file."""
        record = self.files.get(file_id)
        if not record:
            raise ValueError("Unknown file")
        have = self.paths.get(file_id)
        if have and have.is_file():
            return {"name": record["name"], "size": record["size"], "sha256": record["sha256"],
                    "verified": True, "seconds": None, "mbps": None}
        self._require_client()
        started = time.perf_counter()
        link, head = self._file_link({"t": "file_get", "id": file_id})
        try:
            size, name = int(head["size"]), safe_name(head["name"])
            if not 0 <= size <= MAX_FILE:
                raise ValueError("Host offered a file that is too large")
            path = self._local_path(safe_name(file_id), name)
            digest = receive_to(path, link.sock.recv, size, self._progress(name, "Receiving", size))
            self.record("TCP", link.addr, link.local, size, "file bytes")
            if digest != head["sha256"]:
                path.unlink(missing_ok=True)
                raise ValueError("Checksum mismatch: the file was damaged in transfer")
        finally:
            link.close()
        self.paths[file_id] = path
        return transfer_stats(name, size, digest, started)

    # ---------- commands from the UI ----------

    def cursor(self, board, x, y):
        if self.mode == "client":
            self._udp_send(self.udp, {"t": "cursor", "token": self.token, "board": board, "x": x, "y": y},
                           self._host_udp_addr())
        elif self.mode == "host":
            self._relay_cursor({"id": "host", "name": self.name, "board": board, "x": x, "y": y})

    def tcp_test(self, text):
        self._require_client()
        seq = secrets.token_hex(4)
        wait = self.pending[("tcp", seq)] = {"done": threading.Event(), "reply": None}
        try:
            start = time.perf_counter()
            msg = {"t": "echo", "seq": seq, "text": text[:60000]}
            self._tcp_send(self.link, msg)
            if not wait["done"].wait(5):
                raise ValueError("No reply from host within 5 s")
            return {"rtt": round((time.perf_counter() - start) * 1000, 2),
                    "bytes": len(encode(msg)) + 4, "reply": wait["reply"]}
        finally:
            self.pending.pop(("tcp", seq), None)

    def udp_test(self, count, size, gap=10):
        self._require_client()
        count = max(1, min(int(count), 500))
        size = max(0, min(int(size), 8000))
        gap = max(1, min(int(gap), 1000))
        run = secrets.token_hex(4)
        wait = self.pending[("udp", run)] = {"done": threading.Event(), "sent": {}, "rtt": {}, "count": count}
        try:
            for seq in range(count):
                wait["sent"][seq] = time.perf_counter()
                self._udp_send(self.udp, {"t": "probe", "token": self.token, "run": run, "seq": seq,
                                          "pad": "x" * size}, self._host_udp_addr())
                time.sleep(gap / 1000)
            wait["done"].wait(1.5)
            rtts = [wait["rtt"][s] for s in sorted(wait["rtt"])]
        finally:
            self.pending.pop(("udp", run), None)
        got = len(rtts)
        jitter = sum(abs(a - b) for a, b in zip(rtts, rtts[1:])) / (got - 1) if got > 1 else 0
        return {"sent": count, "received": got, "loss": round((count - got) * 100 / count, 1),
                "min": round(min(rtts), 2) if got else None,
                "avg": round(sum(rtts) / got, 2) if got else None,
                "max": round(max(rtts), 2) if got else None,
                "jitter": round(jitter, 2), "rtts": [round(r, 2) for r in rtts]}

    def _require_client(self):
        if self.mode != "client":
            raise ValueError("Lab tests run from a client laptop. Join a host first.")

    def leave(self, error=""):
        try:
            self._save()
        except OSError:
            pass
        with self.lock:
            self.stop.set()
            links = [p["link"] for p in self.peers.values()] + ([self.link] if self.link else [])
            sockets = [s for s in (self.server, self.udp) if s]
            self._reset()
            self.error = error
        for link in links:
            link.close()
        for sock in sockets:
            sock.close()
        self.emit("snapshot", self.snapshot())

    def command(self, body):
        cmd = body.get("cmd")
        name = str(body.get("name") or "").strip()[:32] or socket.gethostname()
        if cmd == "host":
            self.host(name)
        elif cmd == "join":
            self.join(name, str(body["host"]).strip(), str(body["room"]).strip())
        elif cmd == "leave":
            self.leave()
        elif cmd == "ops":
            if self.mode == "idle":
                raise ValueError("Host or join a room first")
            for op in body["ops"][:MAX_ITEMS]:
                self.commit(op)
        elif cmd == "cursor":
            self.cursor(body["board"], body["x"], body["y"])
        elif cmd == "fetch_file":
            return self.fetch_file(str(body["id"]))
        elif cmd == "tcp_test":
            return self.tcp_test(str(body.get("text", "")))
        elif cmd == "udp_test":
            return self.udp_test(body.get("count", 50), body.get("size", 64), body.get("gap", 10))
        else:
            raise ValueError(f"Unknown command: {cmd}")
        return {}


# ---------- local IPC for the browser ----------

LOCAL_NAMES = {"127.0.0.1", "localhost"}


def make_handler(node):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def is_local(self):
            # Blocks DNS rebinding (Host) and cross-site requests from other web pages (Origin).
            host = urlsplit("//" + self.headers.get("Host", "")).hostname
            origin = self.headers.get("Origin")
            return host in LOCAL_NAMES and (not origin or urlsplit(origin).hostname in LOCAL_NAMES)

        def reply(self, code, body, ctype="application/json"):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if not self.is_local():
                return self.reply(403, b"{}")
            path = urlsplit(self.path).path
            if path == "/events":
                return self.events()
            if path.startswith("/file/"):
                return self.send_shared(path[len("/file/"):])
            target = (DIST / path.lstrip("/")).resolve()
            if not target.is_relative_to(DIST) or not target.is_file():
                target = DIST / "index.html"
            if not target.is_file():
                return self.reply(404, b"UI not built. Run: npm run build (in frontend/)", "text/plain")
            ctype = {".js": "text/javascript", ".css": "text/css"}.get(target.suffix) \
                or mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            self.reply(200, target.read_bytes(), ctype)

        def send_shared(self, file_id):
            record, path = node.files.get(file_id), node.paths.get(file_id)
            if not record or not path or not path.is_file():
                return self.reply(404, b"Not downloaded yet", "text/plain")
            # Always a download, never rendered: a peer's HTML file must not run on this origin.
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{quote(record['name'])}")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(path.stat().st_size))
            self.end_headers()
            send_file(self.connection, path)

        def upload(self):
            left = int(self.headers.get("Content-Length", 0))

            def read(n):
                nonlocal left
                chunk = self.rfile.read(min(n, left))
                left -= len(chunk)
                return chunk

            try:
                name = parse_qs(urlsplit(self.path).query).get("name", ["file"])[0]
                self.reply(200, encode(node.add_file(name, read, left)))
            except (OSError, ValueError, KeyError) as exc:
                # Drain so the browser can read the error instead of seeing a reset.
                while 0 < left <= MAX_FILE and read(CHUNK):
                    pass
                self.close_connection = True
                self.reply(400, encode({"error": str(exc)}))

        def events(self):
            q = queue.Queue(maxsize=2000)
            node.listeners.append(q)
            try:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                self.send_event("snapshot", node.snapshot())
                while True:
                    try:
                        self.send_event(*q.get(timeout=10))
                    except queue.Empty:
                        self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
            except OSError:
                pass
            finally:
                node.listeners.remove(q)

        def send_event(self, kind, data):
            with node.lock:
                body = encode(data)
            self.wfile.write(b"event: " + kind.encode() + b"\ndata: " + body + b"\n\n")
            self.wfile.flush()

        def do_POST(self):
            # Neither content type can be sent cross-site without a preflight, which is never granted.
            ctype = self.headers.get_content_type()
            if self.is_local() and ctype == "application/octet-stream" and urlsplit(self.path).path == "/upload":
                return self.upload()
            if not self.is_local() or ctype != "application/json":
                return self.reply(403, b"{}")
            try:
                length = int(self.headers.get("Content-Length", 0))
                if length > MAX_FRAME:
                    raise ValueError("Request too large")
                result = node.command(json.loads(self.rfile.read(length)))
                self.reply(200, encode(result))
            except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
                text = f"Missing field: {exc}" if isinstance(exc, KeyError) else str(exc)
                self.reply(400, encode({"error": text}))

    return Handler


def main():
    parser = argparse.ArgumentParser(description="NetSync Lab node")
    parser.add_argument("--ui-port", type=int, default=8765, help="local browser UI port")
    parser.add_argument("--data", default=str(ROOT / "board.json"), help="where a host saves its board")
    args = parser.parse_args()
    node = Node(args.data)
    httpd = ThreadingHTTPServer(("127.0.0.1", args.ui_port), make_handler(node))
    httpd.daemon_threads = True
    print(f"NetSync Lab UI: http://127.0.0.1:{args.ui_port}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        node.leave()


if __name__ == "__main__":
    main()
