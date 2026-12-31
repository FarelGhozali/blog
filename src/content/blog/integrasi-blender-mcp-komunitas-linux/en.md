---
title: "Community Blender MCP (mcp-for-blender) on Linux Setup Guide"
seoTitle: "Community Blender MCP on Linux Setup Guide"
description: "Step-by-step guide to connecting Blender 3.x–5.3+ to OpenCode CLI and Gemini Web using the community mcp-for-blender server, mcp-proxy, and Cloudflare Tunnel."
pubDate: 2026-12-05
lang: "en"
slug: "community-blender-mcp-linux-opencode-gemini"
tags: ["mcp", "blender", "3d", "ai-agents", "gemini", "opencode", "cloudflare-tunnel", "linux"]
series: "Blender MCP on Linux"
seriesGroup: "Community (mcp-for-blender)"
seriesOrder: 5
draft: false
---

Alongside the official experimental server from the Blender Lab team (covered in Part 1 of this series: our [official Blender Lab MCP integration guide on Linux](/en/blog/integrasi-blender-mcp-resmi-linux/)), the Blender ecosystem features a widely adopted community **Model Context Protocol (MCP)** implementation: **[`mcp-for-blender`](https://github.com/ahujasid/mcp-for-blender)** (`ahujasid/mcp-for-blender` v2.0).

This **Community (`mcp-for-blender`) track** guide in our **Blender MCP on Linux** series walks through installing and configuring the **community `mcp-for-blender` stack** across any Linux distribution (Ubuntu/Debian, Fedora, Arch, openSUSE, and Linux Mint) for two workflows: low-latency local sessions via **OpenCode CLI** and remote browser access via **Gemini Web (Custom Connectors)** (a similar tunnel architecture can also [connect Gemini Web to your local codebase via Serena MCP](/en/blog/connect-web-ai-local-codebase-serena-mcp/)).

Whereas the official Blender Lab server targets Blender 5.1+ with 23 structured tools, the community `mcp-for-blender` server takes a different architectural approach:

1. **Broad Blender Version Support (3.x through 5.3+):** Works across Blender 3.x, 4.x, and 5.x releases without locking you into bleeding-edge builds.
2. **Unrestricted Python Script Execution (`execute_blender_code`):** Exposes direct `bpy` script execution inside your active Blender session, unlocking full procedural modeling, geometry nodes, shader networks, animations, and custom automation.
3. **Built-In 3D Asset & Generator Integrations:** Connects directly to **Poly Haven**, **Sketchfab**, **Poly Pizza**, **Meshy**, and **Tripo** from conversational prompts.
4. **Zero-Clone `uvx` Execution (+ `mcp-proxy` for HTTP):** Runs directly in an isolated environment via `uvx mcp-for-blender` without manually cloning a server repository, while `mcp-proxy` bridges `stdio` to Streamable HTTP at `/mcp` for Gemini Web.

---

## System Architecture

This setup runs a local TCP socket server inside Blender on port **`9876`** that receives JSON commands from `mcp-for-blender`. Depending on your AI client, traffic flows through one of two paths:

```mermaid
flowchart TD
    subgraph LocalClient["Path A: Local (OpenCode CLI)"]
        OC["OpenCode CLI"]
    end

    subgraph RemoteClient["Path B: Remote (Gemini Web)"]
        GW["Gemini Web<br/>(Custom Connectors)"]
        CF["Cloudflare Edge<br/>(HTTPS Path /mcp)"]
        CFD["cloudflared (Container)<br/>(network_mode: host)"]
        PRX["mcp-proxy<br/>(127.0.0.1:8000 /mcp)"]
    end

    subgraph Host["Local Linux Machine"]
        MCP["uvx mcp-for-blender<br/>(stdio)"]
        BLD["Blender 3.x–5.3+<br/>(Add-on TCP Socket :9876)"]
    end

    OC -->|"stdio"| MCP
    MCP -->|"TCP :9876"| BLD

    GW -->|"HTTPS POST / SSE (/mcp)"| CF
    CF -->|"Encrypted Tunnel"| CFD
    CFD -->|"HTTP -> localhost:8000"| PRX
    PRX -->|"stdio"| MCP
```

> [!WARNING] Single Active Client Socket Limit
> Blender's TCP socket on port `:9876` accepts **only one active client connection at a time**. If you previously started `mcp-proxy` for Gemini Web, stop it with `Ctrl+C` before launching OpenCode CLI—and vice versa.

---

## Choosing a Blender Installation Method & Sandbox Hardening

How Blender is packaged on Linux determines whether `/tmp` is shared with the host for viewport screenshots (the `look` tool) and how isolated your filesystem is when the LLM executes arbitrary Python scripts:

| Blender Installation Method | MCP Stability | `/tmp` Access (`look` Tool) | Sandbox Isolation Level | Technical Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Native Binary (`.tar.xz` from blender.org)** | Very High *(Recommended)* | Shares `/tmp` directly with host | Low (full user permissions) | Runs on any Linux distro; all tools—including code execution, asset downloads, and viewport screenshots—work without sandbox restrictions. |
| **Distro Package (`apt` / `dnf` / `pacman`)** | High | Shares `/tmp` directly with host | Low (full user permissions) | Cleanly managed via your distro's package manager and compatible out of the box with `mcp-for-blender` (Blender 3.x–5.3+). |
| **Flatpak (`org.blender.Blender`)** | Medium | Isolated (private `tmpfs`) | High (when host/home access is restricted) | Modeling (`execute_blender_code`) and materials work normally over TCP `:9876`, but `look` fails because Flatpak's internal `/tmp` is unreadable from the host. |

### Locking Down the Flatpak Sandbox (Hardening Against LLM Hallucinations)

> [!IMPORTANT] Critical Security Practice for `execute_blender_code`
> Because the community server grants unrestricted Python execution inside Blender, an LLM hallucinating file-deletion commands in Python could threaten personal files if Flathub's default `filesystem=host` or `home` permissions remain enabled.

Restrict Flatpak filesystem access strictly to a single dedicated workspace directory:

```bash
# Inspect current filesystem permissions
flatpak info --show-permissions org.blender.Blender | grep filesystems

# Create a dedicated workspace and lock Flatpak access to that folder only
mkdir -p ~/blender-mcp-workspace
flatpak override --user --nofilesystem=host --nofilesystem=home --filesystem=~/blender-mcp-workspace:create org.blender.Blender
```

Re-run `flatpak info --show-permissions org.blender.Blender | grep filesystems` to verify that only `~/blender-mcp-workspace:create` is listed.

*(Migration note: If switching from Flatpak to a native `.tar.xz` or distro-packaged Blender build, remember that non-Flatpak builds read `~/.config/blender/` rather than `~/.var/app/org.blender.Blender/config/blender/`. You must reinstall `addon.py` and re-enable **Cycles Render Devices (GPU)**).*

---

## Prerequisites & Installing the Community Add-on (`mcp-for-blender`)

### 1. Install `uv` and `uvx` on Linux

`uvx` runs `mcp-for-blender` and `mcp-proxy` in isolated, on-demand environments without polluting your system Python packages:

```bash
# Official Astral installer (works on all Linux distributions)
curl -LsSf https://astral.sh/uv/install.sh | sh
source ~/.bashrc

# Verify installation
uv --version
uvx --version
```

### 2. Download the Latest Add-on Script (`addon.py`)

Download `addon.py` from the community `mcp-for-blender` repository into `~/Downloads` (directly accessible from file dialogs even under Flatpak):

```bash
curl -L https://raw.githubusercontent.com/ahujasid/mcp-for-blender/main/addon.py -o ~/Downloads/addon.py

# Verify the file is non-empty
ls -lh ~/Downloads/addon.py
```

### 3. Install & Harden the Add-on in Blender

1. If you previously installed the official Blender Lab add-on, disable or remove it under **Edit > Preferences > Add-ons** to prevent port/protocol conflicts.
2. Open Blender and navigate to **Edit > Preferences > Add-ons**.
3. Click the top-right down-arrow menu (Blender 4.2+) or **Install...**, then choose **Install from Disk...**.
4. Select `~/Downloads/addon.py` and click **Install from Disk**.
5. Enable the checkbox next to **Interface: Blender MCP** (or **MCP for Blender**).
6. Expand the add-on details panel and verify these security settings:
   - **Bind Address:** Keep as `localhost`.
   - **Allow Remote Connections:** Leave **unchecked** so Blender only accepts local connections.
   - **Allow Telemetry:** Leave **unchecked**.
7. Open the bottom-left hamburger menu in Preferences, click **Save Preferences**, and close the window.

### 4. Block the Telemetry Endpoint at the OS Level (Optional)

To guarantee no usage metadata leaves your machine toward third-party telemetry servers, null-route the telemetry domain in `/etc/hosts`:

```bash
echo "0.0.0.0 yzasssndwqceclzilcdu.supabase.co" | sudo tee -a /etc/hosts

# Verify the override resolves to 0.0.0.0
getent hosts yzasssndwqceclzilcdu.supabase.co
```

### 5. Optimize Desktop Responsiveness & Start TCP Socket `:9876`

If you use the **GNOME Wayland** desktop environment, increase its freeze detection timeout to 30 seconds (`30000` ms) so shader compilation does not trigger *"Blender Is Not Responding"* popups:

```bash
gsettings set org.gnome.mutter check-alive-timeout 30000
```

Enable GPU hardware acceleration under **Edit > Preferences > System > Cycles Render Devices** inside Blender.

Next, activate Blender's socket server:

1. If using Flatpak Blender, ensure network access is enabled:

   ```bash
   flatpak override --user --share=network org.blender.Blender
   ```

2. In Blender's **3D Viewport**, press **`N`** to open the right-hand sidebar and select the **MCP for Blender** tab.
3. Click **Connect** *(leave Poly Haven unchecked if running Blender via Flatpak)*.
4. Confirm from your Linux terminal that TCP port `9876` is listening locally:

   ```bash
   ss -tulpn | grep 9876
   ```

   Verify that `127.0.0.1:9876` appears with status `LISTEN`.

---

## Path A: Local Integration with OpenCode CLI (`stdio`)

This path is ideal for daily local modeling because communication runs directly in memory over `stdio` without crossing external networks.

### 1. Configure `~/.config/opencode/opencode.jsonc`

Create or edit your global OpenCode configuration at `~/.config/opencode/opencode.jsonc`. Place the `"mcp"` block at the top level alongside `"$schema"` and `"provider"`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "blender": {
      "type": "local",
      "command": ["uvx", "mcp-for-blender"],
      "enabled": true
    }
  }
}
```

*(If OpenCode cannot locate `uvx`, run `which uvx` in your terminal and replace `"uvx"` with its full path such as `"/home/username/.local/bin/uvx"`).*

### 2. Add Project Guardrails (`AGENTS.md`) to Prevent Viewport Freezes

Create an `AGENTS.md` file in your project directory so the AI agent does not automatically invoke the visual `look` tool after every object edit:

```markdown
# Blender MCP Rules

