---
title: "MCP Edge Gateway: Solo.io agentgateway, Cloudflare WAF & Rootless Podman Loopback"
seoTitle: "Serena MCP Part 3: agentgateway, WAF & Podman"
description: "Part 3 of Serena MCP: Solo.io agentgateway v1.9 CEL & guardrails, 3-subdomain Cloudflare Tunnel + WAF, and Rootless Podman pasta loopback with zero firewalld."
pubDate: 2026-12-31
lang: "en"
slug: "serena-mcp-edge-gateway-agentgateway-cloudflare-podman-loopback"
tags: ["mcp", "serena", "security", "zero-trust", "cloudflare-tunnel", "podman", "networking", "linux", "fedora"]
series: "Serena MCP: Local to Zero-Trust"
seriesOrder: 3
draft: false
---

In [Part 2](/en/blog/zero-trust-serena-mcp-architecture-keycloak-iac/), we established our 3-layer security model and stood up **Stack 1 (`identity/`)**—a declarative Keycloak 26.1 + PostgreSQL setup on the internal `identity-net` bridge. An identity provider alone is not enough, though: we need a stateless edge gateway to validate every JWT, enforce fail-closed per-tool policies, inspect tool arguments, and forward requests from a bridge container straight to Serena on the host without exposing a single port to your local network.

This third part of the **Serena MCP: Local to Zero-Trust** series covers all three network-boundary pillars in detail:

1. **Rootless Podman Host-Loopback Isolation (`pasta --map-host-loopback`):** Reaching host `127.0.0.1` directly from bridge containers with **0% LAN/Wi-Fi exposure** and **zero `firewalld` rules**.
2. **Stack 2 (`mcp-edge/` — Solo.io `agentgateway` `1.9.0-alpha.2` + `cloudflared`):** Running without `network_mode: host`, including **4 critical schema & security findings** verified directly against `agentgateway` v1.9.
3. **3-Subdomain Cloudflare Tunnel + `/admin` WAF Blocking:** Why strict and unrestricted require separate single-level subdomains for Gemini Web, plus end-to-end edge verification.

---

## Rootless Podman Host-Loopback Isolation (Zero `firewalld` Needed)

Configure Rootless Podman's loopback mapping before launching Stack 2. This eliminates a classic networking trap when connecting Rootless Podman containers (`netavark` + `pasta`) to native host daemons:

- **Static bridge gateways do not exist on the host:** IPs like `172.28.0.1` live exclusively inside the rootless network namespace, so a host process cannot bind to them.
- **The `host.containers.internal` (`169.254.1.2`) + `0.0.0.0` hazard:** By default, `host.containers.internal` routes through the host's primary Wi-Fi/LAN interface, forcing Serena to bind `0.0.0.0`. On Fedora Linux's default `FedoraWorkstation` firewall zone, TCP ports **`1025–65535`** are open to the local network—meaning a `0.0.0.0` bind exposes Serena to every peer on coffee-shop, office, or campus Wi-Fi unless you maintain custom `firewalld` rules.

The cleanest kernel-level fix—requiring zero `firewalld` changes—is a single user-level `pasta` option in Podman:

```toml title="~/.config/containers/containers.conf"
[network]
pasta_options = ["--map-host-loopback", "169.254.1.3"]
```

With that line in place, packets travel from `agentgateway` straight into host loopback:

```mermaid
flowchart LR
    AGW["agentgateway<br/>(Bridge: mcp-edge-net)"] -->|"HTTP -> 169.254.1.3:8001<br/>Host: localhost:8001"| PASTA["Podman pasta<br/>(--map-host-loopback 169.254.1.3)"]
    PASTA -->|"Loopback Mapping"| LO["Host Kernel 127.0.0.1:8001<br/>(route_localnet=0)"]
    LO --> SRN["Serena MCP (Host)<br/>Bind: 127.0.0.1"]
    WIFI["Wi-Fi / LAN / Tailscale<br/>(External Interfaces)"] -.->|"Dropped by Kernel"| LO
```

Because Serena binds strictly to **`127.0.0.1:8001`** and **`127.0.0.1:8002`**, the Linux kernel (`route_localnet=0`) automatically drops any packet arriving on external interfaces (`wlp2s0`, `tailscale0`, etc.) targeting `127.0.0.0/8`.

### Applying & Verifying `containers.conf`

If Stack 1 was already running before you created `~/.config/containers/containers.conf`:

