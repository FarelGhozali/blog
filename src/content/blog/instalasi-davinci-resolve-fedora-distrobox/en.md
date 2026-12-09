---
title: "DaVinci Resolve on Fedora via Declarative Distrobox"
description: "Declarative technical guide to running DaVinci Resolve on Fedora in an AlmaLinux 8 Distrobox container, with NVIDIA passthrough and launcher fix."
pubDate: 2026-12-07
lang: "en"
slug: "davinci-resolve-fedora-declarative-distrobox"
tags: ["fedora", "linux", "distrobox", "podman", "almalinux", "nvidia", "davinci-resolve", "containers"]
draft: false
---

Installing DaVinci Resolve directly on Fedora usually degrades into library firefighting. Fedora is not broken; the issue is **ABI mismatch**. Blackmagic Design builds Linux Resolve against RHEL/CentOS/AlmaLinux 8-era userland assumptions, while Fedora advances its system libraries every six months.

From first principles, the problem splits cleanly into three layers that should not be tangled together on the host:

1. **Kernel and GPU driver** belong on the Fedora host so the NVIDIA kernel module, CUDA, and scheduling run natively.
2. **Compatibility userland** belongs inside an `almalinux:8` container so library SONAMEs match what the installer expects.
3. **Environment definition** should be declarative rather than snowflake. Installing packages by hand inside a mutable container works once and becomes guesswork six months later.

The **short-term ROI** is a 10–15 minute setup that leaves `/usr` and `/opt` untouched on Fedora. The **long-term ROI** is surviving `dnf upgrade` cycles and Fedora major upgrades without repeating library hacks—one `distrobox.ini` in Git replaces tribal memory.

---

## Host-to-Container Architecture

Distrobox is not a VM. The container shares Fedora's Linux kernel, mounts `$HOME` and desktop session sockets, and swaps only the userspace library root for AlmaLinux 8:

```mermaid
flowchart TD
    subgraph Host["Host: Fedora Workstation"]
        DRV["Proprietary NVIDIA Driver<br/>+ CUDA + CDI Spec"]
        DSP["GNOME Wayland<br/>(XWayland + PipeWire-Pulse)"]
        HOME["$HOME & ~/Downloads<br/>(Bind Mount)"]
        DESK["~/.local/share/applications/<br/>com.blackmagicdesign.resolve.desktop"]
    end

    subgraph Runtime["Rootless Podman + Distrobox"]
        NS["User Namespace<br/>(root=false)"]
        CDI["nvidia-container-toolkit<br/>(nvidia=true)"]
    end

    subgraph Container["Container: davinci-alma (almalinux:8)"]
        LIBS["EPEL + XCB / GLVND / OpenCL<br/>+ APR / Pango / ALSA-Pulse"]
        OPT["/opt/resolve<br/>(Container Overlay)"]
        BIN["DaVinci Resolve<br/>(Qt over XCB)"]
    end

    DRV --> CDI --> LIBS
    HOME <--> Container
    DSP <--> BIN
    LIBS --> BIN
    OPT --> BIN
    DESK -->|"distrobox-enter davinci-alma"| BIN
```

---

## Approach Trade-Offs

| Approach | Fedora Host Pollution | Reproducibility | NVIDIA GPU Access | Ongoing Cost |
| :--- | :--- | :--- | :--- | :--- |
| **Direct Fedora install + library hacks** | High (bundled vs. system clashes) | Low | Native | Breaks on Fedora upgrades |
| **Imperative Distrobox (manual `dnf`)** | Low | Low (snowflake) | Native via CDI | Easy to forget installed packages |
| **Declarative Distrobox (`distrobox.ini` + `almalinux:8`)** | Very low (`.desktop` wrapper + `$HOME` data) | High (single config file) | Native via CDI | Proprietary `.run` still re-runs on rebuild |
| **Linux VM + GPU passthrough** | None | High | High, complex setup | Heavy RAM cost; awkward on single-GPU systems |

Declarative Distrobox is not pure infrastructure-as-code—Blackmagic still ships an interactive `.run` installer—but it is the most pragmatic trade-off on a single-GPU workstation.

---

## 1. Host Preparation (Fedora)

Confirm that Fedora is running the proprietary NVIDIA driver with CUDA support (typically from RPM Fusion) before touching containers:

```bash
nvidia-smi
```

If `nvidia-smi` fails or falls back to `nouveau`, fix the host first. A container cannot compensate for a missing host kernel driver.

Install Distrobox, Podman, and the NVIDIA container toolkit:

```bash
sudo dnf install -y distrobox podman nvidia-container-toolkit
```

With rootless Podman, Distrobox relies on **CDI (Container Device Interface)** specs to map `/dev/nvidia*` and userspace driver libraries into the container. Verify that `/etc/cdi/nvidia.yaml` exists:

```bash
ls /etc/cdi/nvidia.yaml || sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml
grep -E "^\s*-\s*name:" /etc/cdi/nvidia.yaml
```

Prepare the DaVinci Resolve installer:

