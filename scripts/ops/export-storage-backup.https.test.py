#!/usr/bin/env python3
"""Real HTTPS transport against a disposable local Storage fixture only."""
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import importlib.util
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
PROJECT = "a"*20
HOST = PROJECT + ".supabase.co"
PAYLOAD = b"synthetic HTTPS storage fixture"
KEY = "sb_publishable_synthetic"
TOKEN = "synthetic." + base64.urlsafe_b64encode(
    b'{"role":"authenticated"}').decode().rstrip("=") + ".synthetic"
OBJECT_PATH = "/storage/v1/object/authenticated/synthetic/nested/clip%20%23.bin"


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def assert_isolated():
    # Fail closed before opening a socket or constructing a client.
    if (os.environ.get("CI") != "true"
            or os.environ.get("CI_ISOLATED_STORAGE_HTTPS") != "true"
            or not os.environ.get("HOST_NETNS")
            or os.readlink("/proc/self/ns/net") == os.environ["HOST_NETNS"]
            or {name for _, name in socket.if_nameindex()} != {"lo"}
            or os.geteuid() == 0):
        raise RuntimeError("Expected isolated loopback-only CI namespace and unprivileged user")


class FixtureHandler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        state = self.server.state
        state["requests"].append((self.command, self.path))
        authorized = (self.path == OBJECT_PATH and self.headers.get("Host") == HOST
                      and self.headers.get("apikey") == KEY
                      and self.headers.get("Authorization") == "Bearer " + TOKEN
                      and self.headers.get("Accept-Encoding") == "identity")
        if not authorized:
            state["bad_headers"] += 1
            self.send_error(403)
            return
        status = {"redirect": 302, "forbidden": 403, "partial": 206}.get(state["mode"], 200)
        self.send_response(status)
        if status == 302:
            self.send_header("Location", "https://unexpected.example.invalid/redirect")
        if status == 206:
            self.send_header("Content-Range", "bytes 0-1/2")
        body = PAYLOAD
        if state["mode"] == "corrupt":
            body = b"x" + PAYLOAD[1:]
        if state["mode"] == "short":
            body = PAYLOAD[:-1]
        if state["mode"] == "gzip":
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if status == 200 and state["mode"] not in ("gzip", "short"):
            self.wfile.write(body)


