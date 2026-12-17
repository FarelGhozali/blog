---
title: "Debugging RTX 4060 Suspend/Resume on Fedora Wayland"
description: "Technical post-mortem of NVIDIA RTX 4060 suspend/resume on Fedora Wayland (v580–v620 & Nouveau): systemd freeze deadlocks, Btrfs swapfiles, and clean s2idle."
pubDate: 2026-12-09
lang: "en"
tags: ["fedora", "linux", "nvidia", "wayland", "systemd", "kernel", "btrfs", "debugging"]
draft: false
---

Suspend and resume failures on Linux desktops with discrete NVIDIA GPUs often look deceptively random: sometimes the machine stalls for exactly 60 seconds before entering sleep, sometimes the lockscreen wakes up with a completely frozen cursor, and other times the monitor stays dark with no HDMI signal while fans keep spinning. Stacking kernel parameters and `systemd` drop-ins copied from forum threads can mask symptoms temporarily, yet it leaves behind a fragile snowflake configuration that breaks on the next driver or kernel update.

This post documents a multi-month engineering post-mortem debugging NVIDIA GeForce RTX 4060 suspend/resume cycles on Fedora Linux (GNOME Wayland)—spanning five custom workarounds built for `deep` (S3) sleep, an experimental migration to the open-source `nouveau` driver, discovering a hardware-level `pcie_aspm=off` requirement, and finally stripping away all legacy patches to establish a **clean `s2idle` baseline**.

## Test System & Environment Baseline

All logs, kernel behaviors, and configurations recorded here were verified directly on the following hardware and software stack:

| Component | Specification / Version |
| :--- | :--- |
| **Operating System** | Fedora Linux (Fedora 44 era, Kernel `7.x`, `systemd` v258) |
| **Desktop & Compositor** | GNOME Shell on pure **Wayland** (Mutter, no X11 session) |
| **Platform & GPU** | AMD Ryzen platform (AM5) + NVIDIA GeForce RTX 4060 (`AD107`, PCI ID `10de:2882`, 8 GB VRAM) |
| **Memory & Filesystem** | 16 GB physical RAM + 8 GB zRAM (`priority 100`), **Btrfs** root filesystem |
| **Driver Stacks Tested** | NVIDIA Open Kernel Module (`v580` $
ight `v595.80` $
ight `v615.78.08` $
ight `v620.70.06` via RPM Fusion `akmod-nvidia`) and `nouveau` + GSP Firmware |

---

## First-Principles Analysis: Why GPU Suspend Breaks on Wayland

Stripped down to the physical and software interactions between the Linux kernel, GPU driver, and display server, a discrete GPU suspend/resume cycle depends on three critical operations that must never collide:

