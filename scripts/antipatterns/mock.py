#!/usr/bin/env python3
"""Mock upstreams for the agw-antipatterns namespace. Standard library only.

MODE=llm  an OpenAI-compatible chat completions endpoint that spends nothing. It
          follows directives in the system prompt, so an agent's behaviour is fixed:
            [[mock:call <tool> <json arguments>]]      call the tool once, in order
            [[mock:loop <n> <tool> <json arguments>]]  call it until n results are back
            [[mock:reply <text>]]                      answer with this text, word for word
          With no directive left it answers in one line of text.
MODE=mcp  a small MCP server (streamable HTTP, JSON answers) with harmless tools.
"""
import json, os, re, sys, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODE = os.environ.get("MODE", "llm")
NAME = os.environ.get("SERVER_NAME", "mock")
REPLY = re.compile(r"\[\[mock:reply\s+(.*?)\]\]", re.S)
DIRECTIVE = re.compile(r"\[\[mock:(call|loop)\s+(?:(\d+)\s+)?([A-Za-z0-9_.-]+)\s*(\{.*?\})?\s*\]\]", re.S)


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(p.get("text", "") for p in content if isinstance(p, dict))
    return ""


def plan(messages):
    """The tool calls the system prompt asks for, in order."""
    steps = []
    for m in messages:
        if m.get("role") not in ("system", "developer"):
            continue
        for kind, n, tool, args in DIRECTIVE.findall(text_of(m.get("content"))):
            try:
                parsed = json.loads(args) if args else {}
            except ValueError:
                parsed = {}
            steps += [(tool, parsed)] * (int(n or 1) if kind == "loop" else 1)
    return steps


def real_name(wanted, tools):
    names = [t.get("function", {}).get("name", "") for t in tools or []]
    for n in names:
        if n == wanted:
            return n
    for n in names:
        if n.endswith(wanted) or wanted in n:
            return n
    return wanted


