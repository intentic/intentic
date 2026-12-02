"""The Harbor bench's request capture (harbor-bench.ts ``--capture``), a mitmdump addon.

mitmdump runs in upstream mode in front of the egress proxy (egress-proxy.Dockerfile), on the same internal network, so a
captured box still reaches the model's API and nothing else. Every model request's body is saved whole as
``requests/<seq>.json``, and ``index.jsonl`` gets one line per request: which box sent it, the model, the response's
status, and its opening event's message id and usage (the cache reads and writes it was charged). Two consecutive
requests of one conversation can then be diffed where the cache stopped matching.
"""

import json
import time
from pathlib import Path

from mitmproxy import http

OUT = Path("/capture")
# The opening event of a streamed answer (message_start, with its usage) arrives in the first few hundred bytes.
HEAD_BYTES = 16384

_seq = 0


def _model_call(flow: http.HTTPFlow) -> bool:
    return flow.request.method == "POST" and flow.request.path.split("?")[0] == "/v1/messages"


def request(flow: http.HTTPFlow) -> None:
    global _seq
    if not _model_call(flow):
        return
    _seq += 1
    flow.metadata["capture_seq"] = _seq
    flow.metadata["capture_at"] = time.time()
    # An uncompressed answer, so its opening event can be read off the stream as it passes; the body, which is what the
    # provider caches, is untouched.
    flow.request.headers["accept-encoding"] = "identity"
    (OUT / "requests").mkdir(parents=True, exist_ok=True)
    (OUT / "requests" / f"{_seq:05d}.json").write_bytes(flow.request.get_content(strict=False) or b"")


def responseheaders(flow: http.HTTPFlow) -> None:
    if "capture_seq" not in flow.metadata or flow.response is None:
        return
    head = bytearray()
    flow.metadata["capture_head"] = head

    # Passed through as it arrives, so the client reads its stream as fast as without the capture.
    def tap(chunk: bytes) -> bytes:
        if len(head) < HEAD_BYTES:
            head.extend(chunk[: HEAD_BYTES - len(head)])
        return chunk

    flow.response.stream = tap


def _opening(head: bytes) -> dict:
    """The answer's message as its opening event (or, unstreamed, its body) has it: id and usage."""
    text = head.decode("utf-8", errors="replace")
    for line in text.splitlines():
        if line.startswith("data: ") and '"message_start"' in line:
            try:
                return json.loads(line[len("data: "):]).get("message") or {}
            except json.JSONDecodeError:
                return {}
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return {}


def _model(flow: http.HTTPFlow) -> str | None:
    try:
        return json.loads(flow.request.get_content(strict=False) or b"{}").get("model")
    except json.JSONDecodeError:
        return None


def response(flow: http.HTTPFlow) -> None:
    seq = flow.metadata.get("capture_seq")
    if seq is None or flow.response is None:
        return
    message = _opening(bytes(flow.metadata.get("capture_head") or b""))
    entry = {
        "seq": seq,
        "at": flow.metadata.get("capture_at"),
        "client": flow.client_conn.peername[0] if flow.client_conn.peername else None,
        "model": _model(flow),
        "status": flow.response.status_code,
        "id": message.get("id"),
        "usage": message.get("usage"),
    }
    with (OUT / "index.jsonl").open("a") as index:
        index.write(json.dumps(entry) + "\n")
