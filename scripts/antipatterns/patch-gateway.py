#!/usr/bin/env python3
"""Adds or removes the agw-antipatterns block of a standalone agentgateway config.

usage: patch-gateway.py add <in.yaml> <out.yaml>
       patch-gateway.py remove <in.yaml> <out.yaml>
       patch-gateway.py harden|unharden <in.yaml> <out.yaml>   tool rules and a rate limit on the open route

A text patch between BEGIN/END agw-antipatterns-* markers, so the rest of the file
is left byte for byte. It adds no API key: the sample agents call with their Agent
Substrate actor token, and the gateway must already run the agentid plugin, which
resolves a token to <namespace>/<name> through kagent (agentid.agent). It adds, for
the sample namespace only:
  a 5 requests a minute limit and a 1,500 token budget for the one agent
  agw-antipatterns/limit-bad, unless the config already names that agent,
  one model, antipatterns-mock, served by the mock in the namespace and open only
  to actor tokens of the namespace's atespace,
  two MCP routes on the actor-token listener: one with tool rules, a rate limit
  and an injected upstream credential, and one with none of those.
The caller validates the result with `agentgateway --validate-only` before use.
"""
import os, re, sys

mode, src, dst = sys.argv[1:4]
s = open(src).read()
BLOCK = re.compile(r"[ \t]*# BEGIN (agw-antipatterns-[a-z]+)\n.*?# END \1\n", re.S)
LIMITED = "agw-antipatterns/limit-bad"

HARDEN = re.compile(r"[ \t]*# BEGIN agw-antipatterns-harden\n.*?# END agw-antipatterns-harden\n", re.S)
if mode in ("harden", "unharden"):
    # The fix for the open route, inside the routes block: tool rules and a rate limit.
    s = HARDEN.sub("", s)
    if mode == "harden":
        anchor = """          pathPrefix: /mcp/antipatterns-open
    policies:
"""
        if s.count(anchor) != 1:
            sys.exit("the open route is not in the config (run quick.sh up first)")
        s = s.replace(anchor, anchor + """      # BEGIN agw-antipatterns-harden
      mcpAuthorization:
        rules:
          - 'mcp.tool.name in ["echo", "lookup_order"]'
      localRateLimit:
        - maxTokens: 60
          tokensPerFill: 60
          fillInterval: 60s
          type: requests
      # END agw-antipatterns-harden
""")
    open(dst, "w").write(s)
    sys.exit(0)

if mode == "remove":
    # Every block this script ever wrote goes, the API keys of its earlier version
    # included. Lines that name the namespace outside the markers are not this
    # script's, and are left alone.
    s = BLOCK.sub("", s)
    if "BEGIN agw-antipatterns-" in s or "END agw-antipatterns-" in s:
        sys.exit("an agw-antipatterns marker is left without its pair; not writing")
    open(dst, "w").write(s)
    sys.exit(0)

if "BEGIN agw-antipatterns-" in s:
    sys.exit("already patched")
if not re.search(r"^\s*- name: agentid\s*$", s, re.M):
    sys.exit("the gateway has no agentid plugin (llm.policies.plugins): the sample agents call with an actor token and need it")


def once(old, new):
    global s
    if s.count(old) != 1:
        sys.exit("anchor not unique: %r x%d" % (old[:60], s.count(old)))
    s = s.replace(old, new)


NODE = os.environ.get("KIND_NODE") or sys.exit("set KIND_NODE to the cluster node the gateway reaches the sample NodePorts on")
DIR = "/gateway/.config/agentgateway"

# 1. A small budget for the looping agent: about six of its calls. Two minutes, so
# the sample can be run again soon after. The subject is the agent as the agentid
# plugin resolves it (config.standardAttributes.agent is agentid.agent). Left out
# when the config already names the agent in a budget or a limit of its own.
if not re.search(r"^\s*agent: %s\s*$" % re.escape(LIMITED), s, re.M):
    once("  # END kagent-budget\n", """  # END kagent-budget
  # BEGIN agw-antipatterns-budget
  - name: agw-antipatterns-limit-bad
    subject:
      agent: %s
    limit:
      unit: Tokens
      amount: 1500
    window:
      rolling: 2m
    onBudgetExceeded: Block
  # END agw-antipatterns-budget
""" % LIMITED)

