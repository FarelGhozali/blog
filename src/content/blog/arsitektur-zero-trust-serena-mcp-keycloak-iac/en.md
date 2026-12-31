---
title: "Zero-Trust Serena MCP: 3-Layer Architecture & Declarative Keycloak 26.1 IaC"
seoTitle: "Serena MCP Part 2: Zero-Trust Architecture & Keycloak"
description: "Part 2 of Serena MCP: 3-layer Zero-Trust defense model, OAuth 2.1 RFC 9728 diagrams, replication checklist, and declarative Keycloak 26.1 + PostgreSQL IaC."
pubDate: 2026-12-31
lang: "en"
slug: "zero-trust-serena-mcp-architecture-keycloak-iac"
tags: ["mcp", "serena", "security", "zero-trust", "keycloak", "oauth", "podman", "linux", "fedora"]
series: "Serena MCP: Local to Zero-Trust"
seriesOrder: 2
draft: false
---

In [Part 1: Connect Web AI to Local Codebase via Serena MCP](/en/blog/connect-web-ai-local-codebase-serena-mcp/), we set up the local foundation (`uv`, LSPs, `.serena/` project init) and bridged Gemini Web, ChatGPT Web, and Claude Web directly to a local workstation using *Streamable HTTP* and Cloudflare Tunnel at zero API cost. That baseline architecture, however, carried one glaring trade-off: the MCP endpoint was exposed unauthenticated ("naked MCP"), relying purely on subdomain obscurity and manual session teardown.

Once an MCP server can read and modify files or invoke shell commands on your workstation, two real threats cannot be mitigated by an obscure URL alone:

1. **Unauthenticated Access:** Anyone who discovers or guesses the endpoint URL can execute Serena's tools directly.
2. **Prompt Injection & Model Blast Radius:** Even inside your own legitimate session, a malicious instruction embedded inside a dependency or repository comment can trick the model into reading `~/.ssh`, exfiltrating `.env` secrets, or running destructive shell commands outside the project folder.

From here onward, the **Serena MCP: Local to Zero-Trust** series upgrades that Part 1 baseline into a **100% declarative (Infrastructure as Code)** architecture—reproducible across machines with zero snowflake tweaks, costing **$0/month** (no public VPS), keeping Serena locked strictly to **`127.0.0.1`** (**0% LAN/Wi-Fi exposure**, zero `firewalld` rules), and separating daily *restricted* coding from timed *break-glass* execution:

- **[Part 1](/en/blog/connect-web-ai-local-codebase-serena-mcp/):** Local foundation (`uv` + Python 3.14, LSPs, `serena project create`, *Streamable HTTP*, and baseline Cloudflare Tunnel).
- **Part 2 (This article):** 3-layer defense model (*first principles*), system topology & OAuth 2.1 RFC 9728 diagrams, prerequisites & replication checklist, and **Stack 1 (`identity/` — Keycloak 26.1 + PostgreSQL IaC)**.
- **[Part 3](/en/blog/serena-mcp-edge-gateway-agentgateway-cloudflare-podman-loopback/):** Rootless Podman host-loopback isolation (`pasta --map-host-loopback`), **Stack 2 (`mcp-edge/` — Solo.io `agentgateway` v1.9 + `cloudflared`)**, and 3-subdomain Cloudflare Tunnel routing + `/admin` WAF blocking.
- **[Part 4](/en/blog/serena-mcp-bwrap-sandbox-gemini-integration-day2-runbook/):** **Unit 3 (3-mode Bubblewrap `bwrap`)** + mode switching, Gemini Web integration (multi-subdomain & multi-`redirectUris`), Day-2 operations runbook, and a 14-scenario real-world troubleshooting matrix.

> [!NOTE] Reference Environment
> Every configuration in this series was verified live on **Fedora Linux** running **Rootless Podman 5.3+** (`netavark` + `pasta`, `podman compose`, SELinux `:ro,Z` labels), **Keycloak 26.1**, **Solo.io `agentgateway` `1.9.0-alpha.2`**, **Cloudflare Tunnel + WAF**, and **Bubblewrap (`bwrap`)**. Serena stays **native on the host** (rather than containerized) so it can invoke local LSP binaries (`gopls`, `pyright`, `typescript-language-server`, `@astrojs/language-server`).