class HTTPSRehearsal(unittest.TestCase):
    def test_original_exporter_over_real_tls(self):
        self.exercise_https()

    def exercise_https(self, reviewed_export=None, reviewed_dest=None, handoff_dir=None):
        assert_isolated()
        if reviewed_export is not None:
            self.assertIsNotNone(reviewed_dest)
            self.assertIsNotNone(handoff_dir)
        old = os.umask(0o077)
        try:
            with tempfile.TemporaryDirectory(prefix="ird-https-") as tmp:
                root = Path(tmp).resolve()
                empty_cas = root / "empty-cas"
                empty_cas.mkdir(mode=0o700)
                exporter = load("exporter", "export-storage-backup.py")
                verifier = load("verifier", "verify-storage-backup.py")

                def openssl(*args):
                    subprocess.run(["/usr/bin/openssl", *args], cwd=root, check=True,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                   timeout=30)

                for ca in ("trusted", "wrong"):
                    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes",
                            "-sha256", "-days", "1", "-subj", "/CN=Synthetic " + ca,
                            "-addext", "basicConstraints=critical,CA:TRUE",
                            "-addext", "keyUsage=critical,keyCertSign,cRLSign",
                            "-keyout", ca+".key", "-out", ca+".pem")
                for name, hostname in (("server", HOST), ("wrong-host", "wrong.example.invalid")):
                    openssl("req", "-newkey", "rsa:2048", "-nodes", "-sha256",
                            "-subj", "/CN="+hostname, "-keyout", name+".key",
                            "-out", name+".csr")
                    ext = root / (name+".ext")
                    ext.write_text("basicConstraints=critical,CA:FALSE\n"
                                   "keyUsage=critical,digitalSignature,keyEncipherment\n"
                                   "extendedKeyUsage=serverAuth\nsubjectAltName=DNS:"+hostname+"\n")
                    openssl("x509", "-req", "-in", name+".csr", "-CA", "trusted.pem",
                            "-CAkey", "trusted.key", "-CAcreateserial", "-days", "1",
                            "-sha256", "-extfile", str(ext), "-out", name+".pem")

                def private(name, data):
                    path = root / name
                    path.write_bytes(data)
                    return path

                inventory = json.dumps({"project": PROJECT, "objects": [
                    {"bucket": "synthetic", "name": "nested/clip #.bin", "size": len(PAYLOAD),
                     "sha256": hashlib.sha256(PAYLOAD).hexdigest()}]}).encode()
                before, after = private("before.json", inventory), private("after.json", inventory)
                key, token = private("key", KEY.encode()), private("token", TOKEN.encode())
                original_resolve = socket.getaddrinfo

                def exercise(cert, ca, mode, expected, label):
                    if expected and reviewed_export is not None:
                        dest = Path(reviewed_dest)
                        self.assertTrue(dest.is_absolute() and dest.resolve(strict=True) == dest)
                        self.assertEqual(dest.stat().st_uid, os.geteuid())
                        self.assertEqual(dest.stat().st_mode & 0o777, 0o700)
                        self.assertFalse(os.path.lexists(dest/"storage.tar"))
                    else:
                        dest = root / label
                        dest.mkdir(mode=0o700)
                    state = {"mode": mode, "requests": [], "bad_headers": 0}
                    server = HTTPServer(("127.0.0.1", 0), FixtureHandler)
                    server.state = state
                    server.socket.settimeout(5)
                    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                    context.minimum_version = ssl.TLSVersion.TLSv1_2
                    context.load_cert_chain(str(root/(cert+".pem")), str(root/(cert+".key")))
                    server.socket = context.wrap_socket(server.socket, server_side=True)
                    port = server.server_address[1]
                    thread = threading.Thread(target=server.serve_forever, daemon=True)
                    thread.start()
                    lookups = []

                    def local_resolve(host, service, *args, **kwargs):
                        # Preserve the original HTTPS hostname, SNI and certificate
                        # verification. Only redirect its socket to our local port.
                        lookups.append((host, service))
                        if host != HOST or service != 443:
                            raise AssertionError("Unexpected network destination")
                        return original_resolve("127.0.0.1", port, *args, **kwargs)

                    argv = [str(HERE/"export-storage-backup.py"), "--dest", str(dest),
                            "--project", PROJECT, "--inventory", str(before),
                            "--publishable-key-file", str(key), "--access-token-file", str(token),
                            "--max-archive-bytes", "10240", "--max-object-bytes", "1024",
                            "--timeout-seconds", "10", "--confirm", "CONFIRMAR_EXPORTACION_LECTURA"]
                    try:
                        with patch.object(socket, "getaddrinfo", local_resolve), \
                             patch.dict(os.environ, {"SSL_CERT_FILE": str(root/(ca+".pem")),
                                                     "SSL_CERT_DIR": str(empty_cas)}), \
                             patch.object(sys, "argv", argv):
                            if expected:
                                if reviewed_export is None:
                                    exporter.main()
                                else:
                                    reviewed_export(argv)
                                archive = dest/"storage.tar"
                                self.assertEqual(archive.stat().st_size, 10240)
                                report = verifier.verify(archive, before, after, PROJECT)
                                self.assertEqual(report["independent_hashes"], 1)
                                self.assertFalse(report["restore_verified"])
                                saved = archive.read_bytes()
                                with self.assertRaises(SystemExit) as exc:
                                    exporter.main()
                                self.assertEqual(exc.exception.code, 1)
                                self.assertEqual(archive.read_bytes(), saved)
                                handoff = handoff_dir or os.environ.get("CI_SYNTHETIC_STORAGE_HANDOFF")
                                if handoff:
                                    # Only a fresh private fixture directory may receive
                                    # the verified archive and independent inventories.
                                    out = Path(handoff)
                                    self.assertTrue(out.is_absolute() and out.resolve(strict=True) == out)
                                    self.assertEqual(out.stat().st_uid, os.geteuid())
                                    self.assertEqual(out.stat().st_mode & 0o777, 0o700)
                                    self.assertEqual(list(out.iterdir()), [])
                                    for name, data in (("storage.tar", saved),
                                                       ("before.json", before.read_bytes()),
                                                       ("after.json", after.read_bytes())):
                                        with (out/name).open("xb") as stream:
                                            stream.write(data)
                            else:
                                with self.assertRaises(SystemExit) as exc:
                                    exporter.main()
                                self.assertEqual(exc.exception.code, 1)
                                self.assertEqual(list(dest.iterdir()), [])
                        self.assertEqual(lookups, [(HOST, 443)])
                        self.assertEqual(state["bad_headers"], 0)
                        # Invalid certificates must fail before any HTTP request.
                        expected_requests = [] if ca == "wrong" or cert == "wrong-host" else [
                            ("GET", OBJECT_PATH)]
                        self.assertEqual(state["requests"], expected_requests)
                    finally:
                        server.shutdown()
                        server.server_close()
                        thread.join(timeout=5)
                        self.assertFalse(thread.is_alive())

                exercise("server", "trusted", "ok", True, "valid")
                exercise("server", "wrong", "ok", False, "untrusted")
                exercise("wrong-host", "trusted", "ok", False, "wrong-host")
                for mode in ("redirect", "forbidden", "partial", "gzip", "short", "corrupt"):
                    exercise("server", "trusted", mode, False, mode)
                print("PASS: real isolated HTTPS, trusted CA and hostname, rejected TLS/HTTP responses, "
                      "independent hash verification, byte budget and no overwrite.")
        finally:
            os.umask(old)


if __name__ == "__main__":
    unittest.main()
