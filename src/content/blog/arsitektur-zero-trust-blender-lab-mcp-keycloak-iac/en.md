---
title: "Zero-Trust Blender Lab MCP: 3-Layer Design, Tool Audit & Keycloak"
seoTitle: "Official Blender MCP #2: Zero-Trust & Keycloak"
description: "Official track #2 of Blender MCP: 3-layer Zero-Trust design, 26-tool audit, OAuth 2.1 RFC 9728 diagrams, and Keycloak 26.1 IaC + live sync without MFA reset."
pubDate: 2026-12-31T07:40:00Z
lang: "en"
slug: "zero-trust-blender-lab-mcp-architecture-keycloak-iac"
tags: ["mcp", "blender", "3d", "security", "zero-trust", "keycloak", "oauth", "podman", "linux"]
series: "Blender MCP on Linux"
seriesGroup: "Official (Blender Lab)"
seriesOrder: 2
draft: false
---

In [Part 1: Official Blender Lab MCP on Linux](/en/blog/official-blender-lab-mcp-linux-opencode-gemini/), we connected **Official Blender Lab MCP (`blender_mcp`)** to local CLI clients (`OpenCode CLI` and `Antigravity CLI`) as well as **Gemini Web** over native Streamable HTTP and Cloudflare Tunnel. That baseline remote path carried a serious trade-off: `cloudflared` ran with `network_mode: host` and exposed the MCP server directly without authentication ("naked MCP").

Once a public HTTPS endpoint can invoke `execute_blender_code`—which executes arbitrary Python (`bpy`) inside your active Blender workstation session—relying on subdomain obscurity and manual tunnel shutdowns is no longer acceptable.

Starting in this post, we upgrade Official Blender Lab MCP to a **Zero-Trust architecture** at **$0 extra cost** and **0 additional containers** by reusing the **Central Zero-Trust MCP Hub** (`identity/` + `mcp-edge/` + Rootless Podman `pasta` loopback) built in our **Serena MCP: Local to Zero-Trust** series ([Part 2](/en/blog/zero-trust-serena-mcp-architecture-keycloak-iac/), [Part 3](/en/blog/serena-mcp-edge-gateway-agentgateway-cloudflare-podman-loopback/), and [Part 4](/en/blog/serena-mcp-bwrap-sandbox-gemini-integration-day2-runbook/)):