---

## Three-Layer Security Model (First Principles)

From first principles, hardening a remote MCP server spans **three defense layers**. Here we deliberately strengthen **Layer A** and **Layer C** end-to-end while keeping **Layer B** on Cloudflare Tunnel so infrastructure stays **$0/month** with no VPS to patch.

> [!IMPORTANT] Modular Network Boundary
> Keeping these layers decoupled preserves upgrade paths. If you ever need tool calls exceeding Cloudflare Edge's ~100-second HTTP timeout, you can swap out **Layer B** alone (for example, to a VPS + WireGuard) without changing a single line in Layer A authentication or Layer C OS sandboxing.

| Layer | Security Question Answered | Status in This Series | Components Used | When to Upgrade? |
| :--- | :--- | :--- | :--- | :--- |
| **Layer A: Auth & Gateway** | *"Who is allowed in, and which tools/arguments may they invoke?"* | **Active & Hardened** | **Keycloak 26.1 (IaC JSON)** (OAuth 2.1 + PKCE `S256` + TOTP MFA) + **Solo.io `agentgateway`** (JWT/Audience validation, CEL `require`, `mcpGuardrails`) | Production-grade; keep container images current. |
| **Layer B: Transport & Network** | *"Through which pipe does internet traffic reach the host?"* | **Standard (Existing + WAF)** | **Cloudflare Tunnel** (`cloudflared` **without** `network_mode: host`) + Cloudflare WAF blocking `/admin` | Move to **VPS + WireGuard** only if you need >100s execution or full raw packet logging. |
| **Layer C: OS Isolation & Capabilities** | *"If an authenticated session hits prompt injection or misfires, what is the blast radius?"* | **Active & Hardened** | **Loopback-only `127.0.0.1`** (via `pasta --map-host-loopback 169.254.1.3`) + **Bubblewrap (`bwrap`)** 3 profiles (`--strict`, `--wide`, `--unrestricted`) | Move to **VM / MicroVM** isolation only for high-classification codebases. |

---

## System Architecture & Authentication Flow

### Three-Unit Topology

The system is split into three clean lifecycle units: **Stack 1 (`identity`)** for persistent state, **Stack 2 (`mcp-edge`)** for stateless edge policy enforcement, and **Unit 3 (Host Terminal)** for ephemeral per-session Serena execution.

```mermaid
flowchart TD
    subgraph Cloud["Cloud & Edge (Layer B)"]
        WEB["Web AI Client<br/>(Gemini / ChatGPT / Claude Web)"]
        CF["Cloudflare Edge + WAF<br/>(Block auth.yourdomain.com/admin*)"]
    end

    subgraph Stack2["Stack 2: mcp-edge (Rootless Podman - Stateless)"]
        CFD["cloudflared<br/>(Bridge Network: mcp-edge-net)"]
        AGW["Solo.io agentgateway (Rust)<br/>OAuth 2.1 + Audience + CEL Require + mcpGuardrails"]
    end

    subgraph Stack1["Stack 1: identity (Podman - Persistent)"]
        KC["Keycloak 26.1 (IaC --import-realm)<br/>Mandatory MFA + PKCE S256 + 2 Isolated Scopes & Audiences"]
        PG[("PostgreSQL 16")]
    end

    subgraph Host["Unit 3: Linux Host Terminal (Layer C - Ephemeral)"]
        LO["Kernel Loopback 127.0.0.1<br/>(pasta --map-host-loopback 169.254.1.3;<br/>0% LAN/Wi-Fi exposure without firewalld)"]
        BWRAP1["bwrap --strict / --wide<br/>Serena MCP (127.0.0.1:8001)"]
        BWRAP2["bwrap --unrestricted (TTL 30m)<br/>Serena MCP (127.0.0.1:8002)"]
        PROJ["Project Folder / OS"]
    end

    WEB -->|"HTTPS"| CF
    CF -->|"Tunnel: auth.yourdomain.com"| CFD
    CF -->|"Tunnel: serena.yourdomain.com &<br/>serena-unrestricted.yourdomain.com"| CFD
    CFD -->|"Only /realms/* (No /admin)"| KC
    KC --> PG
    CFD -->|"Route /strict/mcp, /unrestricted/mcp & /.well-known/*"| AGW
    AGW -.->|"Fetch JWKS (Internal identity-net)"| KC
    AGW -->|"TCP -> 169.254.1.3:8001<br/>(Scope: mcp:strict + aud)"| LO
    AGW -->|"TCP -> 169.254.1.3:8002<br/>(Scope: mcp:unrestricted + aud)"| LO
    LO --> BWRAP1
    LO --> BWRAP2
    BWRAP1 -->|"Scoped Access + Secret Masking"| PROJ
    BWRAP2 -->|"Break-Glass (Auto-Kill 30m)"| PROJ
```