1. Download the DaVinci Resolve for Linux `.zip` archive from Blackmagic Design.
2. Extract it to get the `.run` installer (for example, `DaVinci_Resolve_Studio_18.x_Linux.run`, or whichever Linux release you downloaded).
3. Leave the `.run` file in `~/Downloads`.

---

## 2. Declarative Configuration (`distrobox.ini`)

Create a dedicated directory—such as `~/Containers/davinci-resolve/`—and save `distrobox.ini` inside it:

```ini
[davinci-alma]
image="almalinux:8"
nvidia=true
pull=true
root=false
replace=true
start_now=true

# Disable host Fedora RPM Fusion repos on each dnf command
init_hooks="sudo dnf --disablerepo='rpmfusion*' install -y epel-release && sudo dnf --disablerepo='rpmfusion*' install -y fuse fuse-libs alsa-plugins-pulseaudio mesa-libGLU xcb-util-image xcb-util-keysyms xcb-util-renderutil xcb-util-wm xcb-util-cursor apr apr-util pango mesa-libGL libglvnd-glx libglvnd-opengl libglvnd-egl libgomp libXcursor libXinerama libxkbcommon-x11 libXrandr mtdev ocl-icd"
```

### Dissecting `distrobox.ini`

| Key | Value | Behavior & Trade-Off |
| :--- | :--- | :--- |
| `[davinci-alma]` | Container name | Target name used by `distrobox enter` and exported `.desktop` launchers. |
| `image` | `"almalinux:8"` | Aligns userspace with RHEL 8 compatibility assumptions. |
| `nvidia` | `true` | Injects host NVIDIA devices and userspace libraries into the container. |
| `pull` | `true` | Pulls the latest tag during assembly. Picks up EL8 security fixes, though minor package versions can drift slightly. |
| `root` | `false` | Runs under rootless Podman inside a user namespace. |
| `replace` | `true` | Tears down and recreates an existing container when re-running `assemble create`. |
| `start_now` | `true` | Boots immediately after creation so `init_hooks` finish right away. |
| `init_hooks` | `dnf` commands | Installs EPEL and required runtime libraries automatically. |

> [!NOTE] An Honest Note on `--disablerepo='rpmfusion*'`
> This flag is a defensive guard so Fedora's RPM Fusion repos do not bleed into AlmaLinux 8 if host repo configuration is exposed. In a clean container without `rpmfusion*` configured, DNF wildcard matching is a harmless no-op.

### What Each Package Group in `init_hooks` Does

| Group | Packages | Technical Role |
| :--- | :--- | :--- |
| **Extra repository** | `epel-release` | Supplies packages missing from base AlmaLinux 8 repositories. |
| **FUSE** | `fuse`, `fuse-libs` | Supports userspace filesystem mounts if helper tools or payloads rely on them. |
| **Audio** | `alsa-plugins-pulseaudio` | Routes ALSA output to the host's PulseAudio / `pipewire-pulse` socket. |
| **Qt & X11/XCB GUI** | `xcb-util-image`, `xcb-util-keysyms`, `xcb-util-renderutil`, `xcb-util-wm`, `xcb-util-cursor`, `libXcursor`, `libXinerama`, `libxkbcommon-x11`, `libXrandr`, `mtdev` | Resolve's Qt UI uses the XCB backend (running through **XWayland** on GNOME Wayland). |
| **OpenGL, GLVND & OpenCL** | `mesa-libGL`, `mesa-libGLU`, `libglvnd-glx`, `libglvnd-opengl`, `libglvnd-egl`, `ocl-icd` | Vendor-neutral dispatch layer so injected host NVIDIA libraries resolve cleanly. |
| **Runtime, text & OpenMP** | `apr`, `apr-util`, `pango`, `libgomp` | Apache Portable Runtime utilities, text layout, and OpenMP runtime support. |

---

## 3. Assemble the Container

Run assembly from the directory holding `distrobox.ini`:

```bash
cd ~/Containers/davinci-resolve
distrobox assemble create
```

Distrobox pulls `almalinux:8`, attaches NVIDIA passthrough, and executes `init_hooks`. If a transient network error interrupts package installation, re-run the same command—`replace=true` resets the container cleanly.

> [!WARNING] What `replace=true` Wipes on Rebuild
> Re-running `distrobox assemble create` destroys `davinci-alma` along with `/opt/resolve` in container overlay storage. Projects and settings in `$HOME` survive because `$HOME` is bind-mounted from Fedora, but you must re-run the `.run` installer afterward.

---

## 4. Run the Resolve Installer

Because Blackmagic's installer is proprietary and interactive, run it from inside the container:

```bash
distrobox enter davinci-alma
sudo ~/Downloads/DaVinci_Resolve_*_Linux.run -i
```

Complete the GUI installer. If `~/Downloads` holds more than one `.run` file, pass the exact filename so wildcard expansion does not hand two paths to the shell.

Using `sudo` inside a `root=false` container looks contradictory until you trace UID mapping: Distrobox maps container UID `0` to your unprivileged host user via Podman's user namespace. The installer writes to `/opt/resolve` inside container storage while Fedora's `/opt` stays empty.

---

## 5. Export the Launcher to Fedora