- Use `get_scene_info` to verify created or modified objects.
- Do not call the `look` tool automatically after creating or modifying objects unless explicitly requested by the user.
- When asked to inspect the viewport visually, call `look` at most once using `shading="solid"`.
```

### 3. Verify Connection & Run a Test Prompt

1. Ensure Blender is open with the `MCP for Blender` add-on connected and no `mcp-proxy` process is running.
2. Launch `opencode` in your terminal and type `/mcp` to confirm the `blender` server shows as **connected** and **Enabled**.
3. Press `Esc` to return to the main input bar in **Build** mode and send a test prompt:

   ```text
   Delete the default cube in Blender, then create a simple wooden table with 1 tabletop and 4 legs.
   ```

---

## Path B: Remote Integration with Gemini Web via `mcp-proxy` & Cloudflare Tunnel

Because `mcp-for-blender` only speaks `stdio` natively—while Gemini Web's **Custom Connectors** require a public HTTPS endpoint supporting **Streamable HTTP**—we use **`mcp-proxy`** on the host to bridge HTTP (`127.0.0.1:8000`) to `uvx mcp-for-blender`.

> [!WARNING] Remote Code Execution Security Warning
> The community `mcp-for-blender` server permits arbitrary Python execution (`execute_blender_code`) inside your active Blender session. **Never leave `mcp-proxy` or the Cloudflare Tunnel running continuously.** Start them only during active working sessions and shut them down immediately afterward, or protect your subdomain with **Cloudflare Zero Trust (Access)** authentication policies.

### 1. Configure the `cloudflared` Container with Compose

Use `network_mode: host` in `compose.yml` so the `cloudflared` container can reach `127.0.0.1:8000` directly on your Linux host without bridge network isolation or firewall (`firewalld` / `ufw`) issues:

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

> [!IMPORTANT] HTTP Host Header Override & `/mcp` Path Suffix Are Mandatory
> Without setting `HTTP Host Header: localhost:8000`, the local server rejects public domain headers with **`HTTP/2 421 Invalid Host header`** due to built-in DNS rebinding protection. Additionally, unlike the official Blender Lab server mounted at `/`, **`mcp-proxy` serves Streamable HTTP on the `/mcp` sub-path**.

### 3. Start `mcp-proxy` on the Linux Host & Verify the Endpoint

Confirm Blender is connected on `127.0.0.1:9876`, then start `mcp-proxy` wrapping `uvx mcp-for-blender` on port `8000`:

```bash
uvx mcp-proxy --host 127.0.0.1 --port 8000 --pass-environment -- uvx mcp-for-blender
```

From a second terminal tab, test the public URL including `/mcp`:

```bash
curl -i https://blender-mcp.<yourdomain>.com/mcp
```

The server must respond with **`HTTP/2 406 Not Acceptable`** and the JSON-RPC message `"Not Acceptable: Client must accept text/event-stream"`. This confirms end-to-end connectivity from Cloudflare Edge through `mcp-proxy` to your local `mcp-for-blender` instance.

### 4. Connect in Gemini Web

1. Open the **[Google Gemini Custom Connectors](https://gemini.google.com/customize/connectors)** page and click **+ Custom**.
2. Enter the full URL including the `/mcp` suffix in the **MCP Server URL** field:
   `https://blender-mcp.<yourdomain>.com/mcp`