### OAuth 2.1 Authentication & Scope Validation Flow

Modern MCP authorization relies on **RFC 9728 (OAuth Protected Resource Metadata)** so web AI clients automatically discover the authorization server and required scopes:

```mermaid
sequenceDiagram
    autonumber
    participant AI as Web AI Client (Gemini Web)
    participant AGW as Solo.io agentgateway
    participant KC as Keycloak (MFA)
    participant SRN as Serena MCP (127.0.0.1 Host)

    AI->>AGW: POST /strict/mcp (No Token)
    AGW-->>AI: HTTP 401 Unauthorized + WWW-Authenticate (RFC 9728)
    AI->>AGW: GET /.well-known/oauth-protected-resource/strict/mcp
    AGW-->>AI: Protected Resource Metadata (scopes_supported: mcp:strict)
    AI->>AGW: GET /.well-known/oauth-authorization-server/strict/mcp
    AGW-->>AI: AS Metadata (proxied from Keycloak OIDC Discovery)
    AI->>KC: OAuth 2.1 Authorization Code + PKCE S256 (Client ID & Secret)
    Note over AI,KC: User signs in via browser + TOTP MFA verification
    KC-->>AI: Access Token (JWT: sub, aud=/strict/mcp, scope=mcp:strict offline_access)
    AI->>AGW: POST /strict/mcp (Authorization: Bearer JWT)
    AGW->>AGW: Verify JWT (JWKS + iss + aud), mcpAuthorization (require), & mcpGuardrails (.env/.ssh)
    AGW->>SRN: Forward Streamable HTTP via 169.254.1.3:8001 -> 127.0.0.1:8001 (Host: localhost:8001)
    SRN-->>AGW: JSON-RPC / SSE Response
    AGW-->>AI: Stream Response
```

### Directory Layout

```text
~/app-service/web-mcp/
├── identity/                         # Stack 1: Persistent & Stateful (IaC) -> Part 2
│   ├── compose.yml
│   ├── .env                          # Local secrets (NEVER commit to Git)
│   ├── realm-mcp.template.json       # Declarative Realm, Scopes, Clients, & User
│   ├── render-realm.sh               # Renders template -> import/realm-mcp.json
│   └── import/
│       └── realm-mcp.json            # Rendered output (mode 640, NEVER commit)
└── mcp-edge/                         # Stack 2: Stateless Edge -> Part 3
    ├── compose.yml
    ├── config.yaml                   # Solo.io agentgateway policy configuration
    └── .env                          # Contains TUNNEL_TOKEN & SESSION_KEY

~/.config/containers/
└── containers.conf                   # pasta mapping: 169.254.1.3 -> host 127.0.0.1 -> Part 3

~/.local/bin/
└── serena-mcp                        # Unit 3: 3-mode bwrap wrapper script -> Part 4
```

---

## Prerequisites & Clean-Slate Replication Guide

### 1. Required Packages

Ensure the following dependencies are installed on your Linux workstation:

- **Podman 5.3+** (`netavark` + `pasta`) & `podman compose` (`docker-compose` plugin or `podman-compose`)
- **`gettext`** (provides `envsubst`), **`python3`**, **`openssl`**, **`curl`**, and **`bubblewrap`** (`bwrap`)
- **`uv`** + **`serena`** pinned to a managed Python 3.14 interpreter (on Fedora 45 / Python 3.15+, see the post-mortem on [fixing broken Serena MCP after upgrading Fedora](/en/blog/fixing-broken-serena-mcp-after-fedora-python-upgrade/))
- **Cloudflare account** with an active domain + **Cloudflare Tunnel** token