1. Stop all running Podman containers so the shared `rootless-netns` `pasta` helper exits completely:
   ```bash
   podman stop agentgateway cloudflared keycloak kc-postgres 2>/dev/null || true
   ```
2. **Important for Podman Desktop users:** `podman compose` communicates with Podman Desktop's background `podman system service`, which caches `containers.conf` from startup. After creating or editing this file, **restart Podman Desktop** once (or start containers initially with `podman start kc-postgres keycloak`). On subsequent reboots, the mapping persists automatically.
3. Confirm `pasta` loaded the loopback flag once containers are back up:
   ```bash
   ps -ef | grep "[p]asta"
   # Must include: ... --map-host-loopback 169.254.1.3 ...
   ```

---

## Stack 2: MCP Edge Gateway & Cloudflare (`mcp-edge/`)

Stack 2 is completely stateless and **does not use `network_mode: host`**. Both `cloudflared` and **Solo.io `agentgateway`** attach to `identity-net` (external from Stack 1, for internal Keycloak JWKS fetching) and `mcp-edge-net`.

### 1. Environment Configuration (`mcp-edge/.env`)

Generate `SESSION_KEY` with `openssl rand -hex 32` so MCP Session IDs are encrypted without loosening the `:ro,Z` read-only mount on `config.yaml`. **Ensure `TUNNEL_TOKEN` and `SESSION_KEY` are on two separate lines** (concatenating them without a newline breaks `cloudflared` and leaves `SESSION_KEY` empty):

```dotenv title="mcp-edge/.env"
TUNNEL_TOKEN=eyJhIjoi...<your-cloudflare-tunnel-token>
SESSION_KEY=<generate-with-openssl-rand-hex-32>
```

### 2. Four Critical `agentgateway` v1.9.0-alpha.2 Findings

The gateway configuration below was audited directly against the source code and live runtime of **`agentgateway 1.9.0-alpha.2`**. Four subtle behaviors are critical to avoid silent security holes and schema errors:

> [!IMPORTANT] 4 Crucial `agentgateway` v1.9.0-alpha.2 Schema & Security Facts
> 1. **Use Top-Level `mcp: endpoints:`:** Legacy `binds:` + `replacePrefixMatch` was removed (`unknown variant 'replacePrefixMatch'`) and causes `404` responses on OAuth discovery paths. Native `mcp: endpoints:` auto-mounts **`/.well-known/oauth-protected-resource/<path>`** and **`/.well-known/oauth-authorization-server/<path>`**, and uses `jwks.url` (replacing `jwksUrl`).
> 2. **Plain `mcpAuthorization.rules` Evaluate as OR (Security Pitfall):** Bare CEL strings under `mcpAuthorization.rules` act as `allow` rules joined by **OR**—satisfying just one rule lets a request through! Always use **`require:`** (**AND** logic, *fail-closed*) so both scope validation and the `execute_shell_command` block apply simultaneously.
> 3. **Inspect Arguments via `mcpGuardrails` + `toJson()`:** `mcp.params` is unavailable inside `mcpAuthorization`. To block arguments referencing `.ssh` or `.env`, attach an **`mcpGuardrails`** expression processor to `"tools/call": request` using **`toJson(mcp.params)`** (not `string(mcp.params)`).
> 4. **Admin UI Binding & Target-Level `Host` Rewrite:** `agentgateway` defaults `adminAddr` to container-local `127.0.0.1`, so `config.adminAddr: "0.0.0.0:15000"` is required for the localhost-published port `127.0.0.1:15000:15000` to work from the host. Meanwhile, target-level `requestHeaderModifier` rewrites `Host` to `localhost:8001` / `localhost:8002` so Serena's MCP Python SDK DNS-rebinding guard does not reject requests with **`HTTP 421 Invalid Host header`**.

### 3. Gateway Configuration (`mcp-edge/config.yaml`)

