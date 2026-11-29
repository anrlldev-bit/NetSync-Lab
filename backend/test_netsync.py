"""Host and client over real loopback sockets. Run: python test_netsync.py"""
import json
import tempfile
import time
from pathlib import Path

from netsync import Node, lan_ips, local_ip, make_handler, safe_name, MAX_FILE
import io
import os
import threading
from http.server import ThreadingHTTPServer
from urllib.request import Request, urlopen


def until(check, seconds=5):
    end = time.time() + seconds
    while not check():
        assert time.time() < end, "timed out"
        time.sleep(0.02)


def put(item, text):
    return {"action": "put", "kind": "note", "id": item, "value": {"text": text}}


with tempfile.TemporaryDirectory() as tmp:
    data = Path(tmp) / "board.json"
    host, a, b = Node(data), Node(), Node()
    host.host("Host", 0, 0, bind="127.0.0.1")
    port, room = host.tcp_port, host.room

    try:
        a.join("Wrong", "127.0.0.1", "NOPE00", port)
        raise AssertionError("wrong room code was accepted")
    except ValueError as exc:
        assert "room" in str(exc).lower()

    host.commit(put("n1", "before join"))
    a.join("A", "127.0.0.1", room, port)
    b.join("B", "127.0.0.1", room.lower(), port)
    assert a.doc["note"]["n1"]["text"] == "before join"
    until(lambda: len(host.peers) == 2 and len(a.roster) == 3)

    a.commit(put("n2", "from A"))
    until(lambda: "n2" in host.doc["note"] and "n2" in b.doc["note"])
    b.commit({"action": "del", "kind": "note", "id": "n1"})
    until(lambda: "n1" not in a.doc["note"] and "n1" not in host.doc["note"])
    assert not host.apply({"action": "put", "kind": "nope", "id": "x", "value": {}})
    assert not host.apply({"action": "put", "kind": "note", "id": "x", "value": {"t": "y" * 5000}})

    # Reported addresses are those of the interface really used, not the default route.
    assert local_ip("127.0.0.1") == "127.0.0.1" and lan_ips()
    assert a.status()["ip"] == "127.0.0.1" and host.roster[0]["ip"] == "127.0.0.1"
    assert any(p["proto"] == "UDP" and p["src"].startswith("127.0.0.1:") and p["dst"].startswith("127.0.0.1:")
               for p in a.snapshot()["packets"] + host.snapshot()["packets"])

    echo = a.tcp_test("ping over tcp")
    assert echo["reply"] == "ping over tcp" and echo["rtt"] >= 0
    big = a.tcp_test("z" * 50000)  # larger than one recv()
    assert len(big["reply"]) == 50000

    probes = a.udp_test(20, 32)
    assert probes["sent"] == 20 and probes["received"] == 20, probes

    # Files: A uploads, host verifies, B downloads the identical bytes.
    blob = os.urandom(3 * 1024 * 1024 + 7)
    sent = a.add_file("..\\..\\evil/<report>.bin", io.BytesIO(blob).read, len(blob))
    assert sent["name"] == "_report_.bin" and sent["mbps"] > 0, sent
    until(lambda: len(host.files) == 1 and len(b.files) == 1)
    file_id = next(iter(b.files))
    got = b.fetch_file(file_id)
    assert got["sha256"] == sent["sha256"] and b.paths[file_id].read_bytes() == blob
    assert b.paths[file_id].parent == b.files_dir and host.paths[file_id].parent == host.files_dir
    host.add_file("empty.txt", io.BytesIO().read, 0)
    until(lambda: len(a.files) == 2)
    a.fetch_file(next(i for i, f in a.files.items() if f["name"] == "empty.txt"))
    for bad in (lambda: a.add_file("big", io.BytesIO().read, MAX_FILE + 1), lambda: a.fetch_file("nope")):
        try:
            bad()
            raise AssertionError("accepted")
        except ValueError:
            pass
    assert safe_name("..") == "file"

    # The local browser bridge: upload and download without ever rendering the file.
    web = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(b))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{web.server_address[1]}"
    page = b"<script>alert(1)</script>"
    urlopen(Request(f"{base}/upload?name=x.html", data=page, headers={"Content-Type": "application/octet-stream"}))
    until(lambda: len(b.files) == 3)
    page_id = next(i for i, f in b.files.items() if f["name"] == "x.html")
    reply = urlopen(f"{base}/file/{page_id}")
    assert reply.read() == page and reply.headers["Content-Disposition"].startswith("attachment")
    assert reply.headers["Content-Type"] == "application/octet-stream"
    web.shutdown()

    for _ in range(400):
        a.record("UDP", "x:1", "y:2", 10, "beat")
    kinds = [p["info"] for p in a.snapshot()["packets"]]
    assert "echo" in kinds and "probe" in kinds and kinds.count("beat") <= 60, "heartbeats pushed out the log"

    seen = []
    b.emit = lambda kind, value: seen.append(value) if kind == "cursor" else None
    until(lambda: a.rtt is not None and all(p["udp"] for p in host.peers.values()), 8)
    a.cursor("workspace", 1, 2)
    until(lambda: seen)
    assert seen[0]["name"] == "A" and seen[0]["x"] == 1

    a.leave()
    until(lambda: len(host.peers) == 1)
    host.leave()
    assert "n2" in json.loads(data.read_text())["note"]
    until(lambda: b.mode == "idle")

print("OK: files, room code, snapshot, sync, delete, validation, TCP echo, UDP probes, cursor, disconnect, save")