```bash title="Install Prerequisites on Fedora Linux"
sudo dnf install -y podman podman-compose gettext python3 openssl curl bubblewrap

# If uv & serena are not installed yet (pin managed Python 3.14 to survive OS upgrades):
curl -LsSf https://astral.sh/uv/install.sh | sh
uv python install 3.14
uv tool install --python 3.14 --managed-python --from git+https://github.com/oraios/serena serena-agent
```

Make sure `~/.local/bin` is listed in your shell `$PATH` so `serena` and `serena-mcp` resolve directly.

### 2. Fresh-Install Execution Order

Follow this exact sequence on a clean machine so everything comes up cleanly on the first pass:

1. **Create `~/.config/containers/containers.conf` first** (detailed in [Part 3](/en/blog/serena-mcp-edge-gateway-agentgateway-cloudflare-podman-loopback/)) **before** starting any container so `pasta` loads `--map-host-loopback 169.254.1.3` without needing a Podman Desktop restart.
2. **Create the directory structure:**
   ```bash
   mkdir -p ~/app-service/web-mcp/identity/import \
            ~/app-service/web-mcp/mcp-edge \
            ~/.local/bin ~/.config/containers
   ```
3. **Provision and launch Stack 1 (`identity/`, below):** create `.env`, `realm-mcp.template.json`, `render-realm.sh`, and `compose.yml` → run `./render-realm.sh` → `podman compose up -d` → wait 15–30 seconds for initial Keycloak startup.
4. **Provision and launch Stack 2 (`mcp-edge/`, Part 3):** create `.env`, `config.yaml`, and `compose.yml` → run `podman compose up -d`.
5. **Configure Cloudflare Tunnel & WAF (Part 3):** route 3 single-level subdomains (`auth.`, `serena.`, `serena-unrestricted.`) and add the `/admin` WAF block rule.
6. **Install `~/.local/bin/serena-mcp` (Part 4):** `chmod +x` and run `serena-mcp /path/to/project`.
7. **Connect Gemini Web (Part 4):** enter the final subdomain URL first, copy its unique redirect URI into Keycloak, then finish OAuth sign-in and TOTP MFA enrollment.

### 3. Values You Must Replace When Replicating

| Placeholder in This Series | What to Replace It With | Files Affected |
| :--- | :--- | :--- |
| `auth.yourdomain.com` | Your public Auth subdomain | `identity/.env`, `mcp-edge/config.yaml`, Cloudflare Tunnel & WAF |
| `serena.yourdomain.com` & `serena-unrestricted.yourdomain.com` | Your two **single-level** MCP subdomains (separated to satisfy Gemini Web deduplication) | `identity/realm-mcp.template.json`, `mcp-edge/config.yaml`, Cloudflare Tunnel |
| All passwords & client secrets | Fresh random values from `openssl rand -hex 32` | `identity/.env` |
| `MCP_USERNAME`, `MCP_USER_EMAIL`, `MCP_USER_FIRST_NAME`, `MCP_USER_LAST_NAME` | Your personal user record in realm `mcp` | `identity/.env` |
| `TUNNEL_TOKEN` & `SESSION_KEY` | Your Cloudflare Tunnel token + fresh `openssl rand -hex 32` | `mcp-edge/.env` |
| `redirectUris` (`<...-subdomain-hash>`) | Unique URI per **(Google account + MCP subdomain)** — copy from Gemini Web or `podman logs keycloak` | `identity/realm-mcp.template.json` + live update via `kcadm.sh` |
| `~/app-service` | Directory holding this infrastructure config (for `--wide` secret masking) | `~/.local/bin/serena-mcp` |

---

## Stack 1: Declarative Identity Provider (`identity/`)

Manually clicking through Keycloak's web console to wire up realms, scopes, and audience mappers is a fast path to an irreproducible snowflake system. Combining `--import-realm` with an `envsubst`-rendered JSON template and a separate `.env` secret file makes the entire identity layer cleanly versionable and portable.

### 1. Environment Configuration (`identity/.env`)

Generate every password and client secret independently using `openssl rand -hex 32`:

```dotenv title="identity/.env"
# Database & Bootstrap Admin (master realm only, accessed via 127.0.0.1:8010/admin)
POSTGRES_DB=keycloak
POSTGRES_USER=keycloak
POSTGRES_PASSWORD=<generate-with-openssl-rand-hex-32>

KC_BOOTSTRAP_ADMIN_USERNAME=admin
KC_BOOTSTRAP_ADMIN_PASSWORD=<generate-with-openssl-rand-hex-32>

# Public Auth Domain (MUST omit /mcp path and trailing slash)
KC_HOSTNAME=https://auth.yourdomain.com

# Personal User Account inside the "mcp" Realm (used for Web AI OAuth sign-in)
MCP_USERNAME=your-username
MCP_USER_EMAIL=you@yourdomain.com
MCP_USER_FIRST_NAME=FirstName
MCP_USER_LAST_NAME=LastName
MCP_USER_PASSWORD=<your-strong-mcp-user-password>

# Client Secrets (MUST differ between strict and unrestricted clients)
MCP_STRICT_CLIENT_SECRET=<generate-with-openssl-rand-hex-32>
MCP_UNRESTRICTED_CLIENT_SECRET=<generate-with-openssl-rand-hex-32>
```

### 2. Three Critical Keycloak 26.1 `--import-realm` Traps

Before copying the template below, understand **three subtle Keycloak 26.1 behaviors** that routinely cause silent MCP OAuth failures:

> [!WARNING] 3 Critical Keycloak 26.1 `--import-realm` Traps
> 1. **Missing `sub` Claim When `clientScopes` Is Declared:** Once an import JSON defines a `"clientScopes"` array, Keycloak **stops auto-generating built-in scopes**. Since Keycloak 25+, `oidc-sub-mapper` resides in the built-in **`basic`** scope. Omitting the six built-in scopes (`basic`, `acr`, `web-origins`, `profile`, `email`, `roles`) issues JWTs **without a `sub` claim**, causing OIDC clients and gateways to reject them.
> 2. **Strict Scope & Audience Isolation (RFC 8707):** Neither `mcp:strict` nor `mcp:unrestricted` is placed in realm-level default scopes, and both clients enforce `"fullScopeAllowed": false` and `"pkce.code.challenge.method": "S256"`. Each scope carries an `oidc-audience-mapper` pinning `aud` strictly to its endpoint URL (`.../strict/mcp` vs. `.../unrestricted/mcp`) so strict tokens can never be replayed against the unrestricted endpoint.
> 3. **Mandatory `offline_access` Scope & Role for Gemini Web:** Gemini Web automatically requests `offline_access` to obtain refresh tokens. Unless `offline_access` is present in both the client's `optionalClientScopes` **and** the user's `realmRoles`, account linking bounces back with `Invalid scopes: mcp:strict offline_access`.

Additionally, pre-populating `email`, `firstName`, and `lastName` on the user object automatically skips Keycloak 26's mandatory *Update Account Information* prompt on first sign-in.

### 3. Declarative Realm Template (`identity/realm-mcp.template.json`)