```yaml title="mcp-edge/config.yaml"
config:
  # Allows host access to Admin UI via published port 127.0.0.1:15000:15000
  # Note: port 15000 is also reachable within internal container networks (identity-net/mcp-edge-net).
  adminAddr: "0.0.0.0:15000"

gateways:
  default:
    port: 3000

mcp:
  endpoints:
    # ==========================================
    # PATH 1: STRICT / WIDE (Daily -> Port 8001)
    # ==========================================
    - path: /strict/mcp
      targets:
        - name: serena-strict-host
          mcp:
            # 169.254.1.3 maps directly to host 127.0.0.1 via Podman pasta (--map-host-loopback)
            host: "http://169.254.1.3:8001/mcp"
          policies:
            requestHeaderModifier:
              set:
                # Mandatory so Serena's MCP SDK does not reject with HTTP 421
                Host: "localhost:8001"
      policies:
        mcpAuthentication:
          issuer: "https://auth.yourdomain.com/realms/mcp"
          audiences:
            - "https://serena.yourdomain.com/strict/mcp"
          jwks:
            url: "http://keycloak:8080/realms/mcp/protocol/openid-connect/certs"
          provider:
            keycloak: {}
          resourceMetadata:
            resource: "https://serena.yourdomain.com/strict/mcp"
            scopesSupported: ["mcp:strict"]
        mcpAuthorization:
          rules:
            # Require mcp:strict scope (require = AND, fail-closed)
            - require: '"mcp:strict" in jwt.scope.split(" ")'
            # Hard-block shell execution on the daily endpoint
            - require: '!has(mcp.tool) || mcp.tool.name != "execute_shell_command"'
        mcpGuardrails:
          processors:
            # Guardrail: Reject tools/call arguments attempting to read secrets
            - kind: expression
              methods:
                "tools/call": request
              condition: 'toJson(mcp.params).contains(".ssh") || toJson(mcp.params).contains(".env")'
              reject: "Blocked by guardrail: access to .ssh or .env is forbidden"

    # ==========================================
    # PATH 2: UNRESTRICTED (Break-Glass -> Port 8002)
    # ==========================================
    - path: /unrestricted/mcp
      targets:
        - name: serena-unrestricted-host
          mcp:
            host: "http://169.254.1.3:8002/mcp"
          policies:
            requestHeaderModifier:
              set:
                Host: "localhost:8002"
      policies:
        mcpAuthentication:
          issuer: "https://auth.yourdomain.com/realms/mcp"
          audiences:
            - "https://serena-unrestricted.yourdomain.com/unrestricted/mcp"
          jwks:
            url: "http://keycloak:8080/realms/mcp/protocol/openid-connect/certs"
          provider:
            keycloak: {}
          resourceMetadata:
            resource: "https://serena-unrestricted.yourdomain.com/unrestricted/mcp"
            scopesSupported: ["mcp:unrestricted"]
        mcpAuthorization:
          rules:
            # Require mcp:unrestricted scope (require = AND, fail-closed)
            - require: '"mcp:unrestricted" in jwt.scope.split(" ")'
```

### 4. Edge Podman Compose Stack (`mcp-edge/compose.yml`)

Because `agentgateway` evolves rapidly across alpha releases, pin the image explicitly to the verified multi-arch OCI digest (`1.9.0-alpha.2`) so `config.yaml` remains 100% reproducible on any new host:

```yaml title="mcp-edge/compose.yml"
services:
  agentgateway:
    # Pinned to verified multi-arch digest (agentgateway 1.9.0-alpha.2) for reproducibility
    image: ghcr.io/agentgateway/agentgateway@sha256:ff5254f103860d11fbfe2eec6da155ec08b449b18ae55ab61223104ece88e892
    container_name: agentgateway
    restart: unless-stopped
    command: ["-f", "/etc/agentgateway/config.yaml"]
    environment:
      - SESSION_KEY=${SESSION_KEY}
    volumes:
      - ./config.yaml:/etc/agentgateway/config.yaml:ro,Z
    ports:
      # Admin UI & Tool Playground restricted strictly to host localhost
      - "127.0.0.1:15000:15000"
    networks:
      - identity-net
      - mcp-edge-net

  cloudflared:
    image: cloudflare/cloudflared:latest
    container_name: cloudflared
    restart: unless-stopped
    command: tunnel --no-autoupdate run
    environment:
      - TUNNEL_TOKEN=${TUNNEL_TOKEN}
    networks:
      - identity-net
      - mcp-edge-net

networks:
  identity-net:
    external: true
  mcp-edge-net:
    name: mcp-edge-net
    driver: bridge
```

Launch Stack 2 and check the startup logs:

```bash
cd ~/app-service/web-mcp/mcp-edge
podman compose up -d --force-recreate
podman compose logs --tail=30 agentgateway
```

*(You can also validate `config.yaml` syntax anytime without restarting via `podman exec agentgateway agentgateway --validate-only -f /etc/agentgateway/config.yaml`.)*

