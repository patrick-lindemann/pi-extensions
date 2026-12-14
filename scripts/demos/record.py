# /// script
# requires-python = ">=3.11"
# dependencies = ["pexpect==4.9.0", "pyte==0.8.2", "pillow==13.0.0"]
# ///
"""Run package demo scripts against a private, offline Pi terminal."""

import json
import os
import random
import re
import runpy
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pexpect
import pyte

sys.dont_write_bytecode = True
from frames import COLS, FPS, save, terminal

ROOT = Path(__file__).resolve().parents[2]
PI = ROOT / "node_modules/@earendil-works/pi-coding-agent"


class Model(BaseHTTPRequestHandler):
    """Local OpenAI-compatible responses, including a cancellable first turn."""

    def log_message(self, *_):
        pass

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["content-length"])))
        prompt = str(req["messages"][-1]["content"])
        for match, reply in self.server.replies.items():
            if match in prompt:
                break
        else:
            self.send_error(400, "No matching demo reply")
            return
        if reply is None:
            # Keep the request pending until Esc closes the connection.
            self.connection.settimeout(10)
            self.connection.recv(1)
            return
        delay, text, stream = reply
        time.sleep(delay)
        tokens = re.findall(r" ?\S+", text) if stream else [text]
        self.send_response(200)
        self.send_header("Content-type", "text/event-stream")
        self.end_headers()
        for i, token in enumerate(tokens + [""]):
            delta = {"content": token} if token else {}
            if i == 0:
                delta["role"] = "assistant"
            choice = {
                "index": 0,
                "delta": delta,
                "finish_reason": None if token else "stop",
            }
            chunk = {
                "id": "demo",
                "object": "chat.completion.chunk",
                "model": req["model"],
                "choices": [choice],
            }
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            if len(tokens) > 1:
                time.sleep(0.16 if token.endswith(".") else 0.073)
        self.wfile.write(b"data: [DONE]\n\n")


def start(home, package, port, config):
    agent = home / ".pi/agent"
    agent.mkdir(parents=True)
    work = home / "shop"
    work.mkdir()
    settings = {
        "quietStartup": True,
        "theme": "dark",
        "lastChangelogVersion": json.loads((PI / "package.json").read_text())[
            "version"
        ],
        "radiusIntroShown": True,
        "defaultProjectTrust": "never",
    }
    local = {
        "baseUrl": f"http://127.0.0.1:{port}/v1",
        "api": "openai-completions",
        "apiKey": "example",
        "models": [{"id": "qwen3", "contextWindow": 32000, "reasoning": True}],
    }
    for name, value in [
        ("settings", settings),
        ("models", {"providers": {"local": local}}),
        (package.name, config),
    ]:
        (agent / f"{name}.json").write_text(json.dumps(value))
    flags = "--offline --no-approve --no-context-files --no-skills --no-prompt-templates --no-mcp --no-extensions"
    child = pexpect.spawn(
        str(ROOT / "node_modules/.bin/pi"),
        [*flags.split(), "--model", "local/qwen3", "-e", str(package / "src/index.ts")],
        cwd=str(work),
        dimensions=(32, COLS),
        encoding="utf-8",
        env={
            "HOME": str(home),
            "PI_CODING_AGENT_DIR": str(agent),
            "PATH": os.environ["PATH"],
            "TERM": "xterm-256color",
            "COLORTERM": "truecolor",
            "LANG": "en_US.UTF-8",
            "PI_OFFLINE": "1",
        },
    )
    child.delaybeforesend = 0
    return child


class Recording:
    def __init__(self, child, package):
        self.child = child
        self.package = package
        self.screen = pyte.Screen(COLS, 32)
        self.stream = pyte.Stream(self.screen)
        self.random = random.Random(package.name)
        self.keys = {}
        self.shots = []
        self.read(3)
        self.expect("~/shop")
        self.expect("qwen3")

    def read(self, seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            try:
                self.stream.feed(
                    self.child.read_nonblocking(
                        65536, max(0.001, end - time.monotonic())
                    )
                )
            except pexpect.TIMEOUT:
                break

    def expect(self, text):
        if text not in "\n".join(self.screen.display):
            raise RuntimeError(
                f"{self.package.name}: expected {text!r} in the terminal"
            )

    def wait(self, seconds):
        # Sample only dirty screens. Render after capture so font rasterization can't drop keys.
        for _ in range(round(seconds * FPS)):
            self.read(1 / FPS)
            if not self.shots or self.screen.dirty:
                self.snapshot = [
                    tuple(self.screen.buffer[y][x] for x in range(COLS))
                    for y in range(self.screen.lines)
                ]
                self.screen.dirty.clear()
            self.shots.append(self.snapshot)

    def type(self, text, pauses=()):
        for i, char in enumerate(text):
            self.child.send(char)
            ticks = self.random.choices([1, 2, 3], weights=[3, 6, 2])[0]
            self.wait(
                (ticks + (char == " " or i == 0) + (4 if i in pauses else 0)) / FPS
            )

    def press(self, key, seconds):
        self.keys[len(self.shots)] = key
        self.child.send({"Enter": "\r", "Tab": "\t", "Esc": "\x1b"}[key])
        self.wait(seconds)

    def setup(self, prompt, expected, timeout=6):
        self.child.send(prompt + "\r")
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            self.read(0.1)
            text = "\n".join(self.screen.display)
            if expected in text and "Working" not in text:
                return
        raise RuntimeError(f"Timed out waiting for {expected!r}")

    def frames(self, **viewport):
        return terminal(self.shots, **viewport)


def record(package, server):
    script = package / "docs/demo.py"
    scene = runpy.run_path(str(script))
    server.replies = scene.get("replies", {})
    with tempfile.TemporaryDirectory() as home:
        child = start(
            Path(home).resolve(), package, server.server_port, scene.get("config", {})
        )
        try:
            pi = Recording(child, package)
            frames = scene["record"](pi)
        finally:
            child.close(force=True)
    save(script.with_suffix(".gif"), scene["title"], frames, pi.keys)


if __name__ == "__main__":
    packages = ROOT / "packages"
    names = sys.argv[1:] or sorted(p.name for p in packages.iterdir() if p.is_dir())
    with ThreadingHTTPServer(("127.0.0.1", 0), Model) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        for name in names:
            if not re.fullmatch("[a-z-]+", name):
                raise SystemExit(f"Invalid package: {name}")
            record(packages / name, server)