```json title="identity/realm-mcp.template.json"
{
  "realm": "mcp",
  "enabled": true,
  "registrationAllowed": false,
  "resetPasswordAllowed": false,
  "defaultDefaultClientScopes": [
    "web-origins",
    "acr",
    "profile",
    "roles",
    "basic",
    "email"
  ],
  "defaultOptionalClientScopes": [
    "offline_access"
  ],
  "clientScopes": [
    {
      "name": "basic",
      "description": "OpenID Connect scope for add all basic claims to the token",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "false",
        "display.on.consent.screen": "false"
      },
      "protocolMappers": [
        {
          "name": "sub",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-sub-mapper",
          "consentRequired": false,
          "config": {
            "introspection.token.claim": "true",
            "access.token.claim": "true"
          }
        },
        {
          "name": "auth_time",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-usersessionmodel-note-mapper",
          "consentRequired": false,
          "config": {
            "user.session.note": "AUTH_TIME",
            "id.token.claim": "true",
            "introspection.token.claim": "true",
            "access.token.claim": "true",
            "claim.name": "auth_time",
            "jsonType.label": "long"
          }
        }
      ]
    },
    {
      "name": "acr",
      "description": "OpenID Connect scope for add acr (authentication context class reference) to the token",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "false",
        "display.on.consent.screen": "false"
      },
      "protocolMappers": [
        {
          "name": "acr loa level",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-acr-mapper",
          "consentRequired": false,
          "config": {
            "id.token.claim": "true",
            "access.token.claim": "true",
            "introspection.token.claim": "true"
          }
        }
      ]
    },
    {
      "name": "web-origins",
      "description": "OpenID Connect scope for add allowed web origins to the access token",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "false",
        "consent.screen.text": "",
        "display.on.consent.screen": "false"
      },
      "protocolMappers": [
        {
          "name": "allowed web origins",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-allowed-origins-mapper",
          "consentRequired": false,
          "config": {
            "access.token.claim": "true",
            "introspection.token.claim": "true"
          }
        }
      ]
    },
    {
      "name": "profile",
      "description": "OpenID Connect built-in scope: profile",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "true",
        "consent.screen.text": "${profileScopeConsentText}",
        "display.on.consent.screen": "true"
      },
      "protocolMappers": [
        {
          "name": "username",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-usermodel-attribute-mapper",
          "consentRequired": false,
          "config": {
            "introspection.token.claim": "true",
            "userinfo.token.claim": "true",
            "user.attribute": "username",
            "id.token.claim": "true",
            "access.token.claim": "true",
            "claim.name": "preferred_username",
            "jsonType.label": "String"
          }
        },
        {
          "name": "full name",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-full-name-mapper",
          "consentRequired": false,
          "config": {
            "id.token.claim": "true",
            "introspection.token.claim": "true",
            "access.token.claim": "true",
            "userinfo.token.claim": "true"
          }
        }
      ]
    },
    {
      "name": "email",
      "description": "OpenID Connect built-in scope: email",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "true",
        "consent.screen.text": "${emailScopeConsentText}",
        "display.on.consent.screen": "true"
      },
      "protocolMappers": [
        {
          "name": "email",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-usermodel-attribute-mapper",
          "consentRequired": false,
          "config": {
            "introspection.token.claim": "true",
            "userinfo.token.claim": "true",
            "user.attribute": "email",
            "id.token.claim": "true",
            "access.token.claim": "true",
            "claim.name": "email",
            "jsonType.label": "String"
          }
        },
        {
          "name": "email verified",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-usermodel-property-mapper",
          "consentRequired": false,
          "config": {
            "introspection.token.claim": "true",
            "userinfo.token.claim": "true",
            "user.attribute": "emailVerified",
            "id.token.claim": "true",
            "access.token.claim": "true",
            "claim.name": "email_verified",
            "jsonType.label": "boolean"
          }
        }
      ]
    },
    {
      "name": "roles",
      "description": "OpenID Connect scope for add user roles to the access token",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "false",
        "consent.screen.text": "${rolesScopeConsentText}",
        "display.on.consent.screen": "true"
      },
      "protocolMappers": [
        {
          "name": "realm roles",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-usermodel-realm-role-mapper",
          "consentRequired": false,
          "config": {
            "user.attribute": "foo",
            "introspection.token.claim": "true",
            "access.token.claim": "true",
            "claim.name": "realm_access.roles",
            "jsonType.label": "String",
            "multivalued": "true"
          }
        },
        {
          "name": "client roles",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-usermodel-client-role-mapper",
          "consentRequired": false,
          "config": {
            "user.attribute": "foo",
            "introspection.token.claim": "true",
            "access.token.claim": "true",
            "claim.name": "resource_access.${client_id}.roles",
            "jsonType.label": "String",
            "multivalued": "true"
          }
        },
        {
          "name": "audience resolve",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-audience-resolve-mapper",
          "consentRequired": false,
          "config": {
            "introspection.token.claim": "true",
            "access.token.claim": "true"
          }
        }
      ]
    },
    {
      "name": "mcp:strict",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "true"
      },
      "protocolMappers": [
        {
          "name": "mcp-strict-audience",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-audience-mapper",
          "consentRequired": false,
          "config": {
            "included.custom.audience": "https://serena.yourdomain.com/strict/mcp",
            "access.token.claim": "true",
            "id.token.claim": "false"
          }
        }
      ]
    },
    {
      "name": "mcp:unrestricted",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "true"
      },
      "protocolMappers": [
        {
          "name": "mcp-unrestricted-audience",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-audience-mapper",
          "consentRequired": false,
          "config": {
            "included.custom.audience": "https://serena-unrestricted.yourdomain.com/unrestricted/mcp",
            "access.token.claim": "true",
            "id.token.claim": "false"
          }
        }
      ]
    }
  ],
  "clients": [
    {
      "clientId": "mcp-strict-client",
      "name": "MCP Strict Client",
      "enabled": true,
      "protocol": "openid-connect",
      "publicClient": false,
      "secret": "${MCP_STRICT_CLIENT_SECRET}",
      "fullScopeAllowed": false,
      "standardFlowEnabled": true,
      "directAccessGrantsEnabled": false,
      "implicitFlowEnabled": false,
      "serviceAccountsEnabled": false,
      "redirectUris": [
        "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<strict-subdomain-hash>"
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
        "mcp:strict"
      ],
      "optionalClientScopes": [
        "offline_access"
      ]
    },
    {
      "clientId": "mcp-unrestricted-client",
      "name": "MCP Unrestricted Client",
      "enabled": true,
      "protocol": "openid-connect",
      "publicClient": false,
      "secret": "${MCP_UNRESTRICTED_CLIENT_SECRET}",
      "fullScopeAllowed": false,
      "standardFlowEnabled": true,
      "directAccessGrantsEnabled": false,
      "implicitFlowEnabled": false,
      "serviceAccountsEnabled": false,
      "redirectUris": [
        "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<unrestricted-subdomain-hash>"
      ],
      "webOrigins": [],
      "attributes": {
        "access.token.lifespan": "900",
        "pkce.code.challenge.method": "S256"
      },
      "defaultClientScopes": [
        "web-origins",
        "acr",
        "profile",
        "roles",
        "basic",
        "email",
        "mcp:unrestricted"
      ],
      "optionalClientScopes": [
        "offline_access"
      ]
    }
  ],
  "users": [
    {
      "username": "${MCP_USERNAME}",
      "email": "${MCP_USER_EMAIL}",
      "emailVerified": true,
      "firstName": "${MCP_USER_FIRST_NAME}",
      "lastName": "${MCP_USER_LAST_NAME}",
      "enabled": true,
      "realmRoles": [
        "offline_access"
      ],
      "requiredActions": [
        "CONFIGURE_TOTP"
      ],
      "credentials": [
        {
          "type": "password",
          "value": "${MCP_USER_PASSWORD}",
          "temporary": false
        }
      ]
    }
  ]
}
```

