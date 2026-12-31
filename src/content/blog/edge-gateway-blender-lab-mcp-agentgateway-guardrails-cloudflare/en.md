---
title: "Blender Lab MCP Edge Gateway: Solo.io agentgateway, Guardrails & Cloudflare"
seoTitle: "Official Blender MCP #3: agentgateway & Guardrails"
description: "Official track #3 of Blender MCP: Solo.io agentgateway v1.9, 2-layer mcpGuardrails, Cloudflare Tunnel hardening, Read-Only path, and edge verification."
pubDate: 2026-12-31T07:41:00Z
lang: "en"
slug: "blender-lab-mcp-edge-gateway-agentgateway-guardrails-cloudflare"
tags: ["mcp", "blender", "3d", "security", "zero-trust", "cloudflare-tunnel", "podman", "networking", "linux"]
series: "Blender MCP on Linux"
seriesGroup: "Official (Blender Lab)"
seriesOrder: 3
draft: false
---

In [Official #2: Zero-Trust Blender Lab MCP Design & Keycloak](/en/blog/zero-trust-blender-lab-mcp-architecture-keycloak-iac/), we audited all 26 official `blender_mcp` tools, allocated loopback port `127.0.0.1:8003`, and provisioned the `mcp:blender` scope, RFC 8707 Audience Mapper, and `mcp-blender-client` in Keycloak 26.1 without resetting MFA.

This third installment of the **Official (Blender Lab) track** in **Blender MCP on Linux** builds the edge perimeter—connecting Cloudflare Tunnel to **Solo.io `agentgateway` v1.9**, enforcing fail-closed authorization and 2-layer `mcpGuardrails`, retiring the insecure legacy setup, outlining an optional *Read-Only* route, and verifying the entire pipeline end-to-end:

1. **Layer A (Part 2): Solo.io `agentgateway` v1.9 (`mcp-edge/config.yaml`)** — root `/` upstream, `Host: localhost:8003` rewrite, blocking all 6 `*_for_cli` tools, 2-layer `mcpGuardrails`, and offline `/app/agentgateway` validation.
2. **Layer B: Cloudflare Tunnel & Legacy Teardown** — removing the old `network_mode: host` `cloudflared` + naked `blender-mcp.` route, then publishing the single-level `blender.yourdomain.com` route.
3. **Optional Expansion (Read-Only vs. Build/Write):** Splitting pure scene inspection (`/blender-ro/mcp`) from active modeling (`/blender/mcp`).
4. **8-Point Network & Edge Verification Checklist:** Proving loopback isolation, `pasta` bridging, RFC 9728 metadata, and WAF `/admin` blocking before linking Gemini Web in [Official #4](/en/blog/blender-mcp-web-wrapper-gemini-integration-layer-c-day2-runbook/).

---

## Layer A (Part 2): Solo.io `agentgateway` v1.9 (`mcp-edge/config.yaml`)

Every incoming Blender MCP request passes three sequential gates inside `agentgateway` before a single byte reaches the local host via `pasta 169.254.1.3:8003`:

```mermaid
flowchart LR
    REQ["POST /blender/mcp<br/>(Bearer JWT + tools/call)"] --> G1["1. mcpAuthentication<br/>(internal JWKS, iss, exact aud)"]
    G1 -->|"Invalid"| R1["HTTP 401 + WWW-Authenticate"]
    G1 -->|"Valid"| G2["2. mcpAuthorization (require: AND)<br/>Scope mcp:blender & !endsWith('_for_cli')"]
    G2 -->|"Denied"| R2["HTTP 403 / Tool Denied"]
    G2 -->|"Allowed"| G3["3. mcpGuardrails (2 Layers)<br/>Sensitive Paths & OS/Shell/Net Primitives"]
    G3 -->|"Matched"| R3["JSON-RPC Reject<br/>('Blocked by guardrail: ...')"]
    G3 -->|"Clean"| UP["Forward -> 169.254.1.3:8003/<br/>(Host: localhost:8003)"]
```

### 4 Blender-Specific `agentgateway` Details

1. **Root `/` Upstream Path (Not `/mcp`):**
   - Serena serves on `/mcp` → `host: "http://169.254.1.3:8001/mcp"`.
   - Official Blender Lab (`blmcp/__init__.py`) sets `streamable_http_path = "/"` (and `stateless_http = True`) → `host: "http://169.254.1.3:8003/"`.
   - Publicly, `agentgateway` exposes **`/blender/mcp`** so it stays isolated from Serena (`/strict/mcp` & `/unrestricted/mcp`) and automatically registers RFC 9728 metadata at `/.well-known/oauth-protected-resource/blender/mcp` and `/.well-known/oauth-authorization-server/blender/mcp`.
2. **Target-Level `Host` Rewrite (`localhost:8003`):**
   Kept on `targets[].policies.requestHeaderModifier` as defense-in-depth and backward compatibility against MCP Python SDK DNS-rebinding checks (`HTTP 421 Invalid Host header`).
3. **Fail-Closed `mcpAuthorization` (`require:` = AND Logic):**
   Enforces both the `mcp:blender` scope **and** blocking all 6 `*_for_cli` tools (`!has(mcp.tool) || !mcp.tool.name.endsWith("_for_cli")`). *(A commented optional rule to block `render_viewport_to_path` and `render_thumbnail_to_path` is included below.)*
4. **2-Layer `mcpGuardrails` (`toJson(mcp.params)`):**
   - **Processor 1 (Sensitive Host Paths):** Rejects any call touching `.ssh`, `.env`, `.gnupg`, `.aws`, `app-service`, `realm-mcp.json`, `containers.conf`, `/etc/shadow`, or `/etc/passwd`.
   - **Processor 2 (OS/Shell/Network/Dynamic Imports):** Rejects `subprocess`, `os.system`, `os.popen`, `os.exec`, `os.spawn`, `os.remove`, `os.unlink`, `os.rmdir`, `pty.spawn`, `shutil.rmtree`, `socket.connect`, `urllib.request`, `http.client`, `requests.`, `__import__`, and `importlib`.
   - **Low False-Positive Design:** Intentionally avoids blocking `"os."` globally so legitimate Blender scripts using `os.path.join` or `os.path.exists` keep working.

### Adding `PATH 3` to `mcp-edge/config.yaml`

Append the following block under `mcp: endpoints:` in `~/app-service/web-mcp/mcp-edge/config.yaml` (alongside `/strict/mcp` and `/unrestricted/mcp` from [Serena MCP Part 3](/en/blog/serena-mcp-edge-gateway-agentgateway-cloudflare-podman-loopback/)):

```yaml title="Append PATH 3 to ~/app-service/web-mcp/mcp-edge/config.yaml"
    # ==========================================
    # PATH 3: OFFICIAL BLENDER LAB MCP (Interactive -> Port 8003, Root /)
    # ==========================================
    - path: /blender/mcp
      targets:
        - name: blender-lab-host
          mcp:
            # IMPORTANT: Official Blender Lab MCP serves Streamable HTTP at "/", NOT "/mcp"
            host: "http://169.254.1.3:8003/"
          policies:
            requestHeaderModifier:
              set:
                # Defense-in-depth against HTTP 421 Invalid Host header
                Host: "localhost:8003"
      policies:
        mcpAuthentication:
          issuer: "https://auth.yourdomain.com/realms/mcp"
          audiences:
            - "https://blender.yourdomain.com/blender/mcp"
          jwks:
            url: "http://keycloak:8080/realms/mcp/protocol/openid-connect/certs"
          provider:
            keycloak: {}
          resourceMetadata:
            resource: "https://blender.yourdomain.com/blender/mcp"
            scopesSupported: ["mcp:blender"]
        mcpAuthorization:
          rules:
            # 1. Require mcp:blender scope (require = AND, fail-closed)
            - require: '"mcp:blender" in jwt.scope.split(" ")'
            # 2. Block all 6 *_for_cli tools (prevents spawning headless blender --background)
            - require: '!has(mcp.tool) || !mcp.tool.name.endsWith("_for_cli")'
            # 3. [OPTIONAL - Uncomment to block rendering to arbitrary disk paths]:
            # - require: '!has(mcp.tool) || (mcp.tool.name != "render_viewport_to_path" && mcp.tool.name != "render_thumbnail_to_path")'
        mcpGuardrails:
          processors:
            # Guardrail 1: Reject arguments/scripts targeting sensitive host paths or secrets
            - kind: expression
              methods:
                "tools/call": request
              condition: >-
                toJson(mcp.params).contains(".ssh") ||
                toJson(mcp.params).contains(".env") ||
                toJson(mcp.params).contains(".gnupg") ||
                toJson(mcp.params).contains(".aws") ||
                toJson(mcp.params).contains("app-service") ||
                toJson(mcp.params).contains("realm-mcp.json") ||
                toJson(mcp.params).contains("containers.conf") ||
                toJson(mcp.params).contains("/etc/shadow") ||
                toJson(mcp.params).contains("/etc/passwd")
              reject: "Blocked by guardrail: access to sensitive host paths or secrets is forbidden"
            # Guardrail 2: Defense-in-depth — reject OS shell, destructive deletion, network, & dynamic imports
            - kind: expression
              methods:
                "tools/call": request
              condition: >-
                toJson(mcp.params).contains("subprocess") ||
                toJson(mcp.params).contains("os.system") ||
                toJson(mcp.params).contains("os.popen") ||
                toJson(mcp.params).contains("os.exec") ||
                toJson(mcp.params).contains("os.spawn") ||
                toJson(mcp.params).contains("os.remove") ||
                toJson(mcp.params).contains("os.unlink") ||
                toJson(mcp.params).contains("os.rmdir") ||
                toJson(mcp.params).contains("pty.spawn") ||
                toJson(mcp.params).contains("shutil.rmtree") ||
                toJson(mcp.params).contains("socket.connect") ||
                toJson(mcp.params).contains("urllib.request") ||
                toJson(mcp.params).contains("http.client") ||
                toJson(mcp.params).contains("requests.") ||
                toJson(mcp.params).contains("__import__") ||
                toJson(mcp.params).contains("importlib")
              reject: "Blocked by guardrail: OS shell, destructive file deletion, network exfiltration, or dynamic import primitives are forbidden"
```

### Offline Validation & Reload

> [!IMPORTANT] The Binary Inside the `agentgateway` Container Lives at `/app/agentgateway`
> Inside `ghcr.io/agentgateway/agentgateway` (`1.9.0-alpha.2`), the binary is not on the container's default `$PATH`. Running `podman exec agentgateway agentgateway ...` fails with `executable file not found in $PATH`. Always call **`/app/agentgateway`**.

Always validate YAML and CEL syntax before restarting so your Serena endpoints stay uninterrupted:

```bash title="Offline Validation & Reload"
cd ~/app-service/web-mcp/mcp-edge

# 1. Offline schema & CEL validation (must print: Configuration is valid!)
podman exec agentgateway /app/agentgateway --validate-only -f /etc/agentgateway/config.yaml

# 2. If valid (exit code 0), restart agentgateway
podman restart agentgateway

# 3. Inspect startup logs (confirm "marking server ready" & "started bind bind/3000")
podman logs --tail=25 agentgateway
```

---

## Layer B: Cloudflare Tunnel Routing & Retiring the Legacy Setup

### 1. Retire the Insecure Legacy Setup (`network_mode: host`)

In [Part 1](/en/blog/official-blender-lab-mcp-linux-opencode-gemini/), a standalone `cloudflared` container ran with `network_mode: host` and forwarded a naked subdomain straight to `localhost:8000`. Clean it up so no unauthenticated backdoor remains:

1. **Confirm only one `cloudflared` container exists** (the bridge-networked container inside `mcp-edge`, without `network_mode: host`):
   ```bash
   podman ps -a --filter "name=cloudflared"
   ```
   If an older standalone `cloudflared` container exists outside `mcp-edge`, stop and remove it (`podman compose down`).
2. **Delete the legacy route in Cloudflare Zero Trust Dashboard:**
   Navigate to **Networks → Tunnels → `<your-tunnel-name>` → Routes** and **Delete** any legacy `blender-mcp.yourdomain.com` → `HTTP localhost:8000` route (along with its old `localhost:8000` HTTP Host Header).

### 2. Add the New Zero-Trust Route

In **Cloudflare Zero Trust Dashboard → Networks → Tunnels → `<your-tunnel-name>` → Routes**, click **Add a published application route**:

| Parameter | Value | Critical Note |
| :--- | :--- | :--- |
| **Subdomain** | `blender` *(1-level)* | Yields `blender.yourdomain.com` (covered by free Universal SSL `*.yourdomain.com`) |
| **Domain** | `yourdomain.com` | Your root domain |
| **Path** | *(Leave blank)* | Lets `/blender/mcp` and all `/.well-known/oauth-*` routes pass through to `agentgateway` |
| **Service Type** | `HTTP` | Internal bridge traffic over `mcp-edge-net` |
| **URL** | `agentgateway:3000` | **Not** `localhost:8003` |
| **Additional → HTTP Host Header** | **LEAVE BLANK** | **Critical!** Do not set `localhost:8003` in Cloudflare; `agentgateway` requires the public hostname for RFC 9728 and rewrites `Host: localhost:8003` upstream itself. |

### 3. Verify Companion Edge Policies

- **Cloudflare WAF `/admin` Block:** Confirm `Hostname == auth.yourdomain.com AND URI Path starts with /admin → Block` stays active (`HTTP 403`).
- **Bot Fight Mode:** Confirm **Security → Bots → Bot Fight Mode = OFF** so Google Gemini's backend is not challenged.
- **Cloudflare ~100-Second HTTP Timeout:** Avoid asking the AI to run long high-resolution Cycles renders over MCP; use MCP for modeling, shaders, lighting, inspection, and viewport screenshots.

---

## Optional Expansion: Splitting Read-Only vs. Build/Write

By default, this architecture uses **one path (`blender.yourdomain.com/blender/mcp`)**. If you later want a dedicated **pure audit/inspection connector (0% edit or code-execution risk)**:

1. **Keycloak (`identity/`):**
   - Generate `MCP_BLENDER_RO_CLIENT_SECRET` in `identity/.env` and add `${MCP_BLENDER_RO_CLIENT_SECRET}` to the `envsubst` whitelist in `render-realm.sh`.
   - Create scope `mcp:blender-ro` (audience `https://blender-ro.yourdomain.com/blender-ro/mcp`) and `mcp-blender-ro-client` (`fullScopeAllowed: false`, PKCE `S256`, `optionalClientScopes: ["offline_access"]`), then sync live via `kcadm.sh`.
2. **Cloudflare Tunnel:**
   - Add a separate single-level subdomain **`blender-ro.yourdomain.com`** → `HTTP agentgateway:3000` (empty HTTP Host Header) so Gemini Web does not reject it as a duplicate hostname.
3. **`agentgateway` (`mcp-edge/config.yaml`):**
   Add the route below pointing to the same `http://169.254.1.3:8003/` upstream (no second `blender-mcp` process needed):

```yaml title="Optional PATH 4 (Read-Only Allowlist) in mcp-edge/config.yaml"
    # ==========================================
    # PATH 4 (OPTIONAL): BLENDER LAB READ-ONLY (Audit/Inspection -> Port 8003)
    # ==========================================
    - path: /blender-ro/mcp
      targets:
        - name: blender-lab-ro-host
          mcp:
            host: "http://169.254.1.3:8003/"
          policies:
            requestHeaderModifier:
              set:
                Host: "localhost:8003"
      policies:
        mcpAuthentication:
          issuer: "https://auth.yourdomain.com/realms/mcp"
          audiences:
            - "https://blender-ro.yourdomain.com/blender-ro/mcp"
          jwks:
            url: "http://keycloak:8080/realms/mcp/protocol/openid-connect/certs"
          provider:
            keycloak: {}
          resourceMetadata:
            resource: "https://blender-ro.yourdomain.com/blender-ro/mcp"
            scopesSupported: ["mcp:blender-ro"]
        mcpAuthorization:
          rules:
            - require: '"mcp:blender-ro" in jwt.scope.split(" ")'
            # Fail-closed allowlist: ONLY 13 pure read-only & docs tools
            - require: >-
                !has(mcp.tool) || mcp.tool.name in [
                  "get_objects_summary",
                  "get_object_detail_summary",
                  "get_blendfile_summary_datablocks",
                  "get_blendfile_summary_missing_files",
                  "get_blendfile_summary_of_linked_libraries",
                  "get_blendfile_summary_path_info",
                  "get_blendfile_summary_usage_guess",
                  "get_screenshot_of_area_as_image",
                  "get_screenshot_of_window_as_image",
                  "get_screenshot_of_window_as_json",
                  "get_python_api_docs",
                  "search_api_docs",
                  "search_manual_docs"
                ]
```

---

## 8-Point Network & Edge Verification Checklist

Before installing the host wrapper and linking Gemini Web in Official #4, start a test HTTP instance in Terminal 1 (`uv --directory "$HOME/Documents/GitHub/blender_mcp/mcp" run blender-mcp --transport http --host 127.0.0.1 --port 8003`), then run all 8 checks in Terminal 2.

> [!NOTE] Why Test `pasta` From `keycloak` Instead of `cloudflared`?
> `cloudflare/cloudflared:latest` is a *distroless* image without `sh` or `wget`. The `keycloak` container sits on `identity-net` (sharing the same `pasta` rootless network namespace) and includes `bash` with `/dev/tcp`, allowing zero-dependency loopback bridge testing.

```bash title="Edge & Network Verification Checklist (Terminal 2)"
DOMAIN="yourdomain.com"

# 1. Confirm loopback-only bind on 127.0.0.1:8003 (NOT 0.0.0.0) & Blender on 127.0.0.1:9876
ss -tlnp | grep -E "8003|9876"

# 2. Confirm local root "/" replies HTTP 406 Not Acceptable (Streamable HTTP alive)
curl -i -s http://127.0.0.1:8003/ | head -n 10

# 3. Verify local MCP JSON-RPC initialize (must return HTTP 200 OK text/event-stream)
curl -i -s -X POST http://127.0.0.1:8003/ \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"verify","version":"1.0"}}}' | head -n 12

# 4. Verify container-to-host pasta bridge at 169.254.1.3:8003 (must return HTTP 406)
podman exec keycloak bash -c '
  exec 3<>/dev/tcp/169.254.1.3/8003
  printf "GET / HTTP/1.1\r\nHost: localhost:8003\r\nConnection: close\r\n\r\n" >&3
  cat <&3
' | head -n 12

# 5. Confirm Cloudflare WAF still blocks Keycloak /admin (must return 403)
curl -sS -o /dev/null -w "WAF /admin: %{http_code}\n" "https://auth.${DOMAIN}/admin/"

# 6. Unauthenticated public POST must fail with HTTP 401 + WWW-Authenticate (RFC 9728)
curl -i -s -X POST "https://blender.${DOMAIN}/blender/mcp" | head -n 12

# 7. Public OAuth Protected Resource & Authorization Server metadata must return 200 OK
curl -s "https://blender.${DOMAIN}/.well-known/oauth-protected-resource/blender/mcp" | python3 -m json.tool
curl -s "https://blender.${DOMAIN}/.well-known/oauth-authorization-server/blender/mcp" | python3 -m json.tool | head -n 15

# 8. Confirm any legacy naked blender-mcp.<domain> route is gone
curl -sS -o /dev/null -w "Old naked route: %{http_code}\n" "https://blender-mcp.${DOMAIN}/" || echo "OK: legacy route removed"
```

**Passing Criteria:**
- Check #1: Local Address shows `127.0.0.1:8003` (and `127.0.0.1:9876` while the add-on is started).
- Checks #2 & #4: `HTTP/1.1 406 Not Acceptable` with `"Not Acceptable: Client must accept text/event-stream"`.
- Check #3: `HTTP/1.1 200 OK`, `content-type: text/event-stream`.
- Check #5: `WAF /admin: 403`.
- Check #6: `HTTP/2 401` + `www-authenticate: Bearer resource_metadata="https://blender.yourdomain.com/.well-known/oauth-protected-resource/blender/mcp"`.
- Check #7: `200 OK` valid JSON with `scopes_supported: ["mcp:blender"]` and `authorization_endpoint` pointing to `https://auth.yourdomain.com/realms/mcp/...`.
- Check #8: Unreachable / `Could not resolve host`.

---

## What's Next

All of Layer A (Keycloak + `agentgateway` + 2-layer guardrails) and Layer B (Cloudflare Tunnel + WAF + `pasta` loopback) are now live and verified end-to-end.

In the Official track finale, **[Official #4: `blender-mcp-web` Wrapper, Gemini Web Integration, Layer C & Day-2 Runbook](/en/blog/blender-mcp-web-wrapper-gemini-integration-layer-c-day2-runbook/)**, we install the host wrapper `~/.local/bin/blender-mcp-web`, link Gemini Web and penetration-test the guardrails live, document the deferred Layer C upgrade playbooks (Hardened Flatpak / `bwrap` / VM), and provide a bookmarkable Day-2 runbook with 18 real-world fixes.