# 2. Five requests a minute for that one agent. Every other caller gets a bucket of
# its own from this rule, so it limits nobody else.
if 'agentid.agent == "%s"' % LIMITED not in s:
    once("    # END kagent-ratelimit\n", """    # END kagent-ratelimit
    # BEGIN agw-antipatterns-ratelimit
      - maxTokens: 5
        tokensPerFill: 5
        fillInterval: 60s
        type: requests
        key: 'has(jwt.iss) && agentid.agent == "%s" ? "%s" : uuid()'
    # END agw-antipatterns-ratelimit
""" % (LIMITED, LIMITED))

# 3. The mock model. Its request guard is the hardening guard the cluster's own models
# have (card numbers, separated SSNs, provider and AWS keys), copied as it stands. That
# guard has no prompt injection rule, so none is added here. Only an actor token of
# the namespace's atespace may call it.
once("    # BEGIN showcase-guarded-model\n", """    # BEGIN agw-antipatterns-model
    - name: antipatterns-mock
      visibility: public
      provider:
        custom:
          formats:
            - type: completions
      params:
        model: antipatterns-mock
        baseUrl: http://%s:31120/v1
      guardrails:
        request:
          - regex:
              action: reject
              rules:
                - builtin: creditCard
                - pattern: '\\b\\d{3}-\\d{2}-\\d{4}\\b|\\b\\d{3} \\d{2} \\d{4}\\b'
                - pattern: 'sk-[A-Za-z0-9_-]{20,}'
                - pattern: 'gh[pousr]_[A-Za-z0-9]{36}'
                - pattern: 'AKIA[0-9A-Z]{16}'
            rejection:
              status: 400
              body: "request rejected: remove card numbers or credentials"
      authorization:
        rules:
        - 'has(jwt.iss) && jwt["actor.ate.dev"].atespace == "agw-antipatterns"'
    # END agw-antipatterns-model
    # BEGIN showcase-guarded-model
""" % NODE)

# 4. The MCP routes, on the actor-token listener like relay and web.
JWT = """      jwtAuth:
        mode: strict
        preserveToken: true
        providers:
          - issuer: https://idp.ate-system.svc
            audiences: [%s]
            jwks:
              file: %s/kagent/ate-idp-jwks.json
""" % (os.environ.get("MCP_AUDIENCE", "agw-mcp"), DIR)
once("# END kagent-routes\n", """# END kagent-routes
  # BEGIN agw-antipatterns-routes
  # GOOD: tool rules, a rate limit, and the upstream credential added here.
  - name: mcp-antipatterns-tools
    gateways:
      - kagent-actor
    matches:
      - path:
          pathPrefix: /mcp/antipatterns-tools
    policies:
%s      mcpAuthorization:
        rules:
          - 'mcp.tool.name in ["echo", "lookup_order"]'
      localRateLimit:
        - maxTokens: 60
          tokensPerFill: 60
          fillInterval: 60s
          type: requests
    backends:
      - mcp:
          targets:
            - name: antipatterns-tools
              mcp:
                host: http://%s:31121/mcp
              policies:
                backendAuth:
                  key:
                    value:
                      file: %s/antipatterns/upstream.token
                    location:
                      header:
                        name: X-Upstream-Token
  # BAD: no tool rules and no rate limit. Only the sample namespace's server is behind it.
  - name: mcp-antipatterns-open
    gateways:
      - kagent-actor
    matches:
      - path:
          pathPrefix: /mcp/antipatterns-open
    policies:
%s    backends:
      - mcp:
          targets:
            - name: antipatterns-open
              mcp:
                host: http://%s:31122/mcp
  # END agw-antipatterns-routes
""" % (JWT, NODE, DIR, JWT, NODE))
open(dst, "w").write(s)