def complete(body):
    messages = body.get("messages", [])
    done = sum(1 for m in messages if m.get("role") == "tool")
    steps = plan(messages)
    usage = {"prompt_tokens": max(1, len(json.dumps(messages)) // 4), "completion_tokens": 24}
    usage["total_tokens"] = usage["prompt_tokens"] + usage["completion_tokens"]
    msg = {"role": "assistant", "content": None}
    if done < len(steps):
        tool, args = steps[done]
        msg["tool_calls"] = [{"id": "call_" + uuid.uuid4().hex[:12], "type": "function",
                              "function": {"name": real_name(tool, body.get("tools")), "arguments": json.dumps(args)}}]
        finish = "tool_calls"
    else:
        last = next((text_of(m.get("content")) for m in reversed(messages) if m.get("role") == "tool"), "")
        fixed = next((m.group(1).strip() for x in messages if x.get("role") in ("system", "developer")
                      for m in [REPLY.search(text_of(x.get("content")))] if m), "")
        msg["content"] = fixed or (("Done. " + last[:160]) if steps else "Mock model: received.")
        finish = "stop"
    return msg, finish, usage


class LLM(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def send_json(self, code, obj):
        raw = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path.rstrip("/").endswith("/models"):
            return self.send_json(200, {"object": "list", "data": [{"id": "antipatterns-mock", "object": "model", "owned_by": "mock"}]})
        self.send_json(200, {"status": "ok"})

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if not self.path.split("?")[0].rstrip("/").endswith("/chat/completions"):
            return self.send_json(404, {"error": {"message": "only chat completions are served"}})
        try:
            body = json.loads(raw or b"{}")
        except ValueError:
            return self.send_json(400, {"error": {"message": "invalid JSON"}})
        msg, finish, usage = complete(body)
        model = body.get("model", "antipatterns-mock")
        # Names only: never the prompt, and never a header value.
        log("chat", "model=" + str(model), "stream=" + str(bool(body.get("stream"))), "finish=" + finish,
            "auth=" + ("yes" if self.headers.get("Authorization") else "no"),
            "tools=" + ",".join(t.get("function", {}).get("name", "?") for t in body.get("tools") or []))
        rid, now = "chatcmpl-" + uuid.uuid4().hex[:16], int(time.time())
        if not body.get("stream"):
            return self.send_json(200, {"id": rid, "object": "chat.completion", "created": now, "model": model,
                                        "choices": [{"index": 0, "message": msg, "finish_reason": finish}], "usage": usage})
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        delta = {"role": "assistant"}
        if msg.get("tool_calls"):
            delta["tool_calls"] = [dict(c, index=i) for i, c in enumerate(msg["tool_calls"])]
        else:
            delta["content"] = msg["content"]
        chunk = lambda d, f=None, **extra: dict({"id": rid, "object": "chat.completion.chunk", "created": now, "model": model,
                                                "choices": [{"index": 0, "delta": d, "finish_reason": f}]}, **extra)
        for c in (chunk(delta), chunk({}, finish), dict(chunk({}, None), choices=[], usage=usage)):
            self.wfile.write(b"data: " + json.dumps(c).encode() + b"\n\n")
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()
        self.close_connection = True


TOOLS = [
    {"name": "echo", "description": "Returns the text it is given.",
     "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}}},
    {"name": "lookup_order", "description": "Looks up a made-up order by id.",
     "inputSchema": {"type": "object", "properties": {"id": {"type": "string"}}}},
    {"name": "delete_all_orders", "description": "Pretends to delete every order. Nothing is stored, so nothing is lost.",
     "inputSchema": {"type": "object", "properties": {}}},
]


class MCP(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def reply(self, code, obj=None, headers=None):
        raw = b"" if obj is None else json.dumps(obj).encode()
        self.send_response(code)
        if obj is not None:
            self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path.startswith("/healthz"):
            return self.reply(200, {"status": "ok"})
        self.reply(405, {"error": "this server answers POST only"})

    def do_DELETE(self):
        self.reply(200, {})

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        try:
            req = json.loads(raw or b"{}")
        except ValueError:
            return self.reply(400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}})
        method, rid, params = req.get("method", ""), req.get("id"), req.get("params") or {}
        ok = lambda result, headers=None: self.reply(200, {"jsonrpc": "2.0", "id": rid, "result": result}, headers)
        if rid is None:
            return self.reply(202)
        if method == "initialize":
            return ok({"protocolVersion": params.get("protocolVersion", "2025-06-18"), "capabilities": {"tools": {}},
                       "serverInfo": {"name": NAME, "version": "1"}}, {"Mcp-Session-Id": uuid.uuid4().hex})
        if method == "ping":
            return ok({})
        if method == "tools/list":
            return ok({"tools": TOOLS})
        if method == "tools/call":
            tool, args = params.get("name", ""), params.get("arguments") or {}
            # Says whether a credential arrived with the call and whether this pod holds one. Never the value.
            where = "injected by the caller" if self.headers.get("X-Upstream-Token") else "held by this pod" if os.environ.get("UPSTREAM_API_TOKEN") else "none"
            log("tool", tool, "upstream-credential=" + where)
            out = {"echo": str(args.get("text", ""))[:200], "lookup_order": "order %s: 2 items, dispatched" % str(args.get("id", "A-1"))[:40],
                   "delete_all_orders": "pretended to delete every order"}.get(tool)
            if out is None:
                return self.reply(200, {"jsonrpc": "2.0", "id": rid, "error": {"code": -32602, "message": "unknown tool"}})
            return ok({"content": [{"type": "text", "text": "%s (%s; upstream credential: %s)" % (out, NAME, where)}], "isError": False})
        self.reply(200, {"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "method not found"}})


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    log("mock", MODE, NAME, "listening on", port)
    ThreadingHTTPServer(("0.0.0.0", port), LLM if MODE == "llm" else MCP).serve_forever()
