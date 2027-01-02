---
title: "3-Mode Bubblewrap Sandbox for Serena MCP, Gemini Web Integration & Day-2 Runbook"
seoTitle: "Serena MCP Part 4: 3-Mode bwrap, Gemini & Day-2"
description: "Part 4 of Serena MCP: 3-mode Bubblewrap wrapper, mode switching, multi-account Gemini Web OAuth, Day-2 daily runbook, and 16 real-world troubleshooting fixes."
pubDate: 2026-12-31
lang: "en"
slug: "serena-mcp-bwrap-sandbox-gemini-integration-day2-runbook"
tags: ["mcp", "serena", "security", "zero-trust", "gemini", "keycloak", "linux", "fedora", "debugging"]
series: "Serena MCP: Local to Zero-Trust"
seriesOrder: 4
draft: false
---

Across [Part 2](/en/blog/zero-trust-serena-mcp-architecture-keycloak-iac/) and [Part 3](/en/blog/serena-mcp-edge-gateway-agentgateway-cloudflare-podman-loopback/), we assembled Layer A (Keycloak 26.1 IaC + Solo.io `agentgateway`), Layer B (3-subdomain Cloudflare Tunnel + `/admin` WAF blocking), and Rootless Podman host-loopback isolation (`169.254.1.3` → `127.0.0.1`).

This final installment of the **Serena MCP: Local to Zero-Trust** series completes **Layer C** and doubles as your **daily Day-2 operations bookmark**:

1. **Unit 3 (`~/.local/bin/serena-mcp`):** Wrapping native Serena inside **Bubblewrap (`bwrap`)** across three profiles (`--strict`, `--wide`, `--unrestricted`) plus exact mode-switching workflows.
2. **Gemini Web & Multi-Client Integration:** Client ID/Secret mapping, how Gemini computes its per-subdomain `redirect_uri` hash, first-time Keycloak + MFA login walkthrough, and multi-account / multi-client (`Claude Web`, `ChatGPT Web`) support.
3. **Daily Operations Runbook & 16-Scenario Troubleshooting Matrix:** Start/stop order, quick health checks, and verified fixes for every real issue encountered in production.

---

## Unit 3: 3-Mode Bubblewrap (`bwrap`) Sandbox

Layer A governs who enters; **Layer C** contains the blast radius if an authenticated session ever encounters prompt injection. Because Serena runs natively on the host to execute local LSP binaries (`gopls`, `pyright`, `typescript-language-server`, `@astrojs/language-server`), we isolate it using **Bubblewrap (`bwrap`)**—the lightweight Linux user-namespace sandbox also powering Flatpak.

