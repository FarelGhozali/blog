---
title: "Official Blender Lab MCP on Linux: OpenCode, Antigravity & Gemini"
seoTitle: "Blender Lab MCP Linux: OpenCode, Antigravity & Gemini"
description: "Guide to integrating Blender Lab's official MCP server on Linux with OpenCode CLI, Antigravity CLI (stdio), and Gemini Web via Streamable HTTP and Cloudflare Tunnel."
pubDate: 2026-12-05
updatedDate: 2026-12-27
lang: "en"
slug: "official-blender-lab-mcp-linux-opencode-gemini"
tags: ["mcp", "blender", "3d", "ai-agents", "gemini", "opencode", "antigravity-cli", "cloudflare-tunnel", "linux"]
series: "Blender MCP on Linux"
seriesGroup: "Official (Blender Lab)"
seriesOrder: 1
draft: false
---

Connecting 3D creation tools like Blender to AI agents via the **Model Context Protocol (MCP)** unlocks conversational workflows for scene prototyping, material setup, and performance diagnostics. Within the Blender ecosystem today, there are two primary approaches: community implementations (`mcp-for-blender`, covered in our [community Blender MCP integration guide on Linux](/en/blog/integrasi-blender-mcp-komunitas-linux/)), and the official experimental server developed by the Blender team itself—**[Blender Lab `blender_mcp`](https://projects.blender.org/lab/blender_mcp)**.

This first part of our **Blender MCP on Linux** series focuses exclusively on **Blender Lab's official `blender_mcp`** and works across any Linux distribution (Ubuntu/Debian, Fedora, Arch, openSUSE, and Linux Mint). Compared to community implementations, the official `blender_mcp` targets **Blender 5.1 and newer** with three architectural advantages:

1. **26 Structured Tools + Integrated Python Execution:** The current official server exposes 26 purpose-built tools covering scene and object inspection (`get_objects_summary`, `get_object_detail_summary`), `.blend` file auditing (missing files, linked libraries, datablocks), bundled Blender Python API & user manual search, UI navigation, viewport/window screenshots, and Python script execution (`execute_blender_code` and `execute_blender_code_for_cli`).
2. **Built-In Native Streamable HTTP:** The `blender-mcp` server ships with native `--transport http` support out of the box, connecting directly to **Gemini Web (Custom Connectors)** over Cloudflare Tunnel without requiring an external `mcp-proxy` bridge (a similar tunnel pattern can also [connect Gemini Web to a local codebase via Serena MCP](/en/blog/connect-web-ai-local-codebase-serena-mcp/)).
3. **Multi-Client Flexibility (Local & Remote):** A single Blender add-on installation serves both low-latency terminal clients (**OpenCode CLI** and **Antigravity CLI** over `stdio`) and remote browser sessions (**Gemini Web** over HTTPS).

---

## System Architecture

The integration runs a local socket server inside your active Blender session that receives commands from an external Python MCP server process. You can use either of the following communication paths:

```mermaid
flowchart TD
    subgraph LocalClient["Path A: Local (CLI via stdio)"]
        OC["OpenCode CLI"]
        AGY["Antigravity CLI (agy)"]
    end

    subgraph RemoteClient["Path B: Remote (Gemini Web)"]
        GW["Gemini Web<br/>(Custom Connectors)"]
        CF["Cloudflare Edge<br/>(HTTPS Root Path /)"]
        CFD["cloudflared (Container)<br/>(network_mode: host)"]
    end

    subgraph Host["Local Linux Machine"]
        MCP_STDIO["blender-mcp<br/>(--transport stdio)"]
        MCP_HTTP["blender-mcp<br/>(--transport http :8000)"]
        BLD["Blender 5.1+<br/>(Official Add-on Socket)"]
    end

    OC -->|"stdio"| MCP_STDIO
    AGY -->|"stdio"| MCP_STDIO
    MCP_STDIO -->|"Local Socket"| BLD

    GW -->|"HTTPS POST / SSE (/)"| CF
    CF -->|"Encrypted Tunnel"| CFD
    CFD -->|"HTTP -> localhost:8000"| MCP_HTTP
    MCP_HTTP -->|"Local Socket"| BLD
```

> [!WARNING] Single Active Client Socket Limit
> The socket server inside the Blender add-on accepts **only one active client connection at a time**. If you previously started the HTTP server for Gemini Web (or another CLI session), stop that process first before connecting OpenCode CLI or Antigravity CLI—and vice versa.

---

## Choosing a Blender Installation Method on Linux

Before installing the add-on, verify how Blender is packaged on your Linux system. Beyond requiring **Blender 5.1 or newer**, the packaging format directly affects `/tmp` directory sharing for viewport screenshots (the `look` tool) as well as filesystem sandboxing:

| Blender Installation Method | MCP Stability | `/tmp` Access (`look` Tool) | Sandbox Isolation Level | Technical Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Native Binary (`.tar.xz` from blender.org)** | Very High *(Recommended)* | Shares `/tmp` directly with host | Low (full user permissions) | Supports the latest Blender releases (5.1+) on any Linux distro; all tools including rendering and viewport screenshots work without sandbox restrictions. |
| **Distro Package (`apt` / `dnf` / `pacman`)** | High | Shares `/tmp` directly with host | Low (full user permissions) | Managed cleanly via your distro's package manager. Run `blender --version` to verify it is at least `5.1` before using the official Blender Lab add-on. |
| **Flatpak (`org.blender.Blender`)** | Medium | Isolated (private `tmpfs`) | High (when host/home access is restricted) | Scene and material operations work normally over the socket, but the `look` tool (viewport screenshot) fails because Flatpak's internal `/tmp` is unreadable from the host. |

### Flatpak Sandbox Hardening vs. Migrating to Native / Distro Packages

1. **Locking Down the Flatpak Sandbox (Hardening):**
   By default, the Flathub `org.blender.Blender` package grants `filesystem=host` or `home`. Restrict filesystem access strictly to a dedicated workspace directory:

   ```bash
   flatpak info --show-permissions org.blender.Blender | grep filesystems
   mkdir -p ~/blender-mcp-workspace
   flatpak override --user --nofilesystem=host --nofilesystem=home --filesystem=~/blender-mcp-workspace:create org.blender.Blender
   ```

   Re-run `flatpak info --show-permissions org.blender.Blender | grep filesystems` to confirm that only `~/blender-mcp-workspace:create` is listed.

2. **Checklist When Migrating from Flatpak to Native / Distro Blender:**
   - **Check Blender Version:** Run `blender --version` after installation. If your distribution's repository still ships a version older than `5.1`, download the official `.tar.xz` archive from [blender.org](https://www.blender.org/download/).
   - **Reinstall Add-on & Re-enable System/GPU Settings:** Flatpak stores configuration under `~/.var/app/org.blender.Blender/config/blender/`, whereas native/distro builds read from `~/.config/blender/`. Reinstall the Blender Lab add-on, re-enable **Allow Online Access** (**System > Network**), and re-enable **Cycles Render Devices (GPU)**.
   - **Automatic `/tmp` Screenshot Support:** Without sandbox isolation, the `look` tool immediately works with `/tmp`.
   - **Remove the Old Flatpak Package:** Run `flatpak uninstall org.blender.Blender` so your desktop launcher does not accidentally open the older Flatpak build.

---

## Prerequisites & Installing Official Blender Lab MCP (`blender_mcp`)

### 1. Install `uv` on Linux

`uv` manages isolated Python virtual environments (`.venv`) per project without polluting your system Python environment:

```bash
# Official Astral installer (works on all Linux distributions)
curl -LsSf https://astral.sh/uv/install.sh | sh
source ~/.bashrc

# Verify installation
uv --version
```

*(Users on Arch Linux or Fedora can also install it via their native repositories such as `sudo pacman -S uv` or `sudo dnf install uv`).*

### 2. Install the Official Add-on in Blender 5.1+

> [!NOTE] Skip Extra Demo Components
> You do **not** need to install the `llama.cpp` web UI shown on the Blender Lab showcase page, as `blender_mcp` adheres to the open MCP specification and works directly with OpenCode CLI, Antigravity CLI, and Gemini Web. Likewise, ignore the `.mcpb` (*MCP Bundle*) download—we will run the server directly from the official source repository via `uv`.

1. Ensure no other MCP add-ons are enabled under **Edit > Preferences > Add-ons** to prevent socket conflicts.
2. Open the official **[Blender Lab MCP Server](https://www.blender.org/lab/mcp-server/)** page.
3. **Drag and drop** the add-on installation button from your browser into the Blender window **twice** (first to register the Blender Lab extension repository, second to install the add-on), or download the extension archive and drag and drop it directly into Blender / install it via **Edit > Preferences > Add-ons > Install from Disk**.
4. Open **Edit > Preferences > System > Network** and check **Allow Online Access**. Even though the MCP socket runs locally, Blender requires this permission to be enabled before the add-on can start its server—otherwise, attempting to start MCP displays *"Online access must be enabled in the system preferences"*.
5. Verify the official add-on is checked under **Add-ons**, then open the bottom-left menu in Preferences and click **Save Preferences**.

### 3. Clone the Official Server Repository & Build the `uv` Environment

Clone the official Blender Lab repository into your workspace:

```bash
mkdir -p ~/Documents/GitHub
cd ~/Documents/GitHub
git clone https://projects.blender.org/lab/blender_mcp.git
```

> [!IMPORTANT] The Python Project Lives Inside `blender_mcp/mcp`
> The `pyproject.toml` manifest and `blender-mcp` entrypoint reside inside the **`mcp/`** subdirectory (`blender_mcp/mcp`), not in the repository root. Always point `--directory` to that subdirectory.

Initialize the virtual environment and inspect the server CLI flags (replace `username` with your Linux username):

```bash
uv --directory /home/username/Documents/GitHub/blender_mcp/mcp run blender-mcp --help
```

The terminal output will display `--transport {stdio,http}`, `--host HOST` (default: `127.0.0.1`), and `--port PORT` (default: `8000`).

### 4. Optimize Desktop Responsiveness & Start Blender's Socket Server

If you use the **GNOME Wayland** desktop environment, GNOME displays a *"Blender Is Not Responding"* dialog whenever Blender's main thread blocks for more than 5 seconds while compiling shaders or rendering previews. Increase this timeout to 30 seconds (`30000` ms):

```bash
gsettings set org.gnome.mutter check-alive-timeout 30000
```

You should also enable GPU hardware acceleration under **Edit > Preferences > System > Cycles Render Devices** inside Blender.

Next, enable the socket server in Blender:

1. Verify that **Allow Online Access** is enabled under **Edit > Preferences > System > Network** (if unchecked, Blender blocks the server from starting with *"Online access must be enabled in the system preferences"*).
2. If using the Flatpak build, ensure network sharing is enabled:

   ```bash
   flatpak override --user --share=network org.blender.Blender
   ```

3. In Blender's main **3D Viewport**, press **`N`** to open the right-hand sidebar and select the official **Blender Lab** add-on tab.
4. Click **Start** / **Connect** to enable the server in that sidebar panel.

---

## Path A: Local Integration via `stdio` (OpenCode CLI & Antigravity CLI)

This path is recommended for daily local work because communication flows directly in memory over `stdio` with minimal latency. Pick either CLI client below depending on your workflow.

### Option A1: OpenCode CLI

#### 1. Configure `~/.config/opencode/opencode.jsonc`

Create or edit your global OpenCode configuration at `~/.config/opencode/opencode.jsonc`. Place the `"mcp"` block at the top level alongside `"$schema"` and `"provider"`, and use absolute paths without tilde (`~`) or `$HOME` variables:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "blender": {
      "type": "local",
      "command": [
        "uv",
        "--directory",
        "/home/username/Documents/GitHub/blender_mcp/mcp",
        "run",
        "blender-mcp"
      ],
      "enabled": true
    }
  }
}
```

*(Replace `username` with your Linux username. If OpenCode cannot resolve the `uv` binary, run `which uv` in your terminal and specify the full path such as `"/home/username/.local/bin/uv"`).*

#### 2. Add Project Guardrails (`AGENTS.md`) to Prevent Viewport Freezes

Create an `AGENTS.md` file in your project directory so the AI agent avoids calling viewport screenshot tools automatically after every object edit:

```markdown
# Blender MCP Rules