1. **VRAM Volatility vs. Compositor Graphics State:** Cutting power to the GPU during sleep wipes the entire 8 GB VRAM contents. Without video memory preservation active, the driver discards all VRAM allocations. Upon wake, Mutter (GNOME's Wayland compositor) attempts to read invalidated DRM/KMS buffers, triggering fatal graphical corruption or a hard compositor deadlock.
2. **I/O Bottlenecks & Memory Fragmentation During VRAM Dumps:** Enabling video memory preservation forces the driver to copy up to 8 GB of VRAM into system RAM (and out to disk swap) before powering down the GPU. On a 16 GB system already running containers or compilers, allocating a contiguous staging buffer for the VRAM dump easily fails with `NV_ERR_NO_MEMORY`.
3. **Render Quiescence (Wayland vs. Kernel Power-Down):** The NVIDIA driver requires graphics quiescence—no active client may submit rendering commands or KMS mode commits (`drmModeAtomicCommit`) while hardware power states are being torn down. If `systemd` fails to freeze `user.slice`, or if user-session freezing is explicitly disabled, Wayland continues rendering while the GPU powers off. That collision pushes processes into uninterruptible sleep (`D-state`) and deadlocks the graphical session upon wake.

```mermaid
flowchart TD
    A["Suspend Trigger<br/>(Idle / Power Button)"] --> B["Pre-Suspend Hook<br/>Lock & Blank Wayland (DPMS)"]
    B --> C["Memory Prep<br/>sync + drop_caches + compact_memory"]
    C --> D["systemd-sleep<br/>Freeze user.slice cgroup"]
    D --> E{"NVIDIA Driver<br/>Preserve VRAM (8 GB)"}
    E -->|"Contiguous RAM & Swap Available"| F["Dump VRAM to RAM / Btrfs /swapfile"]
    E -->|"Fragmented RAM / Insufficient Swap"| G["NV_ERR_NO_MEMORY<br/>Suspend Aborts / Black Screen"]
    F --> H["Enter Sleep State<br/>(deep S3 or s2idle)"]
    H --> I{"Wake / Resume"}
    I -->|"KMS State Synced & VRAM Intact"| J["Restore VRAM & Re-modeset Wayland"]
    I -->|"Wayland Kept Rendering During Power-Down"| K["Mutter Deadlock / Frozen Cursor"]
```

---

## Phase 1: The S3 (`deep`) Era and Popular Forum Traps

Early testing on NVIDIA driver `v580` with the kernel's default `deep` (S3) sleep mode exposed three cascading failure modes—and proved why the most common advice online makes the problem worse.

### 1. The 60-Second Sleep Delay and the `SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false` Trap

Every suspend request stalled for **exactly 60 seconds** before the fans spun down. Inspecting `journalctl` showed that `systemd` failed to freeze `user.slice` because GNOME/Wayland resisted the cgroup freeze signal, causing `systemd` to wait out its hardcoded 60-second timeout before forcing sleep.

The most widespread recommendation online is to disable user-session freezing outright via `SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false`. **That workaround is destructive.** With freezing disabled, Wayland keeps rendering frames to the GPU while the NVIDIA driver cuts hardware power. The kernel aborts the transition with `-EBUSY`, leaving VRAM in a corrupted state (`NV_ERR_INVALID_STATE`). On wake, the cursor lags severely and the entire desktop locks up.

> [!CAUTION] Never Test `systemctl freeze user.slice` from an Active Terminal
> Running `sudo systemctl freeze user.slice` manually from a terminal inside an active Wayland session immediately freezes your own compositor. The screen locks instantaneously with a continuous audio buffer loop and can only be recovered via a hard reboot.

### 2. Separating `TimeoutSec` from `FREEZE_USER_SESSION_TIMEOUT_SEC`

To eliminate the 60-second delay without disabling freeze protection, the session-freeze timeout was decoupled from the overall suspend service timeout in `/etc/systemd/system/systemd-suspend.service.d/timeout.conf`.

Setting `TimeoutSec=5` globally on the first attempt aborted suspend mid-flight: the display turned off, while fans and GPU remained powered and unresponsive. Dumping 8 GB of VRAM to disk takes longer than 5 seconds, so `systemd` assumed `systemd-suspend.service` had hung and killed it. Separating the two settings fixed the abort:

```ini
[Service]
TimeoutSec=120
Environment="SYSTEMD_SLEEP_FREEZE_USER_SESSION_TIMEOUT_SEC=5"
```

### 3. Virtual Terminal Conflicts (`chvt 63`) in `nvidia-sleep.sh`

NVIDIA's stock `/usr/bin/nvidia-sleep.sh` historically invokes `fgconsole` and `chvt 63` to switch to an empty virtual terminal during sleep—an Xorg-era mechanism that conflicts with Wayland session management. Commenting out both calls eliminated VT-switching contention:

```bash
sudo sed -i 's/chvt 63/#chvt 63/g' /usr/bin/nvidia-sleep.sh
sudo sed -i 's/fgconsole >/#fgconsole >/g' /usr/bin/nvidia-sleep.sh
```

---

## Phase 2: Memory Pressure, Btrfs CoW Swapfiles, and RAM Fragmentation

Once `nvidia.NVreg_PreserveVideoMemoryAllocations=1` was confirmed active to preserve VRAM across sleep, a new failure appeared: suspend aborted with `Out of memory [NV_ERR_NO_MEMORY]`.

On a machine with 16 GB RAM and 8 GB of in-RAM zRAM, backing up 8 GB of VRAM on top of active workloads exhausted available memory. On Fedora, creating a standard disk swapfile fails because the root filesystem is **Btrfs**—`swapon` rejects standard files with `Invalid argument` unless Copy-on-Write (CoW) is disabled before block allocation.

### Creating a 20 GB Btrfs Swapfile with Lower Priority than zRAM

A dedicated 20 GB disk swapfile was created with `chattr +C` applied prior to `fallocate`, and mounted with priority `50` so daily workloads continue favoring zRAM (`priority 100`):

```bash
sudo touch /swapfile
sudo chattr +C /swapfile
sudo fallocate -l 20G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon -p 50 /swapfile
echo "/swapfile none swap defaults,pri=50 0 0" | sudo tee -a /etc/fstab
```

### Solving Physical RAM Fragmentation Before Suspend

Even with 20 GB of disk swap available, `NV_ERR_NO_MEMORY` still surfaced intermittently after long uptimes running containers or builds. The culprit was **physical RAM fragmentation**: the NVIDIA kernel module requires a large contiguous block of physical RAM as a staging area before flushing VRAM to swap.

Adding `/etc/systemd/system/nvidia-pre-suspend-memory.service` forced the kernel to sync dirty buffers, drop page caches, and compact physical memory immediately prior to suspend:

```ini
[Unit]
Description=Drop caches and compact memory before NVIDIA suspend
Before=systemd-suspend.service
Before=nvidia-suspend.service
DefaultDependencies=no

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'sync && echo 3 > /proc/sys/vm/drop_caches && echo 1 > /proc/sys/vm/compact_memory'

[Install]
WantedBy=systemd-suspend.service
```

---

## Phase 3: Wayland Render Deadlocks, DPMS Lockscreen Bugs, and Driver Update Regressions

### 1. Halting Wayland Rendering Before VRAM Teardown

Under `systemd` v258, `SYSTEMD_SLEEP_FREEZE_USER_SESSION_TIMEOUT_SEC=5` was ignored and `systemd` reverted to waiting 60 seconds. Yet the timeout length was a red herring: the actual root cause was a **race condition** where `nvidia-suspend.service` began tearing down VRAM while GNOME Shell was still actively rendering frames.

To break that race from userspace, `/etc/systemd/system/wayland-pre-suspend-blank.service` locked all user sessions (prompting GNOME to blank the display via DPMS) and inserted a 2-second grace window before the NVIDIA driver touched the GPU:

```ini
[Unit]
Description=Lock sessions and blank screen before NVIDIA suspend
Before=nvidia-suspend.service systemd-suspend.service nvidia-pre-suspend-memory.service
DefaultDependencies=no

[Service]
Type=oneshot
ExecStart=/usr/bin/loginctl lock-sessions
ExecStartPost=/usr/bin/sleep 2

[Install]
WantedBy=suspend.target hibernate.target
```

> [!IMPORTANT] SELinux Context on Custom Service Units
> Copying or moving `.service` files from a user home directory (`/home/...`) into `/etc/systemd/system/` preserves home-directory SELinux labels, causing `systemd` to silently ignore the unit. Always run `sudo restorecon -v /etc/systemd/system/<unit-name>` before `systemctl daemon-reload`.

### 2. The Lockscreen DPMS Bug (`drmModeAtomicCommit: Invalid argument`)

A separate incident proved that lockscreen freezes do not always involve system suspend. When the machine was left idle long enough for DPMS monitor sleep (without entering `PM: suspend entry`), waking the screen produced a completely frozen cursor. System and session logs recorded:

```text
at-spi2-registryd: Disabling unresponsive app
gsd-power: Error setting property 'PowerSaveMode' on interface org.gnome.Mutter.DisplayConfig: Timeout was reached
```

During DPMS screen-off, the NVIDIA driver tore down the GPU's software state in RAM because it assumed no active clients remained. When the monitor woke up, GNOME Shell attempted to render the hardware cursor plane using the stale DRM state via `drmModeAtomicCommit`, which the driver rejected with `Invalid argument` until Mutter deadlocked.

The zero-trade-off fix was enabling **`nvidia-persistenced.service`**:

```bash
sudo systemctl enable --now nvidia-persistenced.service
```

The persistence daemon keeps the driver's software state alive in RAM across display blanking without preventing the GPU from dropping into its lowest hardware power state (`P8` / RTD3) when idle.

> [!TIP] Quick Escape Hatch Without a Hard Reboot
> If the cursor freezes on the lockscreen due to a Wayland atomic commit failure, press **`Ctrl + Alt + F3`** to switch to a text TTY, wait 1–2 seconds, and press **`Ctrl + Alt + F2`** (or `F1`) to return to the graphical session. This forces a display pipeline re-modeset and unfreezes the cursor without a forced power-off. (Note: pressing `Alt + F3` without `Ctrl` will be ignored by the graphical session).

### 3. Driver Update Regression (`v580` $
ight `v595.80`) via `dnf`