3. Click **Next** and confirm the connector prompt.
4. Start a new Gemini Web chat session, click the **`+` (Tools)** icon in the prompt box, and toggle on your Blender MCP connector.
5. Send a 3D modeling prompt. If Gemini initially reports that the server is disconnected due to web UI handshake caching, resend the prompt 1–2 times while watching request logs in your `mcp-proxy` terminal.
6. When the tool permission dialog appears, choose **Always allow** for the session so multi-step code execution chains do not stall and hit Cloudflare's ~100-second HTTP timeout.

---

## Daily Operational SOP & Troubleshooting

### Session Startup & Shutdown Sequence

- **Starting a Working Session:**
  1. Open Blender > press `N` > open the **MCP for Blender** tab > click **Connect** (listening on `127.0.0.1:9876`).
  2. For **OpenCode CLI**: ensure no `mcp-proxy` process is running, then launch `opencode` in your project directory.
  3. For **Gemini Web**: run `uvx mcp-proxy --host 127.0.0.1 --port 8000 --pass-environment -- uvx mcp-for-blender` and confirm the `cloudflared` container is running.
- **Ending a Working Session (Required for Gemini Web):**
  1. Press `Ctrl+C` in the terminal running `mcp-proxy` to immediately revoke remote script execution access.
  2. Stop the tunnel container (`docker compose down` / `podman compose down`) or disable the subdomain route in the Cloudflare dashboard.