- Use `get_objects_summary` (or `get_scene_info` on older builds) to verify created or modified objects.
- Do not call viewport screenshot tools automatically after creating or modifying objects unless explicitly requested by the user.
- When asked to inspect the viewport visually, capture at most one screenshot per verification pass.
```

#### 3. Verify Connection & Run a Test Prompt

1. Confirm Blender is open with the official add-on connected and no Gemini Web HTTP server process is attached.
2. Launch `opencode` in your terminal and run `/mcp` to verify that the `blender` server shows as **connected** and **Enabled**.
3. Press `Esc` to return to the main prompt input in **Build** mode and send a test prompt:

   ```text
   Delete the default cube in Blender, then create a simple wooden table with 1 tabletop and 4 legs.
   ```

---

### Option A2: Antigravity CLI (`agy`)

**Antigravity CLI (`agy`)** includes built-in MCP management commands (`agy mcp add`) and lazy-loads tool schemas on demand, so registering all 26 Blender tools does not bloat your initial prompt context.

> [!IMPORTANT] Avoid the `uvx blender-mcp` Trap (Community Package)
> Blender Lab's official server is **not published on PyPI**. Running `agy mcp add blender -- uvx blender-mcp` installs the third-party community package (`ahujasid/mcp-for-blender`) instead of Blender Lab's official server. If you previously added it, remove it first with `agy mcp remove blender`.

#### 1. Register the Official Blender Lab Server in Antigravity CLI

All CLI flags (`-t`, `-e`, `-H`) must be placed **before** the server name, and use the `--` separator so arguments starting with `-` pass straight through to the `stdio` command. Choose either registration method:

* **Method 1 — From your local `git clone` (easy to update via `git pull`):**

  ```bash
  agy mcp add blender -- uv --directory "/home/username/Documents/GitHub/blender_mcp/mcp" run blender-mcp
  ```

* **Method 2 — Install as an isolated executable via `uv tool install`:**

  ```bash
  uv tool install "git+https://projects.blender.org/lab/blender_mcp.git#subdirectory=mcp"
  agy mcp add blender -- blender-mcp
  ```

  *(Ensure your `uv` bin directory—typically `~/.local/bin`—is in `$PATH` so the `blender-mcp` executable resolves).*

By default, `agy mcp add` writes to the global config at `~/.gemini/config/mcp_config.json`. To scope the server to a single workspace instead, you can define it manually in `.agents/mcp_config.json` at the project root:

```json
{
  "mcpServers": {
    "blender": {
      "command": "blender-mcp",
      "args": []
    }
  }
}
```

Verify the entry from your shell via `agy mcp list` (you can also manage it with `agy mcp enable blender`, `agy mcp disable blender`, and `agy mcp remove blender`).

#### 2. Verify in Interactive Mode & Navigate `/mcp`

1. Confirm Blender is open and the official MCP add-on server is running (default `localhost` port `9876`).
2. Start `agy` in your terminal and run `/mcp`.
3. Confirm **`✓ blender`** displays a green checkmark along with its tools (`execute_blender_code`, `get_objects_summary`, `get_screenshot_of_area_as_image`, etc.).
4. Press **`Esc`** to dismiss the MCP server panel and return to the main chat input prompt.

*(Note: if the terminal shows a `Sign-in update needed` warning, run `/logout` and complete the browser sign-in flow again before sending prompts).*

#### 3. Prompting Without Tags (`@blender`) & Avoiding Working-Directory Bias

You do **not** need special tags like `@blender` or `/blender` (the `/` prefix is reserved for built-in CLI commands such as `/mcp` and `/logout`). Antigravity CLI selects MCP tools through intent routing combined with your active working directory context.

Watch out for **working-directory bias**: if you launch `agy` inside a web repository (such as a blog or frontend app) and prompt *"create a table"*, a coding agent can reasonably interpret that as an HTML `<table>` and write local files into your repository. Follow three simple habits to keep prompts aimed strictly at Blender:

1. **Launch from a dedicated workspace directory:**

   ```bash
   mkdir -p ~/blender-work && cd ~/blender-work && agy
   ```

2. **State the Blender MCP context explicitly** in your prompt, including dimensions and a viewport screenshot check:

   ```text
   In the currently open Blender scene (using the blender MCP server), delete the default Cube and build a minimalist wooden table measuring 120x60x75 cm with a 3 cm tabletop (subtle bevel), 4 slightly splayed cylindrical legs, and a warm brown wood material. Do not create any files in the local directory. When finished, capture a 3D Viewport screenshot to verify proportions.
   ```

3. **Use approval prompts as a safety net:** When a confirmation dialog appears, inspect the tool name. If it attempts to invoke a local file writer instead of a `blender` tool, reject it and clarify your prompt.

#### 4. Tool Permissions & Per-Session Auto-Approve for Long Generations

By default, Antigravity CLI runs in *Ask* mode, prompting for confirmation before executing tools. When generating complex 3D scenes that take longer and you want to step away from the keyboard, choose the permission tier that fits your risk tolerance:

| Approval Approach | Permission Scope | Risk Level | Best For |
| :--- | :--- | :--- | :--- |
| **Choose *Always allow* in the permission dialog** | Per invoked tool (typically 2–3 core Blender tools) | Low–Medium | Quick interactive runs without editing config files |
| **Policy rule `mcp(blender/*)`** | All tools under the `blender` server only (local file & shell tools remain *Ask*) | Medium | Regular Blender MCP workflows with scoped permissions |
| **Per-session flag `agy --dangerously-skip-permissions`** | All tools auto-approved **for that single session only** | High | Long unattended generation runs inside an isolated empty folder |

Because `--dangerously-skip-permissions` applies **only to the current session** (your next plain `agy` launch automatically reverts to standard *Ask* mode), you can wrap it in a dedicated shell alias in `~/.bashrc` or `~/.zshrc` that always starts inside an isolated directory:

```bash
alias agy-blender='mkdir -p ~/blender-work && cd ~/blender-work && agy --dangerously-skip-permissions'
```

*(For finer-grained temporary overrides that are never persisted globally, `agy` also supports `--settings` to inject a session-only JSON settings object).*

> [!WARNING] Risks of Unattended Python Execution (`execute_blender_code`)
> The official Blender MCP's `execute_blender_code` tool runs arbitrary Python inside Blender's process (with access to system modules like `os` and `subprocess`). Always back up your `.blend` file before leaving an unattended auto-approved session, and avoid running `--dangerously-skip-permissions` inside sensitive repositories.

---

## Path B: Remote Integration with Gemini Web via Cloudflare Tunnel (Native HTTP)

Gemini Web's **Custom Connectors** feature requires a public HTTPS endpoint supporting the **Streamable HTTP** specification. Because the official `blender_mcp` server natively supports `--transport http`, no `mcp-proxy` wrapper is necessary.

> [!WARNING] Public Session Security Notice
> An MCP server has direct control over your active Blender session. Never leave the HTTP server or Cloudflare Tunnel running permanently. Start them only for active working sessions and shut them down immediately afterward, or protect your subdomain with **Cloudflare Zero Trust (Access)** authentication policies.

### 1. Configure the `cloudflared` Container with Compose

Use `network_mode: host` in `compose.yml` so the `cloudflared` container can reach `127.0.0.1:8000` directly on the Linux host without bridge network isolation or firewall (`firewalld` / `ufw`) issues:

```yaml
services:
  cloudflared:
    image: cloudflare/cloudflared:latest
    container_name: cloudflared
    network_mode: host
    restart: unless-stopped
    command: tunnel --no-autoupdate run
    environment:
      - TUNNEL_TOKEN=${TUNNEL_TOKEN}
```

Start the container using Docker Compose or Podman Compose:

```bash
docker compose up -d --force-recreate
# Or with Podman:
podman compose up -d --force-recreate
```

### 2. Configure the Public Route & HTTP Host Header in Cloudflare

1. Open **Cloudflare Zero Trust Dashboard > Networks > Tunnels**, select your active tunnel, and open the **Routes (Published application routes)** tab.
2. Click **Add a published application route** and configure:
   - **Subdomain:** `blender-mcp`
   - **Domain:** `<yourdomain>.com`
   - **Service Type:** `HTTP`
   - **URL:** `localhost:8000`
3. Expand **Additional application settings > HTTP Settings** and set:
   - **HTTP Host Header:** `localhost:8000`
4. Click **Save**. *(Optional: verify **Bot Fight Mode** under **Security > Bots** is turned Off so requests from Google's servers are not blocked).*

> [!IMPORTANT] HTTP Host Header Override & Root Path (`/`) Are Mandatory
> Without setting `HTTP Host Header: localhost:8000`, the MCP server rejects public domain headers with **`HTTP/2 421 Invalid Host header`** due to built-in DNS rebinding protection. Additionally, unlike community servers that mount under `/mcp`, **the official Blender Lab server serves HTTP directly at the root path (`/`)**.

### 3. Start the Native HTTP Server & Verify the Endpoint

Ensure Blender's sidebar add-on is connected, then start the server in HTTP mode on your Linux host (replace `username` with your Linux username):

```bash
uv --directory /home/username/Documents/GitHub/blender_mcp/mcp run blender-mcp --transport http --host 127.0.0.1 --port 8000
```

From a second terminal tab, test the public endpoint directly at the root path (without `/mcp`):

```bash
curl -i https://blender-mcp.<yourdomain>.com
```

The server should respond with **`HTTP/2 406 Not Acceptable`** and the JSON-RPC message `"Not Acceptable: Client must accept text/event-stream"`. This confirms end-to-end connectivity from the public internet to your local `blender-mcp` process.

### 4. Connect in Gemini Web

1. Open the **[Google Gemini Custom Connectors](https://gemini.google.com/customize/connectors)** page and click **+ Custom**.
2. Enter your root endpoint URL without `/mcp` in the **MCP Server URL** field:
   `https://blender-mcp.<yourdomain>.com`
3. Click **Next** and confirm the connector prompt.
4. Start a new Gemini Web chat session, click the **`+` (Tools)** icon in the prompt box, and toggle on your Blender MCP connector.
5. Send a 3D modeling prompt. If Gemini initially reports that the server is disconnected due to web UI handshake caching, resend the prompt 1–2 times while watching for `POST / HTTP/1.1 200 OK` logs in your terminal.
6. When the tool permission card appears, select **Always allow** for the session so multi-step tool chains do not stall and hit Cloudflare's ~100-second HTTP timeout.

---

## Daily Operational SOP & Troubleshooting

### Session Startup & Shutdown Sequence

- **Starting a Working Session:**
  1. Open Blender > press `N` > open the official Blender Lab add-on tab > enable the socket connection.
  2. For **OpenCode CLI** or **Antigravity CLI**: ensure no Gemini Web HTTP server or other CLI client is attached, then launch `opencode` or `agy` (ideally from an isolated workspace such as `~/blender-work`).
  3. For **Gemini Web**: run `blender-mcp --transport http --host 127.0.0.1 --port 8000` and confirm the `cloudflared` container is running.
- **Ending a Working Session (Required for Gemini Web):**
  1. Press `Ctrl+C` in the terminal running the HTTP server.
  2. Stop the tunnel container (`docker compose down` / `podman compose down`) or disable the subdomain route in the Cloudflare dashboard.

### Troubleshooting Guide

| Symptom / Error Message | Root Cause | Solution |
| :--- | :--- | :--- |
| **`Online access must be enabled in the system preferences`** when starting the MCP server in Blender | Blender's offline-first security default still blocks extension network/socket access (or Blender was launched with `--offline-mode`). | Open **Edit > Preferences > System > Network**, check **Allow Online Access**, click **Save Preferences**, and start the MCP server again (ensure Blender was not launched with `--offline-mode`). |
| **`error: Failed to spawn: blender-mcp` (`os error 2`)** | `--directory` in `uv` points to the parent `blender_mcp` folder instead of the `blender_mcp/mcp` subdirectory. | Point `--directory` to the full `mcp` subdirectory path (e.g., `/home/username/Documents/GitHub/blender_mcp/mcp`) containing `pyproject.toml`. |
| **`HTTP/2 404 Not Found` when hitting `/mcp`** | The official Blender Lab server serves Streamable HTTP at the root path (`/`), not `/mcp`. | Remove `/mcp` from both your `curl` URL and Gemini Web Custom Connector URL (`https://blender-mcp.<yourdomain>.com`). |
| **`HTTP/2 421 Invalid Host header`** | Built-in DNS rebinding protection rejects the public domain `Host` header forwarded by Cloudflare. | In your Cloudflare Tunnel route settings, go to **Additional application settings > HTTP Settings** and set **HTTP Host Header** to `localhost:8000`. |
| **`502 Bad Gateway` or unreachable MCP server** | The `cloudflared` container is running on a bridge network where `localhost:8000` resolves to the container itself. | Add `network_mode: host` to `compose.yml` and recreate the container with `--force-recreate`. |
| **Gemini Web UI spins (*Connecting*) > 1 minute and stalls** | The HTTP/SSE stream timed out due to delayed permission approval or Cloudflare's ~100s timeout limit. | Press `Ctrl+C`, run `pkill -f blender-mcp`, toggle *Disconnect* then *Connect* in Blender, restart the server, and choose **Always allow** in a new chat. |
| **Gemini Web says "not connected" despite `POST 200 OK` logs** | The connector toggle is off in the new chat's `+` menu, or initial UI handshake caching occurred. | Ensure the connector toggle is enabled under `+` in the prompt bar, then resend your prompt 1–2 times until the permission card appears. |
| **`Error capturing screenshot: Screenshot file was not created`** | Blender is running inside Flatpak, isolating `/tmp` from the host filesystem. | Switch to the Native (`.tar.xz`) or distro package (`5.1+`) build, or instruct the agent to rely on `get_scene_info` instead of calling `look`. |
| ***"Blender Is Not Responding"* dialog during preview renders** | Blender's main UI thread blocks briefly while compiling shaders for the `look` tool. | Click **Wait** (never *Force Quit*), set `gsettings set org.gnome.mutter check-alive-timeout 30000` (on GNOME), and limit `look` calls. |
| **MCP server missing from OpenCode's `/mcp` menu** | The `"mcp"` block is nested inside `"provider"`, uses `"mcpServers"`, or uses `~` / `$HOME`. | Move `"mcp"` to the root level of `opencode.jsonc` alongside `"$schema"` and use an absolute `/home/...` path. |
| **Add-on or GPU settings missing after migrating from Flatpak to Native/Distro** | Native/distro Blender reads `~/.config/blender/`, separate from Flatpak's `~/.var/app/...` directory. | Reinstall the Blender Lab add-on, re-enable **Allow Online Access** (**System > Network**) and **Cycles Render Devices (GPU)** in Blender, then click **Save Preferences**. |
| **Flag parsing error when running `agy mcp add`** | Flags (`-t`, `-e`, `-H`) were placed after `<name>`, or a `stdio` command with `-` flags omitted `--`. | Place all CLI flags before `<name>` and insert `--` before the server command, e.g. `agy mcp add blender -- uv --directory ... run blender-mcp`. |
| **Antigravity CLI pulled the community server via `uvx blender-mcp`** | Blender Lab's official server is not published on PyPI; the `blender-mcp` PyPI package is the community version. | Run `agy mcp remove blender`, then register the official build via `git clone` + `uv --directory .../mcp run blender-mcp` or `uv tool install "git+https://projects.blender.org/lab/blender_mcp.git#subdirectory=mcp"`. |
| **Antigravity CLI generates local HTML/code instead of 3D objects** | Working-directory bias when launching `agy` inside a web repository with an ambiguous prompt. | Switch to a clean workspace (`cd ~/blender-work && agy`), explicitly specify *"in Blender using the blender MCP server"*, and instruct it not to create local files. |
| **`Sign-in update needed` warning in Antigravity CLI** | The active login token is missing newly required permissions and requests may fail. | Run `/logout` inside `agy`, complete the browser login flow again, and retry your prompt. |

---

## Frequently Asked Questions (FAQ)

### Can the official Blender Lab MCP server run on Blender 4.x?

No. The official `blender_mcp` server from Blender Lab requires **Blender 5.1 or newer** because it depends on updated internal APIs and the modern extension repository system. If you use Blender 3.x or 4.x, follow our [community `mcp-for-blender` Linux guide](/en/blog/integrasi-blender-mcp-komunitas-linux/).

### What is the main difference between Blender Lab `blender_mcp` and `mcp-for-blender`?

Blender Lab's official `blender_mcp` now provides **26 tools** covering deep scene/object inspection, `.blend` file auditing, built-in Python API and manual search, UI navigation, Python execution (`execute_blender_code`), and native **Streamable HTTP** (`--transport http`) at the root path `/` for Blender 5.1+. In contrast, `mcp-for-blender` supports a broader range of Blender releases (3.x–5.3+), integrates 3D asset libraries and generators (Poly Haven, Sketchfab, Meshy, Tripo), installs directly from PyPI via `uvx`, and uses `mcp-proxy` on `/mcp` for Gemini Web.

### Why does the Gemini Web URL for Blender Lab MCP omit `/mcp`?

Unlike `mcp-proxy` or standard FastMCP setups that mount under `/mcp`, Blender Lab's built-in HTTP transport serves Streamable HTTP directly at the **root path (`/`)**. Appending `/mcp` returns `HTTP/2 404 Not Found`.

### Is it safe to expose Blender to Gemini Web over Cloudflare Tunnel?

Yes, provided you run it **on-demand (ephemerally)** only during active modeling sessions. Keep the HTTP server bound strictly to `127.0.0.1`, shut down both the server and `cloudflared` container immediately afterward, or protect your subdomain with **Cloudflare Zero Trust (Access)** authentication policies.