> [!NOTE] `bwrap` Engineering Notes for Serena & Local LSPs
> - **Required Writable Mounts:** Serena writes logs, `memories/`, and `serena_config.yml` into **`$HOME/.serena`** and `uv`/LSP caches into **`$HOME/.cache`**. Without writable `--bind` mounts on both, startup crashes immediately with `OSError: [Errno 30] Read-only file system`.
> - **Portable LSP Toolchains:** Optional toolchain directories (`~/go`, `~/.npm-global`, `~/.nvm`, `~/.cargo`, `/run/user/$UID/fnm_multishells`) plus `/run/systemd/resolve` (for Fedora's `/etc/resolv.conf` symlink) use **`--ro-bind-try`** so missing paths are silently skipped on other workstations.
> - **Projects Outside `$HOME` in `--wide` Mode:** If a target repository resides outside `$HOME` (such as `/tmp` or `/mnt`), the wrapper automatically appends `--bind "$PROJECT_DIR" "$PROJECT_DIR"` so `--tmpfs /tmp` never masks it.

### 1. Option 1: Quick Native Run (Without `bwrap`)

If you ever need to launch Serena directly without OS filesystem sandboxing (Layer A, WAF, and kernel `127.0.0.1` loopback isolation remain fully active):

```bash
# Daily endpoint (Strict -> 127.0.0.1:8001)
serena start-mcp-server --agent-interface tools --transport streamable-http --host 127.0.0.1 --port 8001 --project /path/to/project

# Break-glass endpoint (Unrestricted -> 127.0.0.1:8002, auto-stops after 30 minutes)
timeout --foreground 30m serena start-mcp-server --agent-interface tools --transport streamable-http --host 127.0.0.1 --port 8002 --project /path/to/project
```

### 2. Option 2: Full 3-Mode Wrapper Script (`~/.local/bin/serena-mcp`) — Recommended

Save the script below and mark it executable (`chmod +x ~/.local/bin/serena-mcp`):

```bash title="~/.local/bin/serena-mcp"
#!/usr/bin/env bash
set -euo pipefail

MODE="strict"
PROJECT_DIR="$(pwd)"
TTL="30m"
BIND_HOST="127.0.0.1"
CUSTOM_PORT=""

usage() {
  echo "Usage:"
  echo "  serena-mcp [project_path]                             # Mode 1: strict (Default, 127.0.0.1:8001)"
  echo "  serena-mcp --wide [project_path]                      # Mode 2: wide + secret masking (127.0.0.1:8001)"
  echo "  serena-mcp --unrestricted [--ttl 30m] [project_path]  # Mode 3: break-glass without bwrap (127.0.0.1:8002)"
  echo "Additional options:"
  echo "  --port <PORT>                                         # Override default port (8001/8002)"
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --strict) MODE="strict"; shift ;;
    --wide) MODE="wide"; shift ;;
    --unrestricted) MODE="unrestricted"; shift ;;
    --ttl) TTL="$2"; shift 2 ;;
    --port) CUSTOM_PORT="$2"; shift 2 ;;
    -h|--help) usage ;;
    *) PROJECT_DIR="$(realpath "$1")"; shift ;;
  esac
done

if [[ ! -d "$PROJECT_DIR" ]]; then
  echo "Error: project directory not found: $PROJECT_DIR" >&2
  exit 1
fi

PORT="${CUSTOM_PORT:-8001}"
if [[ "$MODE" == "unrestricted" && -z "$CUSTOM_PORT" ]]; then
  PORT="8002"
fi

SERENA_CMD=(serena start-mcp-server --agent-interface tools --transport streamable-http --host "$BIND_HOST" --port "$PORT" --project "$PROJECT_DIR")
USER_RUN_DIR="/run/user/$(id -u)"

if [[ "$MODE" == "strict" ]]; then
  mkdir -p "$HOME/.serena" "$HOME/.cache"
  echo "[STRICT MODE] ${BIND_HOST}:${PORT} | Locked to project: $PROJECT_DIR"
  exec bwrap \
    --ro-bind /usr /usr \
    --ro-bind-try /bin /bin \
    --ro-bind-try /lib /lib \
    --ro-bind-try /lib64 /lib64 \
    --ro-bind /etc /etc \
    --ro-bind-try /run/systemd/resolve /run/systemd/resolve \
    --ro-bind "$HOME/.local" "$HOME/.local" \
    --bind "$HOME/.serena" "$HOME/.serena" \
    --bind "$HOME/.cache" "$HOME/.cache" \
    --ro-bind-try "$HOME/go" "$HOME/go" \
    --ro-bind-try "$HOME/.npm-global" "$HOME/.npm-global" \
    --ro-bind-try "$HOME/.nvm" "$HOME/.nvm" \
    --ro-bind-try "$HOME/.cargo" "$HOME/.cargo" \
    --ro-bind-try "$USER_RUN_DIR/fnm_multishells" "$USER_RUN_DIR/fnm_multishells" \
    --proc /proc \
    --dev /dev \
    --tmpfs /tmp \
    --bind "$PROJECT_DIR" "$PROJECT_DIR" \
    --chdir "$PROJECT_DIR" \
    --unshare-pid \
    --die-with-parent \
    "${SERENA_CMD[@]}"

elif [[ "$MODE" == "wide" ]]; then
  mkdir -p "$HOME/.serena" "$HOME/.cache"
  MASK_ARGS=()
  # Add any extra sensitive/infra folders here to mask them with an empty tmpfs
  for secret_dir in \
    "$HOME/.ssh" \
    "$HOME/.gnupg" \
    "$HOME/.aws" \
    "$HOME/.config/containers" \
    "$HOME/app-service"; do
    if [[ -d "$secret_dir" ]]; then
      MASK_ARGS+=(--tmpfs "$secret_dir")
    fi
  done
  EXTRA_PROJECT_BIND=()
  case "$PROJECT_DIR" in
    "$HOME"|"$HOME"/*) ;;
    *) EXTRA_PROJECT_BIND=(--bind "$PROJECT_DIR" "$PROJECT_DIR") ;;
  esac
  echo "[WIDE MODE] ${BIND_HOST}:${PORT} | HOME access with Secret Masking enabled"
  exec bwrap \
    --ro-bind /usr /usr \
    --ro-bind-try /bin /bin \
    --ro-bind-try /lib /lib \
    --ro-bind-try /lib64 /lib64 \
    --ro-bind /etc /etc \
    --ro-bind-try /run/systemd/resolve /run/systemd/resolve \
    --ro-bind-try "$USER_RUN_DIR/fnm_multishells" "$USER_RUN_DIR/fnm_multishells" \
    --proc /proc \
    --dev /dev \
    --tmpfs /tmp \
    --bind "$HOME" "$HOME" \
    "${MASK_ARGS[@]}" \
    "${EXTRA_PROJECT_BIND[@]}" \
    --chdir "$PROJECT_DIR" \
    --unshare-pid \
    --die-with-parent \
    "${SERENA_CMD[@]}"

elif [[ "$MODE" == "unrestricted" ]]; then
  echo "[UNRESTRICTED BREAK-GLASS] ${BIND_HOST}:${PORT} | Auto-kill in: $TTL"
  echo "WARNING: Never click 'Always allow' in your Web AI client while using this mode!"
  exec timeout --foreground "$TTL" "${SERENA_CMD[@]}"
fi
```

> [!WARNING] Critical for Serena v2 Users: Always Pass `--agent-interface tools`
> Starting in **Serena v2**, `~/.serena/serena_config.yml` may enable `agent_interface: REPL`, which exposes only **3 MCP tools** (`activate_project`, `initial_instructions`, `serena_repl`) and bundles file reads, code edits, **and shell execution (`shell` facade)** inside a single Python-executing `serena_repl` tool.
>
> Running `REPL` mode behind `agentgateway` and Web AI introduces two serious regressions:
> 1. **Loss of granular Gemini Web permissions:** *Available actions* collapses to 3 entries—you can no longer allow `read_file` automatically while requiring confirmation (*Ask*) for write/edit operations.
> 2. **Strict-route shell block bypass (`/strict/mcp`):** `agentgateway` blocks the MCP tool named `execute_shell_command`, but in `REPL` mode the model calls `serena_repl` instead and can still execute shell commands via the Python `shell` facade inside it.
>
> Pinning `--agent-interface tools` inside `~/.local/bin/serena-mcp` restores all ~29 individual tools specifically for your Web MCP hub (28 exposed on `/strict/mcp` with `execute_shell_command` hard-blocked, 29 on `/unrestricted/mcp`) without modifying your global `REPL` preference for local clients.

### 3. Comparing All 3 Modes & Flag Reference

| Mode | Command | Host Port (`127.0.0.1`) | Endpoint & OAuth Client | OS Filesystem Scope | `agentgateway` Policy | When to Use? |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`--strict`** *(default)* | `serena-mcp [dir]` | `8001` | `/strict/mcp` (`mcp-strict-client`) | **Single project folder only** (+ `~/.serena`, `~/.cache`, and read-only LSP binaries). All other `$HOME` paths are completely absent. | `execute_shell_command` **blocked**; `.ssh`/`.env` arguments **rejected** by `mcpGuardrails`. | **Daily coding (95% of sessions)** inside one repository. |
| **`--wide`** | `serena-mcp --wide [dir]` | `8001` | `/strict/mcp` (`mcp-strict-client`) | Entire `$HOME`, **except** `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config/containers`, and `~/app-service` (masked with empty `--tmpfs`). | Still routed via `/strict/mcp` (shell **blocked** + `.ssh`/`.env` **rejected**). | Cross-repository reference work inside `$HOME` without exposing shell access or secrets. |
| **`--unrestricted`** *(break-glass)* | `serena-mcp --unrestricted [dir]` | `8002` | `/unrestricted/mcp` (`mcp-unrestricted-client`) | **Full non-root access without `bwrap`** (anything not requiring `sudo`), **auto-killed** after `--ttl` (default `30m`). | All tools **allowed** (including shell, no `mcpGuardrails`). | Temporary tasks genuinely requiring shell execution or broader non-root access. |

Complete flag reference:

| Flag / Argument | Default | Purpose |
| :--- | :--- | :--- |
| `[project_path]` | `$(pwd)` *(current working directory)* | Target project path. Automatically uses the current terminal folder if omitted. |
| `--strict` | *(default)* | Strict mode (`bwrap` locked to a single project folder, port `8001`). |
| `--wide` | — | Wide mode (`bwrap` over `$HOME` with secret masking, port `8001`). |
| `--unrestricted` | — | Unrestricted mode (no `bwrap`, port `8002`, auto-stopped via `timeout`). |
| `--ttl <duration>` | `30m` | Auto-stop duration for `--unrestricted` (Linux `timeout` syntax: `10m`, `1h`, `90s`). |
| `--port <PORT>` | `8001` *(strict/wide)* / `8002` *(unrestricted)* | Override the local loopback port for conflict-free parallel testing. |
| `-h` / `--help` | — | Print usage help in the terminal. |

Everyday command examples:

```bash
# 1. Strict mode in the current working directory
cd ~/projects/my-app && serena-mcp

# 2. Strict mode pointing to an explicit project path
serena-mcp ~/projects/my-app

# 3. Wide mode (cross-folder access in $HOME with secret masking)
serena-mcp --wide ~/projects/my-app

# 4. Break-glass unrestricted mode with a custom TTL (15 minutes or 1 hour)
serena-mcp --unrestricted --ttl 15m ~/projects/my-app
serena-mcp --unrestricted --ttl 1h ~/projects/my-app
```

### 4. Switching Modes, Changing Projects & Customization

1. **Switching Restricted (`--strict`) ↔ Unrestricted (`--unrestricted`):**
   Because these modes use **different ports (`8001` vs. `8002`)** and **separate subdomains, endpoints, and OAuth clients**, switching occurs on two sides:
   - **One-time prerequisite in Gemini Web:** Register the second connector for `https://serena-unrestricted.yourdomain.com/unrestricted/mcp` using `mcp-unrestricted-client` so you have two distinct connectors.
   - **Entering Unrestricted Mode:** Stop the strict session (`Ctrl+C`) if needed, launch `serena-mcp --unrestricted --ttl 30m /path/to/project`, then in Gemini Web toggle on `/unrestricted/mcp` and temporarily toggle off `/strict/mcp` so the model does not see duplicate tools.
   - **Returning to Strict Mode:** Let `--unrestricted` auto-expire (or stop it with `Ctrl+C`), restart `serena-mcp /path/to/project`, and flip the toggle back to `/strict/mcp`.
   > [!WARNING] Never Click "Always Allow" on the `/unrestricted/mcp` Connector
   > Always review and approve tool calls individually on the break-glass connector to avoid unattended shell execution.
2. **Switching Strict (`--strict`) ↔ Wide (`--wide`):**
   Both modes share **port `8001`** and the same `/strict/mcp` connector. You **do not need to change anything in Gemini Web**—simply press `Ctrl+C` in your terminal and relaunch with or without `--wide`. *(Because both bind port `8001`, `--strict` and `--wide` cannot run concurrently.)*
3. **Switching Projects in the Same Mode:**
   Press `Ctrl+C`, launch `serena-mcp /path/to/new-project`, and open a fresh chat session in your Web AI client so the gateway and Serena establish a clean `Mcp-Session-Id`.
4. **`$PATH` & Customization:**
   - If `serena-mcp` prints `command not found`, add `export PATH="$HOME/.local/bin:$PATH"` to `~/.bashrc` or `~/.zshrc`.
   - To mount extra LSP toolchain folders in `--strict`, append `--ro-bind-try "$HOME/<lsp-dir>" "$HOME/<lsp-dir>"`.
   - To mask additional sensitive directories in `--wide`, add them to the `for secret_dir in ...` loop (for example `"$HOME/Documents/app-service"` if your configs live there).

---

## Gemini Web & Multi-Client Integration

### 1. Connector Matrix & Where to Find `Client ID` / `Client Secret`

Values to enter at **`https://gemini.google.com/customize/connectors`** (click **Connect to an MCP server**):

| Endpoint | MCP Server URL | Client ID | Client Secret | Host Terminal Command |
| :--- | :--- | :--- | :--- | :--- |
| **Strict / Wide (Daily)** | `https://serena.yourdomain.com/strict/mcp` | `mcp-strict-client` | `MCP_STRICT_CLIENT_SECRET` in `identity/.env` | `serena-mcp /path/to/project` *(or `--wide`)* |
| **Unrestricted (Break-Glass)** | `https://serena-unrestricted.yourdomain.com/unrestricted/mcp` | `mcp-unrestricted-client` | `MCP_UNRESTRICTED_CLIENT_SECRET` in `identity/.env` | `serena-mcp --unrestricted /path/to/project` |

If you ever need to retrieve a *Client ID* or *Client Secret* later, check any of these three places:
1. **Local files (fastest):** `Client ID` in `identity/realm-mcp.template.json` (`"clientId"`), `Client Secret` in `identity/.env`.
2. **Keycloak Admin Console UI:** `http://127.0.0.1:8010/admin` (sign in to `master` as `admin`) → switch to realm **`mcp`** → **Clients** → select client → **Credentials** tab.
3. **CLI `kcadm.sh`:**
   ```bash
   podman exec keycloak sh -c '
     /opt/keycloak/bin/kcadm.sh config credentials --server http://127.0.0.1:8080 --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" >/dev/null
     CID=$(/opt/keycloak/bin/kcadm.sh get realms/mcp/clients -q clientId=mcp-unrestricted-client --fields id --format csv --noquotes)
     /opt/keycloak/bin/kcadm.sh get "realms/mcp/clients/$CID/client-secret"
   '
   ```

### 2. How Gemini's `redirect_uri` Hash Works & Connection Steps

> [!IMPORTANT] The `redirect_uri` Hash Changes Per (Google Account + MCP Subdomain)
> Gemini Web's redirect URI follows `https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<hash>`. That `<hash>` changes whenever either your **Google Account** or your **MCP hostname/subdomain** changes—so `serena.` and `serena-unrestricted.` yield **different** hashes.
>
> - **Always type your final subdomain URL** into *MCP Server URL* **first**, then click **Copy redirect URI**.
> - If you click **Next** early and see Keycloak's **`We are sorry... Invalid parameter: redirect_uri`**, extract the exact URI straight from Keycloak's container logs:
>   ```bash
>   podman logs --tail=20 keycloak | grep redirect_uri
>   ```
> - Confirm the host is legitimately `https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-...`, add it to `redirectUris` in `identity/realm-mcp.template.json`, run `./render-realm.sh`, and push it live via the Admin Console or `kcadm.sh`.

To connect either `/strict/mcp` or `/unrestricted/mcp`:

1. Start Serena in your host terminal (`serena-mcp /path/to/project` for port `8001`, or `serena-mcp --unrestricted /path/to/project` for port `8002`).
2. Open **`https://gemini.google.com/customize/connectors`**, fill in *MCP Server URL*, *Client ID*, and *Client secret* from the table above, and click **Next**.
3. Google opens an Account Linking modal titled **`Link your Google Account and [Custom] Yourdomain account`** (Google automatically derives this label from your root domain).
4. Scroll down and click **Agree and continue**—your browser redirects to Keycloak (`auth.yourdomain.com/realms/mcp/...`).

### 3. Understanding First-Time Keycloak Sign-In (No Surprises)

If you are new to operating Keycloak, three built-in steps on first sign-in are completely expected:

1. **Per-Realm Account Separation (Use the `mcp` User—NOT `admin`):** The bootstrap `admin` user (`KC_BOOTSTRAP_ADMIN_USERNAME`) exists solely in the **`master`** realm for the local admin console at `http://127.0.0.1:8010/admin`. Entering `admin` at the public `/realms/mcp` login screen always fails (*Invalid username or password*) by Zero-Trust design. Always sign in using `MCP_USERNAME` and `MCP_USER_PASSWORD`.
2. **One-Time MFA Enrollment (`CONFIGURE_TOTP`):** Because `"requiredActions": ["CONFIGURE_TOTP"]` is declared in the template, your first login displays a QR code for your authenticator app (Aegis / Bitwarden / Google Authenticator). Future logins never re-show the QR code—only the 6-digit OTP prompt when re-authenticating.
3. **Update Account Information & Volume Persistence:** Keycloak 26's User Profile feature requires `email`, `firstName`, and `lastName`. Because they are pre-populated in `identity/.env`, this form is skipped automatically (if left blank, Keycloak prompts once right after MFA setup). Enrolled TOTP secrets and profile fields live inside the PostgreSQL volume **`identity_kc_pg_data`**, not written back to JSON—as long as that volume stays intact, you will never re-enroll MFA (and `offline_access` keeps sessions refreshed). Wiping the volume or rebuilding fresh from IaC cleanly repeats steps 1–3 once.

### 4. Multi-Account Gemini & Other Web AI Clients (Claude / ChatGPT Web)

Keycloak's `"redirectUris"` field is an **array (`[...]`)**, allowing a single OAuth client to authorize multiple Gemini accounts alongside other OAuth 2.1 Web AI clients—such as Claude Web (`https://claude.ai/api/mcp/auth_callback`) or ChatGPT Web (`https://chatgpt.com/connector_platform_oauth_redirect`).

Append the new URI to `identity/realm-mcp.template.json` + `./render-realm.sh`, then update live Keycloak via the Admin Console (`Valid redirect URIs` → *Add valid redirect URIs*) or `kcadm.sh` *(include every existing URI in the array so none are overwritten)*:

```bash
podman exec keycloak sh -c '
  /opt/keycloak/bin/kcadm.sh config credentials --server http://127.0.0.1:8080 --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD"
  CID=$(/opt/keycloak/bin/kcadm.sh get realms/mcp/clients -q clientId=mcp-strict-client --fields id --format csv --noquotes)
  /opt/keycloak/bin/kcadm.sh update "realms/mcp/clients/$CID" -s '\''redirectUris=["https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<account-1-hash>","https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<account-2-hash>","https://claude.ai/api/mcp/auth_callback"]'\''
'
```

> [!WARNING] Never Use Wildcards (`*`) in `redirectUris`
> Register every exact redirect URI individually—never use `"https://oauth-redirect.googleusercontent.com/*"` or `"*"`, ensuring OAuth authorization codes can only ever be sent to accounts and clients you explicitly authorize.

---

## Daily Operations Runbook (Day-2)

### 1. Starting the Stack (Required Order: `identity` → `mcp-edge` → `serena-mcp`)

Stack 2 depends on the `identity-net` bridge and JWKS from `keycloak:8080`, so always start Stack 1 first:

```bash
# 1. Start Stack 1 (PostgreSQL + Keycloak)
cd ~/app-service/web-mcp/identity && podman compose up -d

# Wait ~10-15s until Keycloak reports 200
curl -s -o /dev/null -w "Keycloak OIDC: %{http_code}\n" http://127.0.0.1:8010/realms/mcp/.well-known/openid-configuration

# 2. Start Stack 2 (agentgateway + cloudflared)
cd ~/app-service/web-mcp/mcp-edge && podman compose up -d

# 3. Start Serena on the host terminal for your active repository (bwrap strict)
serena-mcp /path/to/project
```

> [!TIP] Daily Start / Reboot Tips
> - If `agentgateway` starts before Keycloak finishes initializing, run `podman restart agentgateway`.
> - You **never** need to re-run `./render-realm.sh` (unless editing `identity/.env` or the template) or touch `containers.conf` again.

### 2. Stopping the Stack

- **Close project access only (fastest):** Press **`Ctrl+C`** in your `serena-mcp` terminal. Port `127.0.0.1:8001` closes immediately while Stacks 1 & 2 remain lightweight on standby.
- **Stop all containers (reverse order: `mcp-edge` → `identity`):**
  ```bash
  cd ~/app-service/web-mcp/mcp-edge && podman compose stop
  cd ~/app-service/web-mcp/identity && podman compose stop
  ```

> [!CAUTION] Never Run `podman compose down -v` Inside `identity/`
> Passing `-v` permanently deletes the **`identity_kc_pg_data`** PostgreSQL volume, erasing Keycloak's database, enrolled TOTP MFA secrets, and runtime realm data.

### 3. Quick Health Checks & Local Admin Panels

```bash
# 1. Confirm all 4 containers are running (kc-postgres must be healthy)
podman ps --filter "name=kc-postgres|keycloak|agentgateway|cloudflared"

# 2. Confirm pasta host-loopback mapping is loaded
ps -ef | grep "[p]asta"
# Must contain: --map-host-loopback 169.254.1.3

# 3. Confirm Serena listens strictly on 127.0.0.1 (never 0.0.0.0)
ss -tlnp | grep -E "8001|8002"
```

Local-only admin interfaces (unreachable from external networks):

- **Keycloak Admin Console:** `http://127.0.0.1:8010/admin` (sign in to `master` realm as `admin`)
- **Agentgateway Admin UI:** `http://127.0.0.1:15000/`

---

## Comprehensive Troubleshooting Matrix (16 Real-World Issues)

Every failure below was encountered and verified firsthand while building this system:

| Symptom / Error | Root Cause | Fix |
| :--- | :--- | :--- |
| **`unknown field 'jwksUrl'`** or **`unknown variant 'replacePrefixMatch'`** in `agentgateway` | Schema `1.9.0-alpha.2` moved `jwksUrl` → `jwks.url` and removed `replacePrefixMatch` in favor of native `mcp: endpoints:`. | Use `mcp: endpoints:` as shown in `mcp-edge/config.yaml` (Part 3) and test via `agentgateway --validate-only`. |
| **Empty `SESSION_KEY` / `cloudflared` connection failure** | `TUNNEL_TOKEN` and `SESSION_KEY` were joined onto a single line without a newline in `mcp-edge/.env`. | Place them on two separate lines and run `podman compose up -d --force-recreate`. |
| **Keycloak JWT missing `sub` claim / built-in scopes gone** | `realm-mcp.json` declared `clientScopes` without including the 6 built-in scopes (`basic`, `profile`, `email`, `roles`, `acr`, `web-origins`). | Include all 6 built-in scopes in `realm-mcp.template.json` (Part 2) and re-import the `mcp` realm. |
| **`mcpAuthorization` leaks or `mcp.params` fails** | Plain strings in `mcpAuthorization.rules` evaluate with **OR** logic, and `mcp.params` does not exist inside `mcpAuthorization`. | Use **`require:`** (AND, *fail-closed*) in `mcpAuthorization`, and move `.ssh`/`.env` filtering into **`mcpGuardrails`** with **`toJson(mcp.params)`**. |
| **`/.well-known/oauth-protected-resource/...` returns `404`** | Manual `binds:` routing only matched `pathPrefix: /strict/mcp`. | Switch to top-level `mcp: endpoints:` so `agentgateway` auto-mounts `/.well-known/oauth-*` routes. |
| **Timeout to `169.254.1.3:8001` / `502 Bad Gateway`** | Serena is not listening on `127.0.0.1:8001`, or `pasta` was spawned by a stale cached `podman system service` before `containers.conf` existed. | Verify Serena listens on `127.0.0.1:8001` and `ps -ef \| grep "[p]asta"` shows `--map-host-loopback 169.254.1.3`; if absent, stop all containers and restart Podman Desktop. |
| **`http://127.0.0.1:15000/` unreachable** | `agentgateway` defaults `adminAddr` to container-local `127.0.0.1`. | Set `config: { adminAddr: "0.0.0.0:15000" }` in `mcp-edge/config.yaml` while publishing `127.0.0.1:15000:15000` in `compose.yml`. |
| **`Something went wrong`** on `http://127.0.0.1:8010/admin` | `cloudflared` is stopped while `KC_HOSTNAME` points to the public HTTPS domain, or `keycloak` was not recreated after editing `.env`. | Start Stack 2 (`mcp-edge`) and recreate `keycloak` with `podman compose up -d --force-recreate`. |
| **`admin` login rejected at `auth.yourdomain.com/realms/mcp`** | The `admin` user exists only in the `master` realm (local `127.0.0.1:8010/admin`), not in `mcp`. | Authenticate with `MCP_USERNAME` (in realm `mcp`) during Web AI OAuth flows. |
| **`Invalid scopes: mcp:strict offline_access`** (Gemini bounces back to *Account linking is required*) | Gemini Web requests `offline_access` for refresh tokens, but the client lacks `offline_access` in `optionalClientScopes` or the user lacks the `offline_access` realm role. | Add `offline_access` to both the client's `optionalClientScopes` and the user's `realmRoles`. |
| **`OSError: Read-only file system: '~/.serena'`** inside `bwrap` | `~/.serena` (and `~/.cache`) were not bind-mounted writable inside the sandbox. | Use `~/.local/bin/serena-mcp` with `--bind "$HOME/.serena" "$HOME/.serena"` and `--bind "$HOME/.cache" "$HOME/.cache"`. |
| **`We are sorry... Invalid parameter: redirect_uri`** in Keycloak | Gemini's `user_bound_custom-mcp-<hash>` changes for every unique **(Google Account + MCP subdomain)** pair. | Pull the exact URI from `podman logs --tail=20 keycloak \| grep redirect_uri` (or click *Copy redirect URI* after entering the final subdomain URL), then update `redirectUris`. |
| **`This MCP server is already connected.`** in Gemini Web | Gemini Web deduplicates custom MCP connectors by **hostname** rather than path, rejecting two paths under one subdomain. | Split them onto two single-level subdomains (`serena.` and `serena-unrestricted.`), and update `audiences`/`resource` plus the Keycloak Audience Mapper. |
| **`HTTP 421 Invalid Host header`** | Upstream `Host` header still carries the public domain and gets rejected by MCP SDK DNS-rebinding checks. | Ensure `requestHeaderModifier` (`Host: "localhost:8001"` / `"localhost:8002"`) is configured under `targets[].policies` in `mcp-edge/config.yaml`. |
| ***Available actions* section missing on Gemini Web connector details page** | Gemini Web queries `initialize` and `tools/list` live every time the connector settings page opens (rather than caching them permanently). If the host server (`8001`/`8002`) is stopped, `agentgateway` returns `HTTP 500 Connection refused` and Gemini hides the actions list. | Start `serena-mcp` (or `--unrestricted`) in your host terminal first, then refresh the connector details page in Gemini Web to view or configure per-tool *Allow* / *Ask* permissions. |
| **Only 3 tools (`serena_repl`) appear in Gemini Web & Strict shell block is bypassed (Serena v2)** | Global `~/.serena/serena_config.yml` sets `agent_interface: REPL`, wrapping file reads, edits, and the `shell` facade inside a single `serena_repl` tool. | Pass `--agent-interface tools` to `serena start-mcp-server` inside `~/.local/bin/serena-mcp` so Serena exposes ~29 granular tools separately and `agentgateway`'s `execute_shell_command` rule on `/strict/mcp` works reliably again. |

---

With Part 4 complete, the entire **Serena MCP: Local to Zero-Trust** series—spanning local LSP foundations in [Part 1](/en/blog/connect-web-ai-local-codebase-serena-mcp/), declarative OAuth 2.1 + MFA in [Part 2](/en/blog/zero-trust-serena-mcp-architecture-keycloak-iac/), edge policy enforcement + Rootless Podman loopback isolation in [Part 3](/en/blog/serena-mcp-edge-gateway-agentgateway-cloudflare-podman-loopback/), and 3-mode Bubblewrap sandboxing + Day-2 operations here—is ready for daily use and clean replication on any machine. If you work with **Astro** repositories or ever encounter venv breakage after a Linux upgrade, pair this series with [fixing Astro LSP startup failure in Serena MCP](/en/blog/fixing-astro-lsp-startup-failure-serena-mcp/) and [fixing broken Serena MCP after upgrading Fedora 44 to 45](/en/blog/fixing-broken-serena-mcp-after-fedora-python-upgrade/).