- **[Official #1](/en/blog/official-blender-lab-mcp-linux-opencode-gemini/):** Installing the official Blender Lab add-on, `uv`, local `stdio` clients (`OpenCode` & `Antigravity CLI`), and baseline Streamable HTTP.
- **Official #2 (This article):** 3-layer Zero-Trust defense model (*first principles*), architecture & OAuth 2.1 RFC 9728 diagrams, 26-tool security audit, port/subdomain allocation, and **Layer A (Part 1): Keycloak 26.1 IaC + live sync without resetting MFA**.
- **[Official #3](/en/blog/blender-lab-mcp-edge-gateway-agentgateway-guardrails-cloudflare/):** **Layer A (Part 2) & Layer B** — Solo.io `agentgateway` v1.9, 2-layer `mcpGuardrails`, Cloudflare Tunnel routing & retiring the legacy setup, optional *Read-Only* path, and 8-point edge verification.
- **[Official #4](/en/blog/blender-mcp-web-wrapper-gemini-integration-layer-c-day2-runbook/):** **Host Unit & Day-2 Operations** — `~/.local/bin/blender-mcp-web` wrapper, Gemini Web integration + live guardrail penetration testing, **Layer C (Deferred Option — Flatpak/bwrap/VM)**, Day-2 runbook, and an 18-issue real-world troubleshooting matrix.
- *(Separate track)* **[Community #1](/en/blog/community-blender-mcp-linux-opencode-gemini/):** Community `mcp-for-blender` guide for Blender 3.x–5.3+.

> [!NOTE] Zero-Trust Hub Prerequisites
> This guide assumes **Stack 1 (`identity/` — Keycloak 26.1 + PostgreSQL)**, **Stack 2 (`mcp-edge/` — Solo.io `agentgateway` `1.9.0-alpha.2` + `cloudflared`)**, and **`~/.config/containers/containers.conf`** (`pasta --map-host-loopback 169.254.1.3`) are already running from the Serena MCP series. If you are building from scratch, complete [Serena MCP Part 2](/en/blog/zero-trust-serena-mcp-architecture-keycloak-iac/) and [Part 3](/en/blog/serena-mcp-edge-gateway-agentgateway-cloudflare-podman-loopback/) first.

---

## Decision Summary & 3-Layer Security Map (First Principles)

From first principles, hardening a remote MCP server spans three independent defense layers. However, there is a **fundamental difference in where code executes** between Serena MCP and Official Blender Lab MCP:

- **Serena MCP (1-Process Model):** The `serena` process acts as both the MCP server *and* the file/shell executor. Wrapping `serena` in `bwrap` immediately confines prompt injection impact.
- **Official Blender Lab MCP (2-Process Split Model):**
  1. **`blender-mcp` (Python MCP Server Process):** Accepts Streamable HTTP on `127.0.0.1:8003` (root path `/`), then forwards commands over a local TCP socket (`127.0.0.1:9876`) to the add-on inside Blender GUI.
  2. **Blender 5.1+ GUI (`bpy` Executor Process):** When an AI invokes `execute_blender_code`, Python executes **inside the Blender GUI process memory**, not inside `blender-mcp`. *(Only the 6 `*_for_cli` tools spawn `blender --background` directly from `blender-mcp`.)*

Consequently:
- **Layers A and B are ~95–100% reusable directly from the Serena Hub** with zero extra containers.
- **Layer C (OS sandboxing of the Blender GUI process) is intentionally deferred** to avoid brittle manual `bwrap` mounts for Wayland/X11, `/dev/dri`, NVIDIA/CUDA/OptiX, and PipeWire. Residual risk is mitigated through **hard-blocking all 6 `*_for_cli` tools**, **2-layer `mcpGuardrails`**, **kernel loopback isolation (`127.0.0.1`)**, and **on-demand execution**.

| Layer | Security Question | Status | Active Components | Delta from Serena Hub |
| :--- | :--- | :--- | :--- | :--- |
| **Layer A: Authentication, Authorization & Guardrails** | *"Who can enter, which tools are permitted, and which dangerous arguments must be rejected?"* | **Fully Active** | Keycloak 26.1 (OAuth 2.1 + PKCE `S256` + MFA TOTP + Audience Isolation) + Solo.io `agentgateway` v1.9 (fail-closed `require:` + 2-layer `mcpGuardrails`) | Add `mcp:blender` scope, `mcp-blender-client`, `/blender/mcp` endpoint (root `/` upstream), block `*_for_cli`, and add host-secret + OS/shell/network guardrails. |
| **Layer B: Transport & Network Isolation** | *"What pipe carries traffic and are any ports leaking onto LAN/Wi-Fi?"* | **Active (Minimal)** | Cloudflare Tunnel (`cloudflared` in `mcp-edge-net`, **no** `network_mode: host`) + WAF `/admin` block + `pasta --map-host-loopback 169.254.1.3` | Add 1 single-level subdomain route (`blender.yourdomain.com` → `agentgateway:3000`); retire legacy `network_mode: host` `cloudflared` & naked `blender-mcp.` route. |
| **Layer C: OS Isolation (Blender Process Sandbox)** | *"If Python bypasses guardrails inside a valid session, how far can it reach?"* | **Deferred Option** | Blender 5.1+ Native + `blender-mcp-web` wrapper (`127.0.0.1:8003`, optional `--ttl`) | No GUI sandbox yet. Complete upgrade playbooks (Hardened Flatpak / `bwrap` / VM) are covered in [Official #4](/en/blog/blender-mcp-web-wrapper-gemini-integration-layer-c-day2-runbook/). |

---

## System Architecture & Complete Diagrams

### 1. Central Zero-Trust MCP Hub Topology (Serena + Blender Side-by-Side)

```mermaid
flowchart TD
    subgraph Cloud["Cloud & Edge (Layer B)"]
        GW["Gemini Web / AI Web Client<br/>(Custom Connectors OAuth 2.1)"]
        CF["Cloudflare Edge + WAF<br/>(Block auth.yourdomain.com/admin* -> 403)"]
    end

    subgraph Stack2["Stack 2: mcp-edge (Rootless Podman - Stateless)"]
        CFD["cloudflared<br/>(Bridge: mcp-edge-net & identity-net;<br/>NO network_mode: host)"]
        AGW["Solo.io agentgateway v1.9.0-alpha.2 (Rust)<br/>Internal Port 3000 | Admin 127.0.0.1:15000<br/>JWT + aud + CEL require + mcpGuardrails"]
    end

    subgraph Stack1["Stack 1: identity (Podman - Persistent)"]
        KC["Keycloak 26.1 (Realm: mcp)<br/>MFA TOTP + PKCE S256<br/>Admin only on 127.0.0.1:8010/admin"]
        PG[("PostgreSQL 16<br/>Volume: identity_kc_pg_data")]
    end

    subgraph Host["Linux Host - Loopback-Only 127.0.0.1"]
        PASTA["Podman pasta Loopback Mapping<br/>169.254.1.3 -> 127.0.0.1 Host<br/>(0% LAN/Wi-Fi exposure, zero firewalld)"]

        subgraph SerenaGroup["Serena MCP (Existing)"]
            SRN1["bwrap --strict/--wide<br/>127.0.0.1:8001 (/mcp)"]
            SRN2["bwrap --unrestricted (TTL 30m)<br/>127.0.0.1:8002 (/mcp)"]
        end

        subgraph BlenderGroup["Official Blender Lab MCP (New)"]
            BMCP["blender-mcp-web (Default Unlimited; Optional --ttl)<br/>uv run blender-mcp --transport http<br/>Bind: 127.0.0.1:8003 (Root Path /)"]
            BGUI["Blender 5.1+ GUI (Native Binary)<br/>Official Add-on Socket: 127.0.0.1:9876<br/>[Layer C: Deferred]"]
        end
    end

    GW -->|"HTTPS"| CF
    CF -->|"auth.yourdomain.com"| CFD
    CF -->|"serena. / serena-unrestricted."| CFD
    CF -->|"blender.yourdomain.com"| CFD

    CFD -->|"Only /realms/* (No /admin)"| KC
    KC --> PG
    CFD -->|"Route /strict/mcp, /unrestricted/mcp,<br/>/blender/mcp & /.well-known/*"| AGW
    AGW -.->|"Fetch JWKS (Internal identity-net)"| KC

    AGW -->|"169.254.1.3:8001/mcp<br/>Host: localhost:8001"| PASTA
    AGW -->|"169.254.1.3:8002/mcp<br/>Host: localhost:8002"| PASTA
    AGW -->|"169.254.1.3:8003/<br/>Host: localhost:8003"| PASTA

    PASTA --> SRN1
    PASTA --> SRN2
    PASTA --> BMCP
    BMCP -->|"Local TCP Socket (JSON + NUL)<br/>Base64 screenshots via socket"| BGUI
```

### 2. OAuth 2.1 (RFC 9728) Authentication, Scope & Guardrails Sequence

```mermaid
sequenceDiagram
    autonumber
    participant AI as Gemini Web (Custom Connector)
    participant AGW as Solo.io agentgateway
    participant KC as Keycloak 26.1 (Realm: mcp + MFA)
    participant BMCP as blender-mcp (127.0.0.1:8003 /)
    participant BLD as Blender 5.1+ GUI (127.0.0.1:9876)

    AI->>AGW: POST https://blender.yourdomain.com/blender/mcp (No Token)
    AGW-->>AI: HTTP 401 Unauthorized + WWW-Authenticate (RFC 9728)
    AI->>AGW: GET /.well-known/oauth-protected-resource/blender/mcp
    AGW-->>AI: Metadata (resource: .../blender/mcp, scopes_supported: ["mcp:blender"])
    AI->>AGW: GET /.well-known/oauth-authorization-server/blender/mcp
    AGW-->>AI: OIDC Discovery (proxied from Keycloak)
    AI->>KC: OAuth 2.1 Authorization Code + PKCE S256 (mcp-blender-client + secret)
    Note over AI,KC: User logs into realm mcp + MFA TOTP (or refreshes via offline_access)
    KC-->>AI: JWT (sub, iss, aud="https://blender.yourdomain.com/blender/mcp", scope="mcp:blender offline_access")

    AI->>AGW: POST /blender/mcp (Bearer JWT + tools/call)
    AGW->>AGW: 1. Verify JWT (internal JWKS, iss, exact aud)<br/>2. Evaluate mcpAuthorization (require: scope & block *_for_cli)<br/>3. Evaluate 2-layer mcpGuardrails (toJson(mcp.params))

    alt Wrong audience / *_for_cli tool / detected .ssh, .env, subprocess
        AGW-->>AI: HTTP 401/403 or JSON-RPC Reject ("Blocked by guardrail: ...")
        Note over BMCP,BLD: Request NEVER reaches blender-mcp or Blender GUI
    else Passes all Layer A checks
        AGW->>BMCP: Forward Streamable HTTP -> 169.254.1.3:8003/ (Host: localhost:8003)
        BMCP->>BLD: Relay command over Local TCP Socket 127.0.0.1:9876
        BLD-->>BMCP: Inspection result / bpy execution / base64 PNG screenshot
        BMCP-->>AGW: JSON-RPC / SSE Response
        AGW-->>AI: Stream Response
    end
```

### 3. Execution Boundary Comparison: Serena MCP vs. Official Blender Lab MCP

```mermaid
flowchart LR
    subgraph Serena["1-Process Model: Serena MCP"]
        direction TB
        S_REQ["Request Passes Layer A"] --> S_BWRAP["bwrap Sandbox (--strict / --wide)"]
        subgraph S_BWRAP["bwrap Sandbox (--strict / --wide)"]
            S_PROC["serena Process<br/>(MCP Server = File & Shell Executor)"]
        end
        S_PROC -.->|"Blocked by Kernel Namespace"| S_HOST["~/.ssh, ~/app-service, Host OS"]
    end

    subgraph Blender["2-Process Model: Official Blender Lab MCP"]
        direction TB
        B_REQ["Request Passes Layer A"] --> B_MCP["Process 1: blender-mcp (Python)<br/>(HTTP <-> TCP Socket Bridge)"]
        B_MCP -->|"1. execute_blender_code<br/>via Socket :9876"| B_GUI["Process 2: Blender 5.1+ GUI<br/>(Actual bpy & Python Executor)"]
        B_MCP -.->|"2. *_for_cli (BLOCKED at Layer A)"| B_CLI["blender --background"]
        B_GUI -->|"Full host user privileges<br/>(while Layer C is deferred)"| B_HOST["Host Filesystem (Mitigated: Guardrails + On-Demand + Manual Approval)"]
    end
```

---

## Security Audit of All 26 Official Blender Lab MCP Tools

Auditing the official `lab/blender_mcp` source (`blmcp/tools/`) directly maps all **26 tools** for our fail-closed `agentgateway` policies:

| # | Official Tool Name | Category | Execution Target | Risk | Default (`/blender/mcp`) | Optional RO (`/blender-ro/mcp`) |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `execute_blender_code` | Arbitrary Python Execution | Blender GUI (`:9876`) | **Critical** | **Allowed + Guardrails** *(core modeling)* | **Blocked** |
| 2 | `execute_blender_code_for_cli` | Headless Python Execution | `blender --background` | **Critical** | **Blocked** (`!endsWith("_for_cli")`) | **Blocked** |
| 3 | `render_viewport_to_path` | Render & Write to Disk | Blender GUI (`:9876`) | **High** | **Allowed + Guardrails** *(optional block)* | **Blocked** |
| 4 | `render_thumbnail_to_path` | Render & Write to Disk | Blender GUI (`:9876`) | **High** | **Allowed + Guardrails** *(optional block)* | **Blocked** |
| 5 | `get_blendfile_summary_datablocks_for_cli` | Open Arbitrary `.blend` | `blender --background` | **Med-High** | **Blocked** | **Blocked** |
| 6 | `get_blendfile_summary_missing_files_for_cli` | Open Arbitrary `.blend` | `blender --background` | **Med-High** | **Blocked** | **Blocked** |
| 7 | `get_blendfile_summary_of_linked_libraries_for_cli` | Open Arbitrary `.blend` | `blender --background` | **Med-High** | **Blocked** | **Blocked** |
| 8 | `get_blendfile_summary_path_info_for_cli` | Open Arbitrary `.blend` | `blender --background` | **Med-High** | **Blocked** | **Blocked** |
| 9 | `get_blendfile_summary_usage_guess_for_cli` | Open Arbitrary `.blend` | `blender --background` | **Med-High** | **Blocked** | **Blocked** |
| 10 | `jump_to_tab_by_name` | Workspace UI Navigation | Blender GUI (`:9876`) | Low | **Allowed** | **Blocked** *(strict RO)* |
| 11 | `jump_to_tab_by_space_type` | Tab Navigation / Split | Blender GUI (`:9876`) | Low | **Allowed** | **Blocked** *(strict RO)* |
| 12 | `jump_to_view3d_object_by_name` | Focus Object / Unhide | Blender GUI (`:9876`) | Low | **Allowed** | **Blocked** *(strict RO)* |
| 13 | `jump_to_view3d_object_data_by_name` | Focus Data / Unhide | Blender GUI (`:9876`) | Low | **Allowed** | **Blocked** *(strict RO)* |
| 14 | `get_objects_summary` | Scene Hierarchy Inspection | Blender GUI (`:9876`) | Very Low | **Allowed** | **Allowed** |
| 15 | `get_object_detail_summary` | Object Detail Inspection | Blender GUI (`:9876`) | Very Low | **Allowed** | **Allowed** |
| 16 | `get_blendfile_summary_datablocks` | Active Datablocks Audit | Blender GUI (`:9876`) | Very Low | **Allowed** | **Allowed** |
| 17 | `get_blendfile_summary_missing_files` | Missing Files Audit | Blender GUI (`:9876`) | Very Low | **Allowed** | **Allowed** |
| 18 | `get_blendfile_summary_of_linked_libraries` | Linked Libraries Audit | Blender GUI (`:9876`) | Very Low | **Allowed** | **Allowed** |
| 19 | `get_blendfile_summary_path_info` | Active `.blend` Path Info | Blender GUI (`:9876`) | Very Low | **Allowed** | **Allowed** |
| 20 | `get_blendfile_summary_usage_guess` | File Usage Analysis | Blender GUI (`:9876`) | Very Low | **Allowed** | **Allowed** |
| 21 | `get_screenshot_of_area_as_image` | Area Screenshot (base64 PNG) | Blender GUI (`:9876`) | Very Low | **Allowed** | **Allowed** |
| 22 | `get_screenshot_of_window_as_image` | Window Screenshot (base64 PNG) | Blender GUI (`:9876`) | Very Low | **Allowed** | **Allowed** |
| 23 | `get_screenshot_of_window_as_json` | Window Layout (JSON) | Blender GUI (`:9876`) | Very Low | **Allowed** | **Allowed** |
| 24 | `get_python_api_docs` | Read Python API Docs | `blender-mcp` Process | None | **Allowed** | **Allowed** |
| 25 | `search_api_docs` | Search Python API Docs | `blender-mcp` Process | None | **Allowed** | **Allowed** |
| 26 | `search_manual_docs` | Search User Manual | `blender-mcp` Process | None | **Allowed** | **Allowed** |

> [!IMPORTANT] Why Block All 6 `*_for_cli` Tools by Default?
> 1. Every `*_for_cli` tool accepts an arbitrary `.blend` path on disk and spawns `blender --background <blend_file>`.
> 2. That expands the attack surface to filesystem enumeration outside the open project, embedded script execution if *Auto Run Python Scripts* is enabled, and headless actions invisible in your viewport.
> 3. For interactive sessions with Blender open, the remaining 20 tools cover 100% of modeling, shader, inspection, screenshot, and documentation needs.

---

## Port Allocation, Subdomains & Prerequisites

### 1. Host Loopback Port Map (Conflict-Free)

| Host Bind Address | Service | Forwarded by `agentgateway` via `pasta` | LAN/Wi-Fi Exposure |
| :--- | :--- | :--- | :--- |
| `127.0.0.1:8001` | Serena MCP (`--strict` / `--wide`) | `http://169.254.1.3:8001/mcp` | `0%` (Loopback-only) |
| `127.0.0.1:8002` | Serena MCP (`--unrestricted`) | `http://169.254.1.3:8002/mcp` | `0%` (Loopback-only) |
| **`127.0.0.1:8003`** | **Official Blender Lab MCP (`blender-mcp-web`)** | **`http://169.254.1.3:8003/`** *(Root `/`)* | **`0%` (Loopback-only)** |
| `127.0.0.1:9876` | Blender 5.1+ Official Add-on Socket | Indirect *(via `blender-mcp` only)* | `0%` (Loopback-only) |
| `127.0.0.1:8010` | Keycloak Admin Console (`/admin`) | Local only | `0%` (Loopback-only) |
| `127.0.0.1:15000` | `agentgateway` Admin UI | Local only | `0%` (Loopback-only) |

Port **`8003`** replaces the default `8000` to avoid colliding with local dev servers (`python -m http.server`, FastAPI, Astro) while staying sequenced cleanly after Serena (`8001`, `8002`).

### 2. Cloudflare Subdomain Map (Single-Level Required)

| Subdomain | Cloudflare Tunnel Target | Purpose |
| :--- | :--- | :--- |
| `auth.yourdomain.com` | `HTTP` → `keycloak:8080` | OAuth 2.1 + MFA Login (WAF blocks `/admin*`) |
| `serena.yourdomain.com` | `HTTP` → `agentgateway:3000` | Serena Strict / Wide (`/strict/mcp`) |
| `serena-unrestricted.yourdomain.com` | `HTTP` → `agentgateway:3000` | Serena Unrestricted (`/unrestricted/mcp`) |
| **`blender.yourdomain.com`** | **`HTTP` → `agentgateway:3000`** | **Official Blender Lab MCP (`/blender/mcp`)** |
| *(Optional)* `blender-ro.yourdomain.com` | `HTTP` → `agentgateway:3000` | Blender Lab Read-Only (`/blender-ro/mcp`) — [Official #3](/en/blog/blender-lab-mcp-edge-gateway-agentgateway-guardrails-cloudflare/) |

### 3. Quick Prerequisites

1. **Stack 1 (`~/app-service/web-mcp/identity`) & Stack 2 (`~/app-service/web-mcp/mcp-edge`)** are running *(adjust paths if stored under `~/Documents/app-service/web-mcp/`)*.
2. **Active `pasta` mapping:** `ps -ef | grep "[p]asta"` shows `--map-host-loopback 169.254.1.3`.
3. **Blender 5.1+ Native** installed with the official Blender Lab add-on enabled, **Edit > Preferences > System > Network > Allow Online Access** checked, and **Edit > Preferences > Save & Load > Auto Run Python Scripts** **unchecked**.
4. **Cloned `blender_mcp` repo** verified cleanly *(note that `pyproject.toml` lives inside `mcp/`)*:
   ```bash
   uv --directory "$HOME/Documents/GitHub/blender_mcp/mcp" run blender-mcp --help
   ```
5. **(GNOME Wayland)** Raise the hang-detection timeout from 5 s to 30 s so shader compilation does not trigger *"Blender Is Not Responding"*:
   ```bash
   gsettings set org.gnome.mutter check-alive-timeout 30000
   ```

---

## Layer A (Part 1): Keycloak 26.1 — IaC & Live Sync Without Resetting MFA

> [!WARNING] Critical `--import-realm` Caveat (`IGNORE_EXISTING`)
> Because the `mcp` realm already exists inside PostgreSQL volume **`identity_kc_pg_data`** (storing your MFA TOTP secret and Serena clients):
> 1. **NEVER** run `podman compose down -v` in `identity/` (that wipes your database, MFA TOTP, and all clients).
> 2. Editing `realm-mcp.template.json` alone **does not update the running Keycloak instance**.
> 3. Follow **both steps in order**: update the IaC files so rebuilds stay 100% reproducible, then sync live to Keycloak via `kcadm.sh`.

### Step 1 — Update IaC Files (`identity/`)

#### 1. Generate a Dedicated Blender Client Secret in `identity/.env`

Create a fresh secret separate from Serena (`openssl rand -hex 32`) and append it to `identity/.env`:

```dotenv title="Append to ~/app-service/web-mcp/identity/.env"
# Dedicated Client Secret for Official Blender Lab MCP
MCP_BLENDER_CLIENT_SECRET=<generate-with-openssl-rand-hex-32>
```

#### 2. Add `mcp:blender` Scope & `mcp-blender-client` to `identity/realm-mcp.template.json`

**(a) Inside `"clientScopes": [...]`**, append after `mcp:unrestricted`:

```json title="Append to clientScopes in identity/realm-mcp.template.json"
    {
      "name": "mcp:blender",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "true"
      },
      "protocolMappers": [
        {
          "name": "mcp-blender-audience",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-audience-mapper",
          "consentRequired": false,
          "config": {
            "included.custom.audience": "https://blender.yourdomain.com/blender/mcp",
            "access.token.claim": "true",
            "id.token.claim": "false"
          }
        }
      ]
    }
```

**(b) Inside `"clients": [...]`**, append after `mcp-unrestricted-client`:

```json title="Append to clients in identity/realm-mcp.template.json"
    {
      "clientId": "mcp-blender-client",
      "name": "MCP Blender Lab Client",
      "enabled": true,
      "protocol": "openid-connect",
      "publicClient": false,
      "secret": "${MCP_BLENDER_CLIENT_SECRET}",
      "fullScopeAllowed": false,
      "standardFlowEnabled": true,
      "directAccessGrantsEnabled": false,
      "implicitFlowEnabled": false,
      "serviceAccountsEnabled": false,
      "redirectUris": [
        "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<blender-subdomain-hash>"
      ],
      "webOrigins": [],
      "attributes": {
        "access.token.lifespan": "1800",
        "pkce.code.challenge.method": "S256"
      },
      "defaultClientScopes": [
        "web-origins",
        "acr",
        "profile",
        "roles",
        "basic",
        "email",
        "mcp:blender"
      ],
      "optionalClientScopes": [
        "offline_access"
      ]
    }
```

> [!NOTE] Token Isolation & Keycloak 26.1 Requirements
> - `"fullScopeAllowed": false` and keeping `mcp:blender` out of realm-level `defaultDefaultClientScopes` guarantee a Serena token can never call `/blender/mcp` and vice versa.
> - All six built-in scopes (`web-origins`, `acr`, `profile`, `roles`, `basic`, `email`) must stay in `defaultClientScopes` so `sub` claims remain present.
> - `offline_access` must be in `optionalClientScopes` (and assigned to your user's `realmRoles`) so Gemini Web does not reject linking with `Invalid scopes: mcp:blender offline_access`.

#### 3. REQUIRED: Whitelist `${MCP_BLENDER_CLIENT_SECRET}` in `identity/render-realm.sh`

Because `render-realm.sh` explicitly whitelists variables passed to `envsubst`, add `${MCP_BLENDER_CLIENT_SECRET}`:

```bash title="envsubst line in identity/render-realm.sh"
envsubst '${MCP_STRICT_CLIENT_SECRET} ${MCP_UNRESTRICTED_CLIENT_SECRET} ${MCP_BLENDER_CLIENT_SECRET} ${MCP_USERNAME} ${MCP_USER_EMAIL} ${MCP_USER_FIRST_NAME} ${MCP_USER_LAST_NAME} ${MCP_USER_PASSWORD}' \
  < realm-mcp.template.json > import/realm-mcp.json
```

Render and confirm full expansion:

```bash
cd ~/app-service/web-mcp/identity
./render-realm.sh
grep -n 'MCP_BLENDER_CLIENT_SECRET' import/realm-mcp.json || echo "OK: variable expanded!"
```

### Step 2 — Live Sync to Running Keycloak

#### Method A (Recommended — Automated via `kcadm.sh`, Pure POSIX `sh`)

> [!IMPORTANT] Two Real-World Quirks in `quay.io/keycloak/keycloak:26.1`
> 1. **No `awk` Binary:** The official Keycloak 26.1 UBI micro image omits `awk` (`sh: awk: command not found`). The script below uses pure POSIX `sh` (`while IFS=, read -r`).
> 2. **`--fields` Strips Nested `attributes`:** Running `kcadm.sh get ... --fields ...,attributes` outputs `"attributes": {}` even when PKCE `S256` and TTL `1800` are saved. The final verification invokes `kcadm.sh get clients/$ID -r mcp` **without** `--fields`.
> 3. **Secret Hygiene:** Passing `-e MCP_BLENDER_CLIENT_SECRET` (without `=value`) forwards the exported variable from `source .env` without exposing the secret in `ps aux`.

```bash title="Idempotent Live Keycloak Sync via kcadm.sh (No MFA Reset)"
cd ~/app-service/web-mcp/identity
set -a && source .env && set +a

BLENDER_DOMAIN="blender.yourdomain.com"
export BLENDER_RESOURCE_URL="https://${BLENDER_DOMAIN}/blender/mcp"

podman exec -i \
  -e MCP_BLENDER_CLIENT_SECRET \
  -e BLENDER_RESOURCE_URL \
  keycloak sh -e <<'SH'
KCADM="/opt/keycloak/bin/kcadm.sh"

# 1. Authenticate admin against master realm (container-local loopback)
$KCADM config credentials \
  --server http://127.0.0.1:8080 \
  --realm master \
  --user "$KC_BOOTSTRAP_ADMIN_USERNAME" \
  --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" >/dev/null

# Pure POSIX sh helper (zero awk) to resolve mcp:blender scope UUID
find_scope_id() {
  $KCADM get client-scopes -r mcp --fields id,name --format csv --noquotes | while IFS=, read -r id name; do
    if [ "$name" = "mcp:blender" ]; then
      printf '%s\n' "$id"
      break
    fi
  done
}

# 2. Create "mcp:blender" client scope if absent
SCOPE_ID=$(find_scope_id)
if [ -z "$SCOPE_ID" ]; then
  $KCADM create client-scopes -r mcp \
    -s name=mcp:blender \
    -s protocol=openid-connect \
    -s 'attributes."include.in.token.scope"=true'
  SCOPE_ID=$(find_scope_id)
  echo "Created client scope mcp:blender (ID: $SCOPE_ID)"
else
  echo "Client scope mcp:blender already exists (ID: $SCOPE_ID)"
fi

# 3. Attach RFC 8707 Audience Mapper to mcp:blender
MAPPER_EXISTS=""
for m in $($KCADM get "client-scopes/$SCOPE_ID/protocol-mappers/models" -r mcp --fields name --format csv --noquotes); do
  if [ "$m" = "mcp-blender-audience" ]; then
    MAPPER_EXISTS="$m"
    break
  fi
done

if [ -z "$MAPPER_EXISTS" ]; then
  $KCADM create "client-scopes/$SCOPE_ID/protocol-mappers/models" -r mcp \
    -s name=mcp-blender-audience \
    -s protocol=openid-connect \
    -s protocolMapper=oidc-audience-mapper \
    -s consentRequired=false \
    -s "config.\"included.custom.audience\"=${BLENDER_RESOURCE_URL}" \
    -s 'config."access.token.claim"=true' \
    -s 'config."id.token.claim"=false'
  echo "Created protocol mapper mcp-blender-audience -> ${BLENDER_RESOURCE_URL}"
else
  echo "Protocol mapper mcp-blender-audience already exists"
fi

# 4. Create "mcp-blender-client" (redirectUris populated during Gemini Web linking in Official #4)
CLIENT_ID_UUID=$($KCADM get clients -r mcp -q clientId=mcp-blender-client --fields id --format csv --noquotes)
if [ -z "$CLIENT_ID_UUID" ]; then
  cat <<JSON | $KCADM create clients -r mcp -f -
{
  "clientId": "mcp-blender-client",
  "name": "MCP Blender Lab Client",
  "enabled": true,
  "protocol": "openid-connect",
  "publicClient": false,
  "secret": "${MCP_BLENDER_CLIENT_SECRET}",
  "fullScopeAllowed": false,
  "standardFlowEnabled": true,
  "directAccessGrantsEnabled": false,
  "implicitFlowEnabled": false,
  "serviceAccountsEnabled": false,
  "redirectUris": [],
  "webOrigins": [],
  "attributes": {
    "access.token.lifespan": "1800",
    "pkce.code.challenge.method": "S256"
  },
  "defaultClientScopes": [
    "web-origins",
    "acr",
    "profile",
    "roles",
    "basic",
    "email",
    "mcp:blender"
  ],
  "optionalClientScopes": [
    "offline_access"
  ]
}
JSON
  CLIENT_ID_UUID=$($KCADM get clients -r mcp -q clientId=mcp-blender-client --fields id --format csv --noquotes)
  echo "Created client mcp-blender-client (UUID: $CLIENT_ID_UUID)"
else
  echo "Client mcp-blender-client already exists (UUID: $CLIENT_ID_UUID)"
fi

# 5. Inspect full client JSON (omit --fields so attributes map renders completely)
$KCADM get "clients/$CLIENT_ID_UUID" -r mcp
SH
```

Confirm the JSON prints `"fullScopeAllowed": false`, `"pkce.code.challenge.method": "S256"`, `"access.token.lifespan": "1800"`, all 6 built-in scopes + `mcp:blender` under `defaultClientScopes` (with zero Serena scopes), and `offline_access` under `optionalClientScopes`.

#### Method B (Manual Alternative via Keycloak Admin Console UI)

1. Open `http://127.0.0.1:8010/admin` → log in to `master` as `admin` → switch top-left realm dropdown to **`mcp`**.
2. **Client scopes → Create client scope:** Name `mcp:blender`, Type **`None`** *(not Default)*, Protocol `OpenID Connect`, Include in token scope `ON` → **Save** → **Mappers** tab → **Audience** (`mcp-blender-audience`, Included Custom Audience `https://blender.yourdomain.com/blender/mcp`, Access token `ON`, ID token `OFF`).
3. **Clients → Create client:** Client ID `mcp-blender-client`, Client authentication `ON`, enable **Standard flow** only → set secret from `.env` → **Advanced** tab (`PKCE: S256`, `Access Token Lifespan: 30 Minutes`) → **Client scopes** tab (`Full scope allowed: OFF`, add `mcp:blender` as Default, verify 6 built-in scopes Default & `offline_access` Optional).

---

## What's Next

Your identity foundation (`mcp:blender`, Audience Mapper, and `mcp-blender-client`) is now active live in Keycloak and synced in IaC without touching MFA or your Serena clients.

In **[Official #3: Blender Lab MCP Edge Gateway — Solo.io `agentgateway`, Guardrails & Cloudflare](/en/blog/blender-lab-mcp-edge-gateway-agentgateway-guardrails-cloudflare/)**, we wire up `/blender/mcp` with 2-layer `mcpGuardrails`, retire the legacy `cloudflared` setup, introduce an optional *Read-Only* path, and verify the entire edge pipeline end-to-end.