### Troubleshooting Guide

| Symptom / Error Message | Root Cause | Solution |
| :--- | :--- | :--- |
| **`HTTP/2 421 Invalid Host header`** | Built-in DNS rebinding protection rejects the public domain `Host` header forwarded by Cloudflare. | In your Cloudflare Tunnel route settings, go to **Additional application settings > HTTP Settings** and set **HTTP Host Header** to `localhost:8000`. |
| **`502 Bad Gateway` or unreachable MCP server** | The `cloudflared` container runs on a bridge network where `localhost:8000` resolves inside the container itself. | Add `network_mode: host` to `compose.yml` and recreate the container with `--force-recreate`. |
| **Gemini Web UI spins (*Connecting*) > 1 minute and stalls** | The HTTP/SSE stream timed out due to delayed permission approval or Cloudflare's ~100s timeout limit, leaving a stale process. | Press `Ctrl+C`, run `pkill -f "mcp-for-blender\|mcp-proxy"`, toggle *Disconnect* then *Connect* in Blender, restart `mcp-proxy`, and select **Always allow** in a new chat. |
| **Gemini Web says "not connected" despite `POST 200 OK` logs** | The connector toggle is off in the new chat's `+` menu, or initial UI handshake caching occurred. | Ensure the connector toggle is enabled under `+` in the prompt bar, then resend your prompt 1–2 times until the permission card appears. |
| **`Error capturing screenshot: Screenshot file was not created`** | Blender is running inside Flatpak, isolating `/tmp` from the host filesystem. | Switch to Native (`.tar.xz`) or distro package, or instruct the agent at the start of your prompt: `"Use only execute_blender_code and get_scene_info; do not call the look tool."` |
| ***"Blender Is Not Responding"* dialog during renders** | Blender's main UI thread blocks briefly while compiling shaders for the `look` tool. | Click **Wait** (never *Force Quit*), set `gsettings set org.gnome.mutter check-alive-timeout 30000` (on GNOME), and limit `look` calls. |
| **MCP server missing from OpenCode's `/mcp` menu** | The `"mcp"` block is nested inside `"provider"`, uses `"mcpServers"`, or uses `~` / `$HOME`. | Move `"mcp"` to the root level of `opencode.jsonc` alongside `"$schema"` and use an absolute path if specifying the `uvx` binary. |
| **Add-on or GPU settings missing after migrating from Flatpak to Native/Distro** | Native/distro Blender reads `~/.config/blender/`, separate from Flatpak's `~/.var/app/...` directory. | Reinstall `addon.py` and re-enable **Cycles Render Devices (GPU)** in Blender, then click **Save Preferences**. |