Upgrading the driver from `v580` to `v595.80` reintroduced wake freezes. Log inspection revealed two behavioral shifts:

1. `xorg-x11-drv-nvidia-power` installed a new vendor drop-in at `/usr/lib/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf` setting `Environment = SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false`—the exact setting proven to break Wayland synchronization.
2. Driver `v595.80` defaults to `UseKernelSuspendNotifiers: 1`, causing `nvidia-suspend.service` and `nvidia-resume.service` to report `Skipped due to 'exec-condition'` because VRAM suspend/resume now executes inside kernel notifiers. Even so, Wayland still must stop rendering before the kernel notifier powers down the GPU.

Placing an empty override file with the **exact same filename** in `/etc/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf` (containing only an empty `[Service]` header) shadows the vendor file in `/usr/lib/` and survives future `dnf update` cycles.

---

## Phase 4: The Nouveau Experiment and the `pcie_aspm=off` Myth

Because roughly 95% of daily workstation usage consisted of browsing and terminal work that required zero CUDA acceleration, switching to the open-source **`nouveau`** driver for everyday tasks (paired with a `switch-gpu.sh` helper script to toggle back to NVIDIA for heavy workloads) looked attractive on paper. In practice, the experiment uncovered three critical architectural realities.

### 1. `pcie_aspm=off` Is Not an NVIDIA-Only Leftover