### 4. Template Rendering Script (`identity/render-realm.sh`)

This script substitutes only the explicit `.env` variables (preserving Keycloak's internal tokens such as `${client_id}` and `${profileScopeConsentText}`), validates JSON syntax, removes empty optional profile attributes, and sets **`chmod 640`**—readable by Keycloak's UID `1000` inside Rootless Podman without becoming world-readable (`644`) on the host:

```bash title="identity/render-realm.sh"
#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
mkdir -p import
set -a && source .env && set +a

export MCP_USER_EMAIL="${MCP_USER_EMAIL:-}"
export MCP_USER_FIRST_NAME="${MCP_USER_FIRST_NAME:-}"
export MCP_USER_LAST_NAME="${MCP_USER_LAST_NAME:-}"

envsubst '${MCP_STRICT_CLIENT_SECRET} ${MCP_UNRESTRICTED_CLIENT_SECRET} ${MCP_USERNAME} ${MCP_USER_EMAIL} ${MCP_USER_FIRST_NAME} ${MCP_USER_LAST_NAME} ${MCP_USER_PASSWORD}' \
  < realm-mcp.template.json > import/realm-mcp.json

# Strip empty optional profile fields and validate JSON structure
python3 - <<'PY'
import json
path = "import/realm-mcp.json"
with open(path, "r", encoding="utf-8") as f:
    data = json.load(f)
for u in data.get("users", []):
    if not u.get("email"):
        u.pop("email", None)
        u.pop("emailVerified", None)
    if not u.get("firstName"):
        u.pop("firstName", None)
    if not u.get("lastName"):
        u.pop("lastName", None)
with open(path, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
PY

chmod 640 import/realm-mcp.json
echo "Rendered successfully: import/realm-mcp.json (valid JSON, mode 640)"
```

Make the script executable:

```bash
chmod +x ~/app-service/web-mcp/identity/render-realm.sh
```

### 5. Identity Podman Compose Stack (`identity/compose.yml`)

Three hardening details in this compose file are worth noting:
- `postgres` sits on an `internal: true` network (`kc-internal`) with a `pg_isready` healthcheck so Keycloak waits until PostgreSQL is accepting connections.
- The `./import` bind mount uses the SELinux **`:ro,Z`** label for Fedora Linux compatibility.
- The Admin Console binds strictly to **`127.0.0.1:8010:8080`**, isolated from the public `KC_HOSTNAME`.

```yaml title="identity/compose.yml"
services:
  postgres:
    image: postgres:16-alpine
    container_name: kc-postgres
    restart: unless-stopped
    environment:
      POSTGRES_DB: ${POSTGRES_DB}
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
    volumes:
      - kc_pg_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER} -d ${POSTGRES_DB}"]
      interval: 5s
      timeout: 5s
      retries: 10
    networks:
      - kc-internal

  keycloak:
    image: quay.io/keycloak/keycloak:26.1
    container_name: keycloak
    restart: unless-stopped
    command: ["start", "--import-realm"]
    environment:
      KC_DB: postgres
      KC_DB_URL: jdbc:postgresql://postgres:5432/${POSTGRES_DB}
      KC_DB_USERNAME: ${POSTGRES_USER}
      KC_DB_PASSWORD: ${POSTGRES_PASSWORD}
      KC_BOOTSTRAP_ADMIN_USERNAME: ${KC_BOOTSTRAP_ADMIN_USERNAME}
      KC_BOOTSTRAP_ADMIN_PASSWORD: ${KC_BOOTSTRAP_ADMIN_PASSWORD}
      KC_HOSTNAME: ${KC_HOSTNAME}
      KC_HOSTNAME_ADMIN: "http://127.0.0.1:8010"
      KC_HOSTNAME_BACKCHANNEL_DYNAMIC: "true"
      KC_PROXY_HEADERS: xforwarded
      KC_HTTP_ENABLED: "true"
    ports:
      # Admin console is ONLY reachable on local loopback
      - "127.0.0.1:8010:8080"
    volumes:
      - ./import:/opt/keycloak/data/import:ro,Z
    depends_on:
      postgres:
        condition: service_healthy
    networks:
      - kc-internal
      - identity-net

volumes:
  kc_pg_data:

networks:
  kc-internal:
    internal: true
  identity-net:
    name: identity-net
    driver: bridge
```

### 6. Launching & Verifying Stack 1

Render the import artifact and bring up PostgreSQL + Keycloak:

```bash
cd ~/app-service/web-mcp/identity
./render-realm.sh
podman compose up -d --force-recreate
```

Wait 15–30 seconds on initial startup, then verify that `kc-postgres` reports `healthy` and the `mcp` realm's OIDC Discovery document is live:

```bash
podman ps --filter "name=kc-postgres|keycloak"
curl -s http://127.0.0.1:8010/realms/mcp/.well-known/openid-configuration | python3 -m json.tool | head -n 15
```

Confirm that `"issuer"` resolves to `"https://auth.yourdomain.com/realms/mcp"`.

> [!NOTE] `--import-realm` Uses `IGNORE_EXISTING`
> Keycloak imports `realm-mcp.json` only when the `mcp` realm does not yet exist in PostgreSQL. After editing `identity/.env`, run `podman compose up -d --force-recreate`. For post-bootstrap changes inside the `mcp` realm (such as updating `redirectUris`), apply them via the local Admin Console (`127.0.0.1:8010/admin`) or `kcadm.sh`, and mirror the update in `realm-mcp.template.json` so your IaC remains 1-to-1 accurate.

---

With our declarative OAuth 2.1 + MFA identity provider running on `identity-net`, **[Part 3: MCP Edge Gateway, Cloudflare WAF & Rootless Podman Loopback](/en/blog/serena-mcp-edge-gateway-agentgateway-cloudflare-podman-loopback/)** builds the stateless policy gateway with Solo.io `agentgateway`, configures 3 single-level Cloudflare Tunnel routes + `/admin` WAF blocking, and solves Rootless Podman loopback routing so Serena stays locked strictly to `127.0.0.1`.