---

## Cloudflare Tunnel Routes (3 Subdomains) & WAF Blocking `/admin`

In **Cloudflare Zero Trust Dashboard -> Networking -> Tunnels -> `<your-tunnel>` -> Routes**, publish these **3 single-level subdomains**:

| Role | Public Hostname | Service Type & Internal Target |
| :--- | :--- | :--- |
| **Auth (Keycloak)** | `auth.yourdomain.com` | `HTTP` → `keycloak:8080` |
| **MCP Strict / Wide (`agentgateway`)** | `serena.yourdomain.com` | `HTTP` → `agentgateway:3000` |
| **MCP Unrestricted (`agentgateway`)** | `serena-unrestricted.yourdomain.com` | `HTTP` → `agentgateway:3000` |

> [!TIP] Why Two Separate Single-Level Subdomains for Strict vs. Unrestricted?
> Two practical platform limits dictate this design:
> 1. **Gemini Web Hostname Deduplication:** Gemini Web deduplicates custom MCP connectors strictly by **hostname**, not path. Registering `https://serena.yourdomain.com/strict/mcp` followed by `https://serena.yourdomain.com/unrestricted/mcp` fails immediately with **`This MCP server is already connected.`**.
> 2. **Cloudflare Free Universal SSL Scope:** Free Universal SSL certificates only cover single-level wildcards (`*.yourdomain.com`). Nested subdomains like `unrestricted.serena.yourdomain.com` fail TLS unless you purchase *Advanced Certificate Manager*. Using `serena-unrestricted.yourdomain.com` stays clean and **$0**.

### Mandatory: Block Keycloak's `/admin` Panel at Cloudflare WAF

Even though `KC_HOSTNAME_ADMIN` points to `http://127.0.0.1:8010`, add an explicit edge block so `/admin` can never be probed from the public internet.

Open **Cloudflare Dashboard -> Domains -> `yourdomain.com` -> Security -> Security rules -> Custom rules -> Create rule**:

- **Match:** `Hostname` *equals* `auth.yourdomain.com` **AND** `URI Path` *starts with* `/admin`
- **Action:** `Block`

---

## End-to-End Edge Gateway & WAF Verification

Run these checks from your terminal before proceeding to Part 4:

```bash title="Verify WAF & OAuth 2.1 RFC 9728 Discovery Endpoints"
# 1. Public access to Keycloak /admin must return 403 from Cloudflare WAF
curl -sS -o /dev/null -w "WAF /admin: %{http_code}\n" https://auth.yourdomain.com/admin/

# 2. Unauthenticated MCP calls must return 401 + WWW-Authenticate (RFC 9728)
curl -i -X POST https://serena.yourdomain.com/strict/mcp
curl -i -X POST https://serena-unrestricted.yourdomain.com/unrestricted/mcp

# 3. Protected Resource & Authorization Server metadata must return 200 OK
curl -s https://serena.yourdomain.com/.well-known/oauth-protected-resource/strict/mcp
curl -s https://serena.yourdomain.com/.well-known/oauth-authorization-server/strict/mcp
```

Verify every check passes:

- `https://auth.yourdomain.com/admin/` returns **`403`** from Cloudflare WAF.
- Unauthenticated `POST /strict/mcp` (`serena.`) and `POST /unrestricted/mcp` (`serena-unrestricted.`) return **`HTTP/2 401`** carrying `www-authenticate: Bearer resource_metadata="https://<subdomain>/.well-known/oauth-protected-resource/..."`.
- Both `/.well-known/oauth-protected-resource/...` and `/.well-known/oauth-authorization-server/...` return valid JSON with **`200 OK`**.
- **Agentgateway Admin UI** opens locally at `http://127.0.0.1:15000/`.

---

Layer A (Keycloak + `agentgateway`), Layer B (Cloudflare Tunnel + WAF), and Rootless Podman host-loopback routing (`169.254.1.3` → `127.0.0.1`) are now live and verified. Continue to **[Part 4: 3-Mode Bubblewrap Sandbox, Gemini Web Integration & Day-2 Runbook](/en/blog/serena-mcp-bwrap-sandbox-gemini-integration-day2-runbook/)** to confine Serena with `bwrap`, pair Gemini Web (plus secondary accounts and other Web AI clients), and bookmark your daily operations and troubleshooting handbook.