Initially, `pcie_aspm=off` was assumed to be proprietary-driver baggage that could be removed under `nouveau` to save PCIe link power. Removing it and rebooting caused immediate regressions:

- Display resolution collapsed to VESA fallback `800x600`.
- The DRM connector changed to `Unknown-1` because monitor EDID probing failed.
- Kernel logs recorded GSP firmware initialization errors:
  ```text
  nouveau 0000:01:00.0: gsp: Failed to load required firmware for device.
  nouveau 0000:01:00.0: gsp ctor failed: -2
  nouveau 0000:01:00.0: probe with driver nouveau failed with error -2
  ```

On AMD motherboards paired with an NVIDIA RTX 4060, **`pcie_aspm=off` is a bus-level hardware requirement for both drivers**—mirroring the same bus-level behavior seen in [[arsitektur-home-server-wifi-almalinux-tanpa-lan|PCIe ASPM and Linux power stabilization]]. Leaving PCIe Active State Power Management enabled prevents the GPU from initializing over the PCIe link.

### 2. GSP Firmware Dependency on Ada Lovelace (RTX 40 Series)

Unlike older NVIDIA generations, Ada Lovelace (`AD107`) requires GPU System Processor (GSP) firmware before `nouveau` can drive the hardware. On Fedora, the firmware files under `/usr/lib/firmware/nvidia/ad107/gsp/` must be installed via `nvidia-gpu-firmware` and baked into the initramfs:

```bash
sudo dnf install nvidia-gpu-firmware
sudo dracut --force --kver $(uname -r)
```

### 3. Nouveau Suspend Instability and Orphan Systemd Symlinks