Expose the desktop entry to Fedora's application menu:

```bash
distrobox-export --app /usr/share/applications/com.blackmagicdesign.resolve.desktop
exit
```

This creates a wrapper `.desktop` file under `~/.local/share/applications/` whose `Exec=` invokes `distrobox-enter`.

---

## 6. Fix the Host Launcher Bug

> [!WARNING] Launch Failure Symptom
> Skipping this step prevents DaVinci Resolve from opening from Fedora's app launcher and throws `failed to change to directory "opt/resolve/"`.

The cause is straightforward: `distrobox-export` rewrites `Exec=` to enter the container, yet preserves `Path=/opt/resolve/`. GNOME Shell evaluates `Path=` **on the host before `Exec=` launches `distrobox-enter`**. Because `/opt/resolve/` exists only inside the container filesystem, `chdir()` fails immediately.

Make sure you are back in your **Fedora (host)** terminal.

### Quick One-Liner

```bash
sed -i 's/Path=\/opt\/resolve\//#Path=\/opt\/resolve\//g' ~/.local/share/applications/*com.blackmagicdesign.resolve.desktop
```

If you want reruns to stay idempotent, anchor the start of the line with `^` so `#Path=...` does not turn into `##Path=...`:

```bash
sed -i 's|^Path=/opt/resolve/|#Path=/opt/resolve/|g' ~/.local/share/applications/*com.blackmagicdesign.resolve.desktop
```

### Manual Edit (Fallback)

1. Open the exported `.desktop` file:
   ```bash
   nano ~/.local/share/applications/*com.blackmagicdesign.resolve.desktop
   ```
2. Change `Path=/opt/resolve/` to `#Path=/opt/resolve/`.
3. Save (`Ctrl+O`, `Enter`) and exit (`Ctrl+X`).

### Refresh the Desktop Database

```bash
update-desktop-database ~/.local/share/applications
```

> [!IMPORTANT] GNOME Wayland Note
> GNOME caches launcher entries and icons aggressively. If clicking the icon still does nothing after `update-desktop-database`, **Log Out** and **Log In**—a full reboot is unnecessary.

---

## Practical Boundaries Worth Knowing Up Front

A reproducible install does not erase Resolve's Linux quirks:

- **Free vs. Studio codec limits:** On Linux, the Free build omits native H.264/H.265 (HEVC) decode. Studio enables supported NVIDIA H.264/H.265 acceleration, yet AAC audio remains a frequent snag on Linux—transcoding audio to PCM saves time:
  ```bash
  ffmpeg -i input.mp4 -c:v copy -c:a pcm_s16le output.mov
  ```
- **HiDPI scaling under XWayland:** Because Qt runs over XWayland, GNOME fractional scaling (such as 125% or 150%) can look softer than native Wayland apps.
- **Host NVIDIA driver updates:** Whenever Fedora upgrades the NVIDIA driver, regenerate `/etc/cdi/nvidia.yaml` with `sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml` before debugging the container.
- **`almalinux:8` lifespan:** EL8 gives predictable ABI compatibility today, not forever. When future Resolve releases demand a newer baseline, change `image=` in `distrobox.ini` and test the rebuild without touching the host.

---

## Safe Rebuild & Upgrade Runbook

1. Keep projects and presets in `$HOME`, never under `/opt/resolve`.
2. Edit `distrobox.ini` if needed, then run `distrobox assemble create` inside `~/Containers/davinci-resolve/`.
3. Enter `davinci-alma` and run the target `.run` installer.
4. Inspect `~/.local/share/applications/*com.blackmagicdesign.resolve.desktop`; if you re-run `distrobox-export`, comment out `Path=/opt/resolve/` again and refresh with `update-desktop-database ~/.local/share/applications`.

---

## Troubleshooting

| Symptom | Root Cause | Fix |
| :--- | :--- | :--- |
| `failed to change to directory "opt/resolve/"` | `Path=/opt/resolve/` is evaluated on the Fedora host before entering the container. | Comment out `Path=/opt/resolve/` in `~/.local/share/applications/*com.blackmagicdesign.resolve.desktop` and run `update-desktop-database`. |
| NVIDIA GPU missing inside Resolve | Host driver is inactive or `/etc/cdi/nvidia.yaml` is missing/stale. | Check `nvidia-smi` on the host, then run `sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml`. |
| No playback audio | Container ALSA path is not reaching the host audio daemon. | Verify `alsa-plugins-pulseaudio` inside the container and `pipewire-pulse` on the host user session. |
| `.mp4` media shows offline or silent | Linux H.264/H.265 restriction (Free edition) or AAC audio incompatibility. | Use Studio for supported H.264/H.265, or transcode audio to `pcm_s16le` in `.mov`. |
| Resolve disappears after `distrobox assemble create` | `replace=true` recreates container overlay storage, wiping `/opt/resolve`. | Enter `davinci-alma` and re-run the `.run` installer with `-i`. |
| GNOME launcher still fails after editing | GNOME Wayland launcher cache is stale. | Run `update-desktop-database ~/.local/share/applications`, then Log Out and Log In. |
