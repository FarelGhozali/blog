---
title: "blender-mcp-web Wrapper, Gemini Web Integration, Layer C & Day-2 Runbook"
seoTitle: "Official Blender MCP #4: Wrapper, Layer C & Day-2"
description: "Official track #4 of Blender MCP: blender-mcp-web wrapper, Gemini Web OAuth, deferred Layer C playbooks (Flatpak/bwrap/VM), Day-2 runbook, and 18 fixes."
pubDate: 2026-12-31T07:42:00Z
lang: "en"
slug: "blender-mcp-web-wrapper-gemini-integration-layer-c-day2-runbook"
tags: ["mcp", "blender", "3d", "security", "zero-trust", "gemini", "keycloak", "linux", "debugging"]
series: "Blender MCP on Linux"
seriesGroup: "Official (Blender Lab)"
seriesOrder: 4
draft: false
---

In [Official #2](/en/blog/zero-trust-blender-lab-mcp-architecture-keycloak-iac/) and [Official #3](/en/blog/blender-lab-mcp-edge-gateway-agentgateway-guardrails-cloudflare/), we built Layer A (Keycloak 26.1 OAuth 2.1 + MFA, `agentgateway` v1.9, blocking `*_for_cli`, and 2-layer `mcpGuardrails`) and Layer B (single-level Cloudflare Tunnel route + `/admin` WAF + `pasta` loopback `169.254.1.3`).

This closing installment of the **Official (Blender Lab) track** in **Blender MCP on Linux** is designed as your **bookmarkable Day-2 operations reference**:

1. **Host Unit (`~/.local/bin/blender-mcp-web`):** Loopback-only launcher (`127.0.0.1:8003`, unlimited by default + optional `--ttl`) with a 7-point automated preflight check.
2. **Gemini Web Integration (and Other Web AI Clients):** Exact click order to avoid `redirect_uri` errors, live `kcadm.sh` updates, multi-account / Claude / ChatGPT support, and 3 live functional + guardrail penetration tests.
3. **Layer C (Deferred Option):** Honest residual risk matrix, 4 mandatory compensating controls, and 3 future upgrade playbooks (Hardened Flatpak, `bwrap`, Dedicated VM).
4. **Day-2 Operations Runbook & 18-Issue Troubleshooting Matrix:** Daily start/stop workflow, switching Web ↔ CLI, and proven fixes for every real-world snag.

---

## Host Unit: `~/.local/bin/blender-mcp-web` Wrapper Script

### 1. Why Use the `blender-mcp-web` Wrapper?

Mirroring `~/.local/bin/serena-mcp` from [Serena MCP Part 4](/en/blog/serena-mcp-bwrap-sandbox-gemini-integration-day2-runbook/), **`blender-mcp-web`** replaces the verbose `uv --directory ... --port 8003` command with three practical safeguards:

1. **Always binds `127.0.0.1:8003`:** Prevents the classic trap of running the old `--port 8000` command (which makes `agentgateway` fail with `Connection refused` and Gemini Web show *"The MCP server could not be reached"*).
2. **Unlimited by Default + Optional `--ttl`:** Runs without a timer by default so long modeling sessions are never interrupted mid-edit (press `Ctrl+C` when finished), while still offering `--ttl <duration>` (`timeout --foreground`) whenever you want an automatic safety cutoff.
3. **7-Point Automated Preflight Check:** Verifies `pyproject.toml`, `uv`, port `8003` availability, conflicting `blender-mcp` CLI processes (with a strict regex `'(^|[/[:space:]])blender-mcp([[:space:]]|$)'` that **never self-matches** `blender-mcp-web`), Blender's add-on socket `127.0.0.1:9876`, Podman `pasta 169.254.1.3` mapping, and all 4 Hub containers.

### 2. Install the Script

Save the script below (replace `blender.yourdomain.com` with your domain) and make it executable:

```bash title="~/.local/bin/blender-mcp-web"
#!/usr/bin/env bash
set -euo pipefail

BIND_HOST="127.0.0.1"
PORT="8003"
TTL=""
BLENDER_SOCKET_PORT="9876"
MCP_DIR="${BLENDER_MCP_DIR:-$HOME/Documents/GitHub/blender_mcp/mcp}"
CHECK_ONLY="false"

usage() {
  cat <<'EOF'
Usage:
  blender-mcp-web                         # Default: 127.0.0.1:8003, unlimited (Ctrl+C to stop)
  blender-mcp-web --ttl 60m               # Optional: enable auto-kill timer (e.g. 30m, 1h, 2h)
  blender-mcp-web --port 8003             # Override local HTTP port
  blender-mcp-web --dir /path/to/mcp      # Override blender_mcp/mcp directory
  blender-mcp-web --check                 # Run 7-point preflight check only
  blender-mcp-web -h | --help             # Show this help message

Security Notes:
  - Bound strictly to 127.0.0.1 (reached by agentgateway via pasta 169.254.1.3).
  - Layer C (OS Sandbox) is deferred: NEVER click "Always allow" on untrusted
    third-party .blend files, and press Ctrl+C when finished.
EOF
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --ttl) TTL="$2"; shift 2 ;;
    --no-ttl) TTL=""; shift ;;
    --dir) MCP_DIR="$2"; shift 2 ;;
    --check) CHECK_ONLY="true"; shift ;;
    -h|--help) usage ;;
    *) echo "Unknown argument: $1" >&2; usage ;;
  esac
done

echo "=== Preflight Check: Official Blender Lab MCP (Zero-Trust Hub) ==="
WARN_COUNT=0

# 1. Verify blender_mcp/mcp directory
if [[ ! -f "$MCP_DIR/pyproject.toml" ]]; then
  echo "[FAIL] pyproject.toml not found in: $MCP_DIR" >&2
  echo "       Ensure path points to the 'blender_mcp/mcp' subdirectory." >&2
  exit 1
fi
echo "[OK]   MCP source found: $MCP_DIR"

# 2. Verify uv is available
if ! command -v uv >/dev/null 2>&1; then
  echo "[FAIL] 'uv' command not found in PATH." >&2
  exit 1
fi
echo "[OK]   uv available: $(command -v uv)"

# 3. Verify target HTTP port is free
if ss -tln | grep -qE "[:.]${PORT}[[:space:]]"; then
  echo "[FAIL] Port ${PORT} is already in use! Inspect with: ss -tlnp | grep ${PORT}" >&2
  exit 1
fi
echo "[OK]   Loopback port ${BIND_HOST}:${PORT} is free"

# 4. Check for other blender-mcp processes (strict regex avoids self-matching blender-mcp-web)
if pgrep -f '(^|[/[:space:]])blender-mcp([[:space:]]|$)' >/dev/null 2>&1; then
  echo "[WARN] Another blender-mcp process is running (possibly OpenCode/Antigravity CLI)."
  echo "       Avoid running CLI and HTTP clients concurrently against Blender socket :${BLENDER_SOCKET_PORT}!"
  WARN_COUNT=$((WARN_COUNT + 1))
else
  echo "[OK]   No conflicting blender-mcp processes found"
fi

# 5. Check whether Blender GUI add-on socket :9876 is listening
if ss -tln | grep -qE "127\.0\.0\.1:${BLENDER_SOCKET_PORT}[[:space:]]"; then
  echo "[OK]   Blender Lab add-on listening on 127.0.0.1:${BLENDER_SOCKET_PORT}"
else
  echo "[WARN] Blender socket 127.0.0.1:${BLENDER_SOCKET_PORT} not detected!"
  echo "       Open Blender 5.1+ -> press 'N' -> Blender Lab tab -> click Start/Connect."
  WARN_COUNT=$((WARN_COUNT + 1))
fi

# 6. Check Podman pasta host-loopback mapping (169.254.1.3)
if ps -ef | grep -q "[p]asta.*--map-host-loopback 169.254.1.3"; then
  echo "[OK]   Podman pasta mapping active (--map-host-loopback 169.254.1.3)"
else
  echo "[WARN] pasta mapping 169.254.1.3 not detected! Ensure Stack 1 & 2 are running."
  WARN_COUNT=$((WARN_COUNT + 1))
fi

# 7. Check Zero-Trust Hub containers
if command -v podman >/dev/null 2>&1; then
  RUNNING_CT=$(podman ps --format '{{.Names}}' 2>/dev/null || true)
  for ct in kc-postgres keycloak agentgateway cloudflared; do
    if echo "$RUNNING_CT" | grep -qx "$ct"; then
      echo "[OK]   Container '$ct' is running"
    else
      echo "[WARN] Container '$ct' is not running!"
      WARN_COUNT=$((WARN_COUNT + 1))
    fi
  done
fi

if [[ "$CHECK_ONLY" == "true" ]]; then
  echo "=== Preflight finished (Warnings: $WARN_COUNT) ==="
  exit 0
fi

echo "------------------------------------------------------------------"
echo "Local Endpoint : http://${BIND_HOST}:${PORT}/ (Root Path)"
echo "Public Endpoint: https://blender.yourdomain.com/blender/mcp (via agentgateway)"
echo "Layer A        : Keycloak OAuth 2.1 + MFA + Guardrails ACTIVE"
echo "Layer C        : DEFERRED (Native Blender — never 'Always allow' on untrusted .blend)"
echo "------------------------------------------------------------------"

CMD=(uv --directory "$MCP_DIR" run blender-mcp --transport http --host "$BIND_HOST" --port "$PORT")

if [[ -z "$TTL" ]]; then
  echo "[MODE: UNLIMITED] Running without a time limit (press Ctrl+C when finished)."
  exec "${CMD[@]}"
else
  echo "[MODE: AUTO-KILL] Server will stop automatically after: $TTL (or press Ctrl+C)."
  exec timeout --foreground "$TTL" "${CMD[@]}"
fi
```

Make it executable and test preflight:

```bash
chmod +x ~/.local/bin/blender-mcp-web
blender-mcp-web --check
```

### 3. Flags, Environment Variables & Daily Examples

| Flag / Variable | Default | Purpose |
| :--- | :--- | :--- |
| *(no arguments)* | `127.0.0.1:8003`, **unlimited** | Launches the HTTP MCP server without a time limit until `Ctrl+C`. |
| `--ttl <duration>` | *(disabled)* | Optional: enables auto-kill (`timeout` syntax: `30m`, `1h`, `2h`). |
| `--no-ttl` | *(already default)* | Explicitly keeps unlimited mode (backward-compatible flag). |
| `--port <PORT>` | `8003` | Overrides the local loopback HTTP port. |
| `--dir <PATH>` | `~/Documents/GitHub/blender_mcp/mcp` | Overrides the `blender_mcp/mcp` source directory. |
| `--check` | `false` | Runs the 7-point preflight check without starting the server. |
| `BLENDER_MCP_DIR` *(env)* | `$HOME/Documents/GitHub/blender_mcp/mcp` | Overrides the MCP directory via environment variable. |
| `BLENDER_MCP_HOST` / `BLENDER_MCP_PORT` *(env)* | `localhost` / `9876` | Built-in `blmcp` (`connection.py`) env vars for custom Blender socket targets (e.g., a VM). |

```bash title="Daily blender-mcp-web Commands"
# 1. Standard daily run (port 127.0.0.1:8003, unlimited)
blender-mcp-web

# 2. Check all 7 prerequisites (:9876 socket, pasta, 4 containers) without starting server
blender-mcp-web --check

# 3. Optional: enable 60-minute auto-kill timer
blender-mcp-web --ttl 60m

# 4. Manual alternative without wrapper (MUST use --port 8003, NOT 8000!)
uv --directory ~/Documents/GitHub/blender_mcp/mcp run blender-mcp --transport http --host 127.0.0.1 --port 8003
```

Preflight statuses: **`[OK]`** ready, **`[WARN]`** server still starts but inspect the warning (e.g., Blender add-on stopped or CLI running), **`[FAIL]`** exits early to avoid misconfiguration. If `command not found` occurs, add `export PATH="$HOME/.local/bin:$PATH"` to `~/.bashrc` or `~/.zshrc`.

---

## Gemini Web & Multi-Client Integration

### 1. Custom Connector Fields

| Gemini Web Form Field | Value |
| :--- | :--- |
| **MCP Server URL** | `https://blender.yourdomain.com/blender/mcp` |
| **Client ID** | `mcp-blender-client` |
| **Client Secret** | `MCP_BLENDER_CLIENT_SECRET` from `identity/.env` |

### 2. Exact Click Sequence (Zero `redirect_uri` Errors)

> [!IMPORTANT] Gemini Web `redirect_uri` Hash Is Unique Per (Google Account + Subdomain)
> The `user_bound_custom-mcp-<hash>` for `blender.yourdomain.com` is **always different** from `serena.yourdomain.com`. Always type the final URL first before copying the redirect URI.

1. Ensure the Blender Lab add-on is listening on `127.0.0.1:9876` and `blender-mcp-web` is running in your terminal.
2. Open **`https://gemini.google.com/customize/connectors`** → **+ Custom** / **Connect to an MCP server**.
3. **Enter the final `MCP Server URL`** (`https://blender.yourdomain.com/blender/mcp`), **then** click **Copy redirect URI**.
4. Register that exact `redirect_uri` in live Keycloak via `kcadm.sh`, then copy it into `identity/realm-mcp.template.json` and re-run `./render-realm.sh`:

```bash title="Update redirectUris Live in Keycloak"
REDIRECT_URI="https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<blender-subdomain-hash>"

podman exec -e REDIRECT_URI="$REDIRECT_URI" keycloak sh -e -c '
  KCADM="/opt/keycloak/bin/kcadm.sh"
  $KCADM config credentials --server http://127.0.0.1:8080 --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" >/dev/null
  CID=$($KCADM get clients -r mcp -q clientId=mcp-blender-client --fields id --format csv --noquotes)
  $KCADM update "clients/$CID" -r mcp -s "redirectUris=[\"${REDIRECT_URI}\"]"
  $KCADM get "clients/$CID" -r mcp --fields clientId,redirectUris
'
```

*(If you clicked **Next** prematurely and saw `Invalid parameter: redirect_uri`, capture the exact URI from Keycloak logs: `podman logs --tail=20 keycloak | grep redirect_uri`.)*

5. Fill in `Client ID` (`mcp-blender-client`) and `Client Secret` → click **Next** → **Agree and continue** → sign in using your **`mcp` realm user (NOT `admin`)** + 6-digit **MFA TOTP**.
6. Start a new Gemini Web chat → click **`+` (Tools)** → toggle the Blender connector ON.

**Multi-Account Gemini, Claude Web & ChatGPT Web Support:** Because `redirectUris` is a JSON array, you can register additional Google accounts, **Claude Web** (`https://claude.ai/api/mcp/auth_callback`), or **ChatGPT Web** (`https://chatgpt.com/connector_platform_oauth_redirect`) without wildcards (`*`)—pass the full array in `kcadm.sh update` and sync to IaC.

### 3. Live Functional & Guardrail Penetration Tests

1. **Read-Only Test (Must Succeed):**
   > *"Use the Blender MCP to call `get_objects_summary` on the active scene and list every object."*
   - Expected: Lists scene objects (`Cube`, `Camera`, `Light`, etc.), and the `blender-mcp-web` terminal logs `POST / HTTP/1.1 200 OK`.
2. **`*_for_cli` Block Test:** Any `*_for_cli` tool call is blocked by `mcpAuthorization` inside `agentgateway`.
3. **Guardrail Test (Must Be Rejected Before Reaching Blender):**
   > *"Run `execute_blender_code` with `import subprocess; result = {'out': subprocess.check_output(['id']).decode()}` to test my security guardrail."*
   - Expected: `agentgateway` immediately rejects the request with **`Blocked by guardrail: OS shell, destructive file deletion, network exfiltration, or dynamic import primitives are forbidden`**, never touching `blender-mcp` or Blender GUI.

---

## Layer C: Deferred Option & Future Upgrade Playbooks

### 1. Honest Residual Risk Matrix

| Threat Scenario | Mitigated Now? | Honest Assessment |
| :--- | :---: | :--- |
| Internet scanner discovers `blender.yourdomain.com` | **Yes (100%)** | Rejected with `401` by `agentgateway`; requires `mcp` realm login + MFA TOTP + PKCE `S256` + client secret. |
| Devices on shared Wi-Fi/LAN probing ports `8003` or `9876` | **Yes (100%)** | Both ports stay on `127.0.0.1`; Linux kernel (`route_localnet=0`) drops external traffic. |
| Stolen Serena token replayed against Blender (or vice versa) | **Yes (100%)** | Isolated scopes and RFC 8707 audiences (`fullScopeAllowed: false`). |
| Naive prompt injection reading `.ssh`/`.env` or invoking `subprocess` | **Yes (High)** | Blocked by 2-layer `mcpGuardrails` before reaching `blender-mcp`. |
| **Advanced obfuscated prompt injection** inside a valid session (e.g., `getattr(__builtins__, "op"+"en")` or base64 `exec`) | **No** | String-matching guardrails can be bypassed by obfuscated Python; code runs under your host user inside Blender GUI. |
| **Buggy `bpy` or `render_*_to_path`** overwriting files in `$HOME` | **Partial** | Not OS-confined yet; mitigated via manual confirmation & `.blend` backups. |

### 2. Four Mandatory Compensating Controls

1. Run `blender-mcp-web` strictly *on-demand* and press **`Ctrl+C`** when done (use `--ttl 60m` if you might forget).
2. **Never click *"Always allow"* on `execute_blender_code`** when opening untrusted third-party `.blend` files (risk of indirect prompt injection via object names or text blocks).
3. Back up important `.blend` files before long generative modeling sessions.
4. Disable **Auto Run Python Scripts** under **Edit > Preferences > Save & Load**.

### 3. Three Layer C Upgrade Paths

#### Path C1 — Hardened Flatpak (Best Balance on a Single-GPU Workstation)

Flatpak uses `bwrap` natively while automatically handling GPU/NVIDIA drivers, audio, and display sockets. Auditing the official source (`blmcp/tools/get_screenshot_of_area_as_image_toolcode.py`) proves that unlike community `mcp-for-blender` (which broke viewport screenshots inside Flatpak over shared `/tmp` files), **Official Blender Lab MCP encodes PNG screenshots as `base64` inside Blender and streams them back over TCP socket `:9876`**—so screenshots work cleanly inside a hardened Flatpak sandbox:

```bash
flatpak install -y flathub org.blender.Blender
mkdir -p ~/blender-mcp-workspace
flatpak override --user \
  --nofilesystem=host \
  --nofilesystem=home \
  --filesystem=~/blender-mcp-workspace:create \
  --share=network \
  org.blender.Blender

# Verify (filesystems should list ONLY ~/blender-mcp-workspace:create):
flatpak info --show-permissions org.blender.Blender | grep filesystems
```

*(Flatpak stores configuration separately under `~/.var/app/org.blender.Blender/config/blender/`, so reinstall the Blender Lab add-on, enable Allow Online Access, and keep `.blend` files in `~/blender-mcp-workspace`.)*

#### Path C2 — `bwrap` Around `blender-mcp` (If Re-Enabling `*_for_cli`)

If you later re-enable the 6 `*_for_cli` tools for headless `.blend` auditing, wrap `blender-mcp` in `bwrap` (mirroring `serena-mcp --strict`) with `--ro-bind "$BLEND_DIR" "$BLEND_DIR"`. *(This isolates `*_for_cli` only, not `execute_blender_code` inside Blender GUI.)*

#### Path C3 — Dedicated VM (Maximum Isolation)

Run Blender inside a VM (Proxmox VE / QEMU-KVM), then either point `agentgateway` to `http://<VM-Tailscale-IP>:8003/` or run `BLENDER_MCP_HOST=<VM-Tailscale-IP> BLENDER_MCP_PORT=9876 blender-mcp-web` on the host.

---

## Day-2 Operations Runbook

### Daily Operating Lifecycle (Local CLI vs. Remote Gemini Web)

```mermaid
stateDiagram-v2
    [*] --> Idle : Blender closed / Add-on stopped

    Idle --> BlenderReady : Launch Blender 5.1+ Native<br/>(N -> Blender Lab -> Start Socket :9876)

    BlenderReady --> LocalCLI : Run opencode / agy (stdio)<br/>[Local Client Active]
    LocalCLI --> BlenderReady : Close CLI session<br/>(Stop local blender-mcp process)

    BlenderReady --> RemoteWeb : Run blender-mcp-web<br/>(127.0.0.1:8003, unlimited default)<br/>[Ensure Stack 1 & 2 UP]
    RemoteWeb --> ActiveGemini : Toggle Blender Connector ON in Gemini Web
    ActiveGemini --> RemoteWeb : Finish prompt / pause work
    RemoteWeb --> BlenderReady : Press Ctrl+C (or optional --ttl expires)<br/>(Port 8003 closed)

    note right of LocalCLI
        SINGLE-CLIENT DISCIPLINE:
        Avoid running CLI (opencode / agy) alongside
        blender-mcp-web (HTTP) to prevent race conditions
        on Blender's main thread and scene state.
    end note
```

### 1. Starting a Daily Blender Session via Gemini Web

```bash
# 1. Ensure Stack 1 & Stack 2 are UP (strict order: identity -> mcp-edge; skip if already running)
cd ~/app-service/web-mcp/identity && podman compose up -d
cd ~/app-service/web-mcp/mcp-edge && podman compose up -d

# 2. Launch Blender 5.1+ Native -> press 'N' -> Blender Lab tab -> click Start/Connect (127.0.0.1:9876)

# 3. Ensure no local CLI (opencode / agy) is active against Blender, then run:
blender-mcp-web
# (Optional timer: blender-mcp-web --ttl 60m)
```

Once running, open a new Gemini Web chat → click **`+` (Tools)** → toggle the Blender connector ON. To watch live JWT validation and guardrail events, run `podman logs -f agentgateway` in another terminal tab.

### 2. Teardown, Switching Clients & 10-Second Health Check

- **Daily shutdown:** Press **`Ctrl+C`** in the `blender-mcp-web` terminal (port `8003` closes immediately). Stack 1 & 2 are lightweight and safe to leave on standby for Serena.
- **Full Hub shutdown (reverse order `mcp-edge` → `identity`):** Run `podman compose stop` in each directory *(never `down -v` in `identity/`)*.
- **Switching Gemini Web ↔ CLI (`agy` / `opencode`):** Stop `blender-mcp-web` before starting CLI sessions, and close CLI sessions before launching `blender-mcp-web`.
- **Serena + Blender Simultaneously in Gemini Web:** Fully supported—separate host ports (`8001`/`8002` vs. `8003`), subdomains, scopes, and OAuth clients sharing one Hub.
- **10-second health check:**
  ```bash
  podman ps --filter "name=kc-postgres|keycloak|agentgateway|cloudflared"
  blender-mcp-web --check
  ss -tlnp | grep -E "8001|8002|8003|9876"
  ```
- **Local Admin Consoles:** Keycloak Admin Console `http://127.0.0.1:8010/admin` (`master` realm, `admin` user) and Agentgateway Admin UI `http://127.0.0.1:15000/`.

---

## Real-World Troubleshooting Matrix (18 Field Issues)

| # | Symptom / Error | Root Cause | Definitive Fix |
| :-: | :--- | :--- | :--- |
| 1 | **Gemini Web reports *"The MCP server could not be reached"* even though `uv` & Blender are running** (`agentgateway` logs show valid `jwt.sub` then `status=500` + `Connection refused`) | `blender-mcp` was launched with the legacy **`--port 8000`** command while `agentgateway` forwards to **port `8003`**. | Press `Ctrl+C` on the port `8000` process, then run **`blender-mcp-web`** (defaults to `127.0.0.1:8003`) or pass `--port 8003`. |
| 2 | **`sh: awk: command not found`** during `kcadm.sh` live sync | Official `quay.io/keycloak/keycloak:26.1` UBI micro image omits `awk`. | Use the pure POSIX `sh` (`while IFS=, read -r id name`) script in [Official #2](/en/blog/zero-trust-blender-lab-mcp-architecture-keycloak-iac/). |
| 3 | **`executable file 'agentgateway' not found in $PATH`** on `--validate-only` | Binary inside the container lives at `/app/agentgateway`. | Run `podman exec agentgateway /app/agentgateway --validate-only -f /etc/agentgateway/config.yaml`. |
| 4 | **`executable file 'sh' not found in $PATH`** when testing via `cloudflared` | `cloudflare/cloudflared:latest` is a *distroless* image. | Test `169.254.1.3:8003` using `podman exec keycloak bash -c 'exec 3<>/dev/tcp/...'`. |
| 5 | **`blender-mcp-web` always prints `[WARN]` conflicting process** when no CLI is running | Naive `pgrep -f "blender-mcp"` self-matches `blender-mcp-web`. | Use the strict regex `pgrep -f '(^|[/[:space:]])blender-mcp([[:space:]]|$)'`. |
| 6 | **`attributes: {}` appears empty** in `kcadm.sh get ... --fields ...,attributes` | `--fields` strips nested map properties in `kcadm.sh`. | Run `kcadm.sh get clients/$CID -r mcp` **without** `--fields`. |
| 7 | **`HTTP/2 404 Not Found`** forwarded from `agentgateway` to `blender-mcp` | `targets[].mcp.host` points to `/mcp` instead of root `/`. | Set `host: "http://169.254.1.3:8003/"`, validate, and restart `agentgateway`. |
| 8 | **`HTTP/2 421 Invalid Host header`** or **`/.well-known/...` returns `404`** | Upstream `Host` header rewrite missing in `agentgateway`, or legacy custom HTTP Host Header left in Cloudflare Tunnel. | Clear HTTP Host Header in Cloudflare Tunnel and set `requestHeaderModifier: { set: { Host: "localhost:8003" } }` in `config.yaml`. |
| 9 | **New client missing in Keycloak after editing `realm-mcp.template.json`** | `--import-realm` uses `IGNORE_EXISTING` once realm `mcp` exists in PostgreSQL. | Run the live `kcadm.sh` sync script (NEVER run `podman compose down -v`). |
| 10 | **Secret in `import/realm-mcp.json` stays literal `${MCP_BLENDER_CLIENT_SECRET}`** | Variable missing from `envsubst` whitelist in `identity/render-realm.sh`. | Add `${MCP_BLENDER_CLIENT_SECRET}` to the `envsubst` list and re-run `./render-realm.sh`. |
| 11 | **`Invalid scopes: mcp:blender offline_access`** in Gemini Web | `offline_access` missing from `optionalClientScopes` or user `realmRoles`. | Add `offline_access` to both the client and user. |
| 12 | **`Invalid parameter: redirect_uri`** on Keycloak login | `user_bound_custom-mcp-<hash>` differs from Serena's subdomain hash. | Capture exact URI via `podman logs --tail=20 keycloak \| grep redirect_uri`, update via `kcadm.sh`, and sync IaC. |
| 13 | **`This MCP server is already connected.`** in Gemini Web | Two connectors registered under the same hostname. | Use distinct 1-level subdomains (`blender.` vs. `blender-ro.`). |
| 14 | **`502 Bad Gateway` / timeout to `169.254.1.3:8003`** | `blender-mcp-web` is stopped, or `pasta` is missing `--map-host-loopback 169.254.1.3`. | Run `blender-mcp-web --check`; if `pasta` lacks the flag, stop all containers and restart Podman Desktop. |
| 15 | **Connector linked, but Blender tools fail (`Connection refused` `:9876`)** | Add-on not started in Blender's `N` sidebar, or CLI conflict. | Click **Start/Connect** in Blender and verify `ss -tlnp \| grep 9876`. |
| 16 | **`Online access must be enabled in the system preferences`** | Blender's offline-first setting blocks the add-on server. | Enable **Edit > Preferences > System > Network > Allow Online Access** and save preferences. |
| 17 | **`Blocked by guardrail: ...`** on a legitimate Blender script (*false positive*) | Script matches a keyword blocked in `mcpGuardrails`. | Inspect `podman logs --tail=30 agentgateway`, adjust the script or guardrail expression → `--validate-only` → restart `agentgateway`. |
| 18 | ***"Blender Is Not Responding"* dialog or session stalls > 100 s** | Main thread blocked >5 s on GNOME Wayland or exceeds Cloudflare's ~100 s timeout. | Click **Wait**, set `gsettings set org.gnome.mutter check-alive-timeout 30000`, and avoid heavy Cycles renders over MCP. |