Suspend testing under `nouveau` exposed two further failure modes:
- `deep` (S3) sleep failed consistently on wake because `nouveau`'s power management for Ada Lovelace cannot yet reinitialize the display pipeline from a full power-off state.
- Switching to `mem_sleep_default=s2idle` improved reliability but still suffered intermittent black screens on wake (kernel logs stopped at `PM: suspend entry (s2idle)` with zero resume entries). Adding `nouveau.runpm=0` disabled runtime power management (raising idle GPU power draw from ~8W to ~20–25W) without eliminating wake hangs.
- Furthermore, while cleaning up NVIDIA systemd units manually, a single orphan symlink left behind at `/etc/systemd/system/systemd-suspend.service.wants/nvidia-pre-suspend-memory.service` (pointing to a deleted unit file) caused `systemd-suspend.service` to fail dependency resolution and drop straight into an unresponsive TTY fallback screen.

---

## Phase 5: A New Paradigm — Clean `s2idle` Baseline on NVIDIA Open Kernel

Running local LLM inference with CUDA (Ollama / `llama.cpp`—similar to [[instalasi-davinci-resolve-fedora-distrobox|configuring host NVIDIA drivers and CUDA on Fedora]]) required returning to the official NVIDIA driver. Rather than blindly reinstalling all five custom patches from the S3 era, every legacy workaround was stripped out to observe native driver behavior under `s2idle`.

### RPM Fusion Packaging Facts: `akmod-nvidia` vs. `akmod-nvidia-open`

Inspecting RPM Fusion's packaging behavior on Fedora clarified a common misconception before reinstalling:

| Aspect | `akmod-nvidia` | `akmod-nvidia-open` |
| :--- | :--- | :--- |
| **Build Behavior** | Checks PCI IDs at build time against `nvidia-kmod-noopen-pciids.txt`. Because RTX 4060 (`10de:2882`) is not excluded, it **automatically builds `kernel-open`**. | Dedicated open-module package, but version bumps frequently lag behind CUDA/Xorg userspace packages. |
| **Version Risk** | Stays strictly aligned with `xorg-x11-drv-nvidia-cuda`. | Can force a mixed-version stack and pull both `akmod` packages simultaneously. |
| **VRAM Preservation Default** | Enabled automatically via `set_driver_defaults.patch` without extra GRUB flags. | Requires careful userspace version alignment. |

The built module license was verified before rebooting to confirm `Dual MIT/GPL` (open kernel module):

```bash
sudo dnf install -y kernel-devel-$(uname -r) akmod-nvidia xorg-x11-drv-nvidia-cuda
sudo akmods --force
modinfo -F version nvidia
modinfo -F license nvidia   # Must output: Dual MIT/GPL
```

### Variable Isolation Methodology and Incremental Escalation

On this **clean baseline**, `/etc/systemd/system/systemd-suspend.service.d/` remained empty, `xorg-x11-drv-nvidia-power` was omitted (since `UseKernelSuspendNotifiers: 1` handles VRAM suspend directly inside the kernel), and kernel arguments were kept minimal:

```bash
sudo grubby --update-kernel=ALL --remove-args="nouveau.runpm=0 nvidia.NVreg_PreserveVideoMemoryAllocations=1"
sudo grubby --update-kernel=ALL --args="rd.driver.blacklist=nouveau,nova_core modprobe.blacklist=nouveau,nova_core mem_sleep_default=s2idle pcie_aspm=off"
sudo dracut -f --regenerate-all
```

Testing followed a three-part matrix (**Test A**: 3x suspend with idle VRAM; **Test B**: 3x suspend with an LLM loaded in VRAM; **Test C**: 1x suspend with the screen locked).

When an intermittent wake hang occurred during **Test A** (logs ending at `PM: suspend entry (s2idle)` with no `PM: suspend exit` while VRAM was idle), escalation proceeded **one variable at a time**—starting by re-enabling `nvidia-persistenced.service`—rather than reapplying the entire S3 patch stack at once.

---

## Summary Matrix: Symptoms, Root Causes, and Verified Fixes