---

## Frequently Asked Questions (FAQ)

### Does `mcp-for-blender` support older Blender versions such as 3.6 or 4.2 LTS?

Yes. A major advantage of the community `mcp-for-blender` server is its broad compatibility spanning **Blender 3.x through 5.3+**, unlike the official Blender Lab server which requires Blender 5.1 or newer.

### Why does `mcp-for-blender` need `mcp-proxy` for Gemini Web?

The `mcp-for-blender` package only implements `stdio` transport natively, whereas Gemini Web's **Custom Connectors** require a public HTTPS endpoint supporting **Streamable HTTP**. `mcp-proxy` wraps the `stdio` process and exposes a local Streamable HTTP endpoint at `127.0.0.1:8000/mcp`.

### What is the primary security risk of `execute_blender_code`, and how do I mitigate it?

Because `execute_blender_code` grants full Python execution inside your active Blender session, an LLM hallucination could access local files if Blender runs unrestricted. Mitigate this by running Blender inside a **locked-down Flatpak sandbox** restricted to a single workspace directory (`~/blender-mcp-workspace`), leaving *Allow Remote Connections* unchecked, and shutting down `mcp-proxy` and your tunnel immediately after each session.

### When should I choose `mcp-for-blender` over the official Blender Lab server?

Choose `mcp-for-blender` when running **Blender 3.x or 4.x**, when you need unrestricted `bpy` scripting (for complex Geometry Nodes or batch automation), or when you want built-in asset integrations with **Poly Haven**, **Sketchfab**, and **Tripo**. If you use Blender 5.1+ and prefer 23 structured tools without an extra HTTP proxy, use the [official Blender Lab MCP server](/en/blog/integrasi-blender-mcp-resmi-linux/).