| Observed Symptom | Technical Root Cause | Verified Resolution |
| :--- | :--- | :--- |
| **Exact 60-second delay** entering sleep | `systemd` waits out default freeze timeout when `user.slice` (Wayland) resists freezing | Set `SYSTEMD_SLEEP_FREEZE_USER_SESSION_TIMEOUT_SEC=5` alongside `TimeoutSec=120` (S3 / custom freeze setups) |
| **Display turns off, fans stay on** during suspend | `TimeoutSec=5` aborts suspend mid-flight while dumping 8 GB VRAM to swap | Decouple `TimeoutSec=120` from the user-session freeze timeout |
| **Cursor completely frozen** after waking from sleep | `SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false` (manual or vendor-injected) causes Wayland render vs. GPU power-down race | Keep user-session freeze enabled; shadow vendor `nvidia-suspend-nofreeze.conf` with an empty file in `/etc/systemd/system/systemd-suspend.service.d/` |
| **`NV_ERR_NO_MEMORY` abort** during suspend | 16 GB physical RAM is full or fragmented during 8 GB VRAM backup | Create a 20 GB Btrfs `/swapfile` with `chattr +C` (`pri=50`), or run `compact_memory` pre-suspend |
| **Cursor frozen on lockscreen** after DPMS blanking | Without persistence daemon, driver tears down GPU state on DPMS, causing `drmModeAtomicCommit` failure on wake | Enable `sudo systemctl enable --now nvidia-persistenced.service` |
| **Resolution drops to `800x600`** & `gsp ctor failed: -2` | Removing `pcie_aspm=off` on AMD + NVIDIA hardware or missing GSP firmware under Nouveau | Keep `pcie_aspm=off` permanently; install `nvidia-gpu-firmware` + `dracut --force` when using Nouveau |
| **Suspend drops to unresponsive TTY** | Orphan symlink in `/etc/systemd/system/systemd-suspend.service.wants/` referencing a deleted unit | Remove the stale symlink and run `sudo systemctl daemon-reload` |

### Quick Verification Checklist

After any kernel or NVIDIA driver update on Fedora Wayland, four commands validate system health before testing suspend cycles:

```bash
# 1. Confirm open kernel module is active and version-matched
modinfo -F version nvidia && modinfo -F license nvidia

# 2. Confirm persistence daemon is active to prevent DPMS lockscreen freezes
systemctl is-enabled nvidia-persistenced.service && systemctl is-active nvidia-persistenced.service

# 3. Verify required kernel parameters and absence of stale flags
cat /proc/cmdline

# 4. Inspect previous sleep cycle logs (every 'suspend entry' must pair with 'suspend exit')
journalctl -b -1 -k | grep -E "PM: suspend|PM: resume|NVRM"
```

---

## Frequently Asked Questions (FAQ)

### Why does Fedora stall for exactly 60 seconds before suspending with an NVIDIA GPU on Wayland?
The 60-second pause happens because `systemd` fails to freeze the `user.slice` cgroup when GNOME Shell or Wayland clients resist the freeze signal, causing `systemd` to wait out its hardcoded 60-second timeout. Disabling session freezing with `SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false` is destructive because Wayland continues rendering while the driver powers down the GPU, causing wake deadlocks.

### How do I fix `NV_ERR_NO_MEMORY` during NVIDIA suspend on Fedora with Btrfs?
With video memory preservation active, the driver copies up to 8 GB of VRAM into system RAM and swap before sleep. On Fedora systems formatted with Btrfs, create a dedicated disk swapfile with Copy-on-Write disabled (`sudo chattr +C /swapfile` prior to `fallocate`), mount it at a lower priority than zRAM (`pri=50`), and run memory compaction (`compact_memory`) before suspend if physical RAM becomes fragmented.

### Why does the mouse cursor freeze on the lockscreen after the monitor turns off (DPMS)?
Without the persistence daemon running, the NVIDIA driver tears down the GPU software state in RAM during DPMS display blanking. When the monitor wakes up, GNOME Wayland attempts to commit the cursor plane using stale DRM state via `drmModeAtomicCommit`, which fails with `Invalid argument`. Enabling `sudo systemctl enable --now nvidia-persistenced.service` resolves this without blocking idle GPU power states.

### Should I remove `pcie_aspm=off` when switching to the open-source Nouveau driver on an RTX 4060?
No. On AMD motherboards paired with an NVIDIA RTX 4060 (`AD107`), `pcie_aspm=off` is a PCIe bus-level hardware requirement for both the proprietary NVIDIA module and `nouveau`. Removing it causes GSP firmware initialization to fail (`gsp ctor failed: -2`) and drops display output to VESA `800x600`.
