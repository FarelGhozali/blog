---
title: "Fixing NVIDIA Suspend Freeze & 60s Delay on Fedora Wayland (S3 vs. s2idle)"
seoTitle: "Fix NVIDIA Suspend Freeze & Delay on Fedora Wayland"
description: "Technical implementation guide for NVIDIA suspend/resume on Fedora Wayland: comparing S3 (deep) vs. s2idle, systemd freeze overrides, Btrfs swapfiles, and clean baselines."
pubDate: 2026-12-09
lang: "en"
slug: "fixing-nvidia-suspend-freeze-delay-fedora-wayland"
tags: ["fedora", "linux", "nvidia", "wayland", "systemd", "kernel", "btrfs", "power-management"]
series: "NVIDIA Driver & Power Management on Fedora"
seriesOrder: 1
draft: false
---

Resolving suspend and resume failures on Fedora Linux desktops running discrete NVIDIA GPUs under **Wayland** requires architectural precision. Many forum threads conflate settings meant for classic **ACPI S3 (`deep`)** sleep with modern **`s2idle`**, or recommend disabling user-session freezing outright—a workaround that triggers a direct race condition between the Mutter/GNOME compositor and GPU VRAM teardown.

As a hands-on companion to [[debugging-nvidia-rtx-4060-suspend-resume-fedora-wayland|our technical post-mortem on debugging RTX 4060 suspend/resume on Fedora Wayland]], this guide provides a **step-by-step engineering runbook** that separates two distinct power-management architectures:

1. **Modern Architecture (`s2idle` Clean Baseline):** Designed for current NVIDIA Open Kernel drivers (`v595+` through `v620+` via RPM Fusion `akmod-nvidia`) that rely on internal kernel suspend notifiers without legacy userspace workarounds.
2. **Legacy S3 (`deep`) & `xorg-x11-drv-nvidia-power` Architecture:** Designed for hardware requiring ACPI S3 sleep or environments running vendor userspace sleep units alongside an idempotent post-upgrade `install-fix.sh` script.

---

## Architectural Comparison: S3 (`deep`) vs. `s2idle` on NVIDIA Wayland

Before modifying any system configuration, distinguish how the Linux kernel, `systemd`, and the NVIDIA kernel module coordinate across both sleep states.

| Technical Dimension | `deep` Mode (ACPI S3) | `s2idle` Mode (Suspend-to-Idle) |
| :--- | :--- | :--- |
| **Hardware Power Behavior** | CPU and primary power rails are cut completely; only system RAM stays powered in self-refresh. The GPU loses all power and its VRAM must be evacuated. | CPU enters its deepest idle C-state while PCIe devices transition via runtime power management (RTD3 / `D3cold`) without tearing down the entire bus hierarchy. |
| **VRAM Preservation Path** | Must copy all active VRAM allocations (e.g., 8 GB on an RTX 4060) into system RAM and disk swap prior to entering S3. | Preserves VRAM allocations via `PreserveVideoMemoryAllocations`, but state transitions are coordinated directly through kernel suspend notifiers. |
| **Primary Failure Modes** | Exact 60-second stall waiting on `user.slice` cgroup freeze, `NV_ERR_NO_MEMORY` during VRAM dumps, and Wayland rendering collisions. | Wake hangs if software KMS/DRM state is torn down during DPMS blanking (`drmModeAtomicCommit`), or PCIe link initialization failures on AMD platforms without `pcie_aspm=off`. |
| **Userspace Patch Overhead** | High — requires overriding vendor `nvidia-suspend-nofreeze.conf`, splitting suspend timeouts, a Btrfs non-CoW swapfile, memory compaction, and pre-suspend display blanking. | Minimal — runs reliably on a **clean baseline** (`nvidia-persistenced.service` + minimal kernel arguments) without custom `systemd-suspend` drop-ins. |

```mermaid
flowchart TD
    START["Start Suspend Diagnostics<br/>(Fedora + GNOME Wayland + NVIDIA)"] --> CHECK_SLEEP["Check Active Sleep Mode<br/>cat /sys/power/mem_sleep"]
    CHECK_SLEEP -->|"s2idle active<br/>Driver v595+ (Kernel Notifiers)"| PATH_A["Path 1: Clean s2idle Baseline<br/>• Remove legacy fix-suspend drop-ins<br/>• Enable nvidia-persistenced.service<br/>• Set mem_sleep_default=s2idle pcie_aspm=off"]
    CHECK_SLEEP -->|"deep (S3) active or<br/>xorg-x11-drv-nvidia-power installed"| PATH_B["Path 2: S3 & Userspace Patch Stack<br/>• Override nvidia-suspend-nofreeze.conf<br/>• Split TimeoutSec=120 & Freeze=5s<br/>• Btrfs non-CoW swapfile + compact_memory<br/>• Pre-suspend Wayland lock & blank"]
    PATH_A --> VERIFY["Verify Logs & Run 3x Cycle Matrix<br/>journalctl -b -1 -k"]
    PATH_B --> VERIFY
```

---

## Stage 1: Forensic Triage Before Changing Any Configuration

Do not guess the root cause of a suspend failure. Run these four inspection commands to capture the exact state of your kernel sleep interface, NVIDIA module parameters, and active `systemd` drop-ins:

```bash
# 1. Inspect kernel-supported sleep states and active mode ([...])
cat /sys/power/mem_sleep

# 2. Inspect active NVIDIA kernel module parameters
cat /proc/driver/nvidia/params | grep -E "PreserveVideoMemoryAllocations|UseKernelSuspendNotifiers|TemporaryFilePath|EnableGpuFirmware"

# 3. Inspect all active drop-ins and overrides on systemd-suspend.service
systemd-analyze cat-service systemd-suspend.service | grep -E "TimeoutSec|FREEZE|ExecStart"

# 4. Inspect kernel suspend/resume traces from the previous boot
journalctl -b -1 -k | grep -E "PM: suspend|PM: resume|NVRM|xHC"
```

### Log-to-Root-Cause Triage Matrix

| Evidence in Command Output | Failure Classification | Resolution Path |
| :--- | :--- | :--- |
| `Failed to freeze unit 'user.slice': Connection timed out` after a 60-second delay | **Cgroup Freeze Deadlock:** Wayland resisted cgroup freezing while `systemd` waited out its 60-second default timeout. | Follow Path 2 (`FREEZE_USER_SESSION_TIMEOUT_SEC=5` + `wayland-pre-suspend-blank.service`). |
| `User sessions remain unfrozen on explicit request ($SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=0)` followed by a frozen cursor on wake | **Vendor No-Freeze Injection:** `xorg-x11-drv-nvidia-power` disabled session freezing, causing Wayland rendering to collide with GPU power-down. | Shadow the vendor file via `/etc/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf`. |
| `NV_ERR_NO_MEMORY` in `dmesg` / `journalctl` and suspend aborts | **VRAM Dump Memory Pressure:** Physical RAM is fragmented or disk swap lacks headroom to stage VRAM contents. | Configure a Btrfs non-CoW swapfile + pre-suspend memory compaction unit. |
| Cursor freezes on the lockscreen after DPMS monitor sleep (no `PM: suspend entry`), accompanied by `drmModeAtomicCommit: Invalid argument` | **DPMS KMS State Teardown:** The driver discarded software GPU state during monitor blanking because `nvidia-persistenced` was inactive. | Run `sudo systemctl enable --now nvidia-persistenced.service`. |
| Journal stops abruptly at `PM: suspend entry (s2idle)` with zero `PM: suspend exit` lines | **Kernel / Bus Wake Hang:** Hardware link or firmware failed to reinitialize on wake. | Ensure `pcie_aspm=off` is set, enable `nvidia-persistenced`, and check for motherboard BIOS AGESA updates. |

> [!CAUTION] Never Test `systemctl freeze user.slice` Manually from an Active Session
> Never run `sudo systemctl freeze user.slice` from a terminal inside an active Wayland graphical session. Doing so immediately freezes the GNOME Shell compositor hosting your terminal, locking the screen with a continuous audio buffer loop that requires a hard reboot.

---

## Stage 2: Path 1 — Clean `s2idle` Baseline (Recommended for Modern Drivers)

If you run Fedora with modern NVIDIA Open Kernel drivers (`v595.80`, `v615.78+`, or `v620+`), the driver defaults to `UseKernelSuspendNotifiers: 1`. In this mode, VRAM suspend/resume is handled internally inside kernel notifiers, making `/usr/bin/nvidia-sleep.sh` and `xorg-x11-drv-nvidia-power` unnecessary—and often counterproductive if mixed with legacy workarounds.

### 1. Purge Legacy S3 Patches and Orphan Symlinks

Remove any leftover drop-ins or stale symlinks inside `/etc/systemd/system/` so `systemd-suspend.service` executes cleanly:

```bash
# Remove legacy suspend drop-in overrides if present
sudo rm -f /etc/systemd/system/systemd-suspend.service.d/timeout.conf
sudo rm -f /etc/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf
sudo rm -f /etc/systemd/system/systemd-suspend.service.d/disable-freeze.conf

# Disable and remove legacy S3 pre-suspend units and symlinks
sudo systemctl disable --now nvidia-pre-suspend-memory.service wayland-pre-suspend-blank.service 2>/dev/null || true
sudo rm -f /etc/systemd/system/nvidia-pre-suspend-memory.service
sudo rm -f /etc/systemd/system/wayland-pre-suspend-blank.service
sudo rm -f /etc/systemd/system/systemd-suspend.service.wants/nvidia-pre-suspend-memory.service
sudo rm -f /etc/systemd/system/suspend.target.wants/wayland-pre-suspend-blank.service

# Reload systemd dependency graph and verify zero leftovers
sudo systemctl daemon-reload
find /etc/systemd/system/ -name "*nvidia*" -o -name "*wayland-pre-suspend*"
```

The `find` command above must return empty output.

### 2. Install Version-Aligned Open Kernel Modules via RPM Fusion

On Fedora with RPM Fusion enabled, install `akmod-nvidia` (rather than `akmod-nvidia-open`, whose package updates frequently lag behind CUDA/Xorg userspace libraries). During module compilation, `akmod-nvidia` checks `nvidia-kmod-noopen-pciids.txt` and automatically builds `kernel-open` for Ada Lovelace GPUs (such as the RTX 4060 `10de:2882`), while applying `set_driver_defaults.patch` to enable VRAM preservation out of the box:

```bash
# Ensure kernel-devel matches the currently running kernel
sudo dnf install -y kernel-devel-$(uname -r) akmod-nvidia xorg-x11-drv-nvidia-cuda

# Trigger module compilation immediately without waiting for reboot
sudo akmods --force

# Verify built module version and license before rebooting
modinfo -F version nvidia
modinfo -F license nvidia
```

Confirm that `modinfo -F license nvidia` outputs **`Dual MIT/GPL`**, verifying that the open kernel module was built.

### 3. Configure Minimal Kernel Parameters via `grubby`

Set `s2idle` as the default sleep mode and keep `pcie_aspm=off`. On AMD processor platforms paired with discrete NVIDIA GPUs, `pcie_aspm=off` is a physical PCIe bus stability requirement—removing it breaks PCIe link negotiation during early GPU initialization:

```bash
# Remove obsolete or redundant flags if present
sudo grubby --update-kernel=ALL --remove-args="nouveau.runpm=0 nvidia.NVreg_PreserveVideoMemoryAllocations=1"

# Blacklist nouveau and enforce s2idle + PCIe ASPM disable
sudo grubby --update-kernel=ALL --args="rd.driver.blacklist=nouveau,nova_core modprobe.blacklist=nouveau,nova_core mem_sleep_default=s2idle pcie_aspm=off"

# Rebuild initramfs across all installed kernels
sudo dracut -f --regenerate-all
```

### 4. Enable `nvidia-persistenced.service` (Zero-Trade-Off Fix)

After rebooting, enable the NVIDIA Persistence Daemon so the driver retains its software state in system RAM whenever the display enters DPMS power-saving blanking:

```bash
sudo systemctl enable --now nvidia-persistenced.service
systemctl status nvidia-persistenced.service --no-pager
```

> [!NOTE] Power and Thermal Impact of `nvidia-persistenced`
> Enabling `nvidia-persistenced.service` does **not** keep the GPU locked in a high-power state at idle. Modern GPUs still drop dynamically into their lowest hardware power state (`P8` / RTD3) when idle; the daemon solely prevents the driver from tearing down KMS/DRM software structures in system memory.

### 5. Isolate Heavy CUDA/LLM Services During Suspend (Optional for AI Workstations)

If you run local inference servers such as **Ollama** that hold 4–7 GB of VRAM continuously allocated, isolate suspend failures caused by VRAM saturation without altering GPU driver settings—configure `systemd` to stop Ollama cleanly before `sleep.target` activates:

```bash
sudo systemctl edit ollama.service
```

Add the following override directives:

```ini
[Unit]
Conflicts=sleep.target
Before=sleep.target
```

---

## Stage 3: Path 2 — Complete S3 (`deep`) & Vendor Power Patch Stack

If your hardware requires ACPI S3 (`deep`) sleep or you have `xorg-x11-drv-nvidia-power` installed, applying a single tweak will not prevent freezes. All five components below operate together in strict sequence to prevent Wayland deadlocks and VRAM dump out-of-memory aborts.

### 1. Neutralize Vendor `nvidia-suspend-nofreeze.conf`

The `xorg-x11-drv-nvidia-power` package installs `/usr/lib/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf` containing `Environment = SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false`. Do not delete the file in `/usr/lib/` because `dnf update` will recreate it.

Instead, place an empty drop-in file with the **exact same filename** in `/etc/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf` containing only an empty section header:

```ini
# Override vendor config: re-enable user session freeze.
# This empty drop-in neutralizes SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false from /usr/lib/.
[Service]
```

### 2. Decouple Overall Suspend Timeout from Session Freeze Timeout

Create `/etc/systemd/system/systemd-suspend.service.d/timeout.conf` to grant up to 120 seconds for dumping VRAM to disk swap while capping the Wayland cgroup freeze attempt at 5 seconds:

```ini
[Service]
TimeoutSec=120
Environment="SYSTEMD_SLEEP_FREEZE_USER_SESSION_TIMEOUT_SEC=5"
```

> [!WARNING] Never Set `TimeoutSec` to a Low Value
> Never configure `TimeoutSec=5`. That directive governs the **entire** `systemd-suspend.service` lifecycle. Because flushing 8 GB of VRAM to a disk swapfile takes longer than 5 seconds, `systemd` will terminate the suspend service mid-flight—leaving the monitor dark while fans and GPU remain powered and unresponsive.

### 3. Halt Wayland Rendering Prior to GPU Power-Down (`wayland-pre-suspend-blank.service`)

Create `/etc/systemd/system/wayland-pre-suspend-blank.service` to lock all user sessions (triggering GNOME to blank the screen via DPMS) and insert a 2-second grace delay so Wayland's render loop halts completely before the NVIDIA driver touches VRAM:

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

### 4. Btrfs Non-CoW Swapfile & Pre-Suspend Physical Memory Compaction

To guarantee both disk swap capacity and a contiguous block of physical RAM for staging VRAM dumps, create a 20 GB Btrfs swapfile with Copy-on-Write disabled (`chattr +C` must run **before** allocating blocks):

```bash
sudo touch /swapfile
sudo chattr +C /swapfile
sudo fallocate -l 20G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon -p 50 /swapfile
echo "/swapfile none swap defaults,pri=50 0 0" | sudo tee -a /etc/fstab
```

Next, create `/etc/systemd/system/nvidia-pre-suspend-memory.service` to flush dirty page caches and compact fragmented physical RAM immediately before suspend:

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

### 5. Idempotent Post-Upgrade Automation Script (`install-fix.sh`)

Whenever `dnf update` upgrades the NVIDIA driver, `/usr/bin/nvidia-sleep.sh` may be overwritten with the stock version containing `chvt 63`. Store the configuration files above in a dedicated directory alongside this `install-fix.sh` script to reapply patches, restore SELinux contexts (`restorecon`), and validate `systemd` state in one step:

```bash
#!/bin/bash
set -euo pipefail

if [ "${EUID}" -ne 0 ]; then
    echo "ERROR: Run this script with sudo."
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="/etc/systemd/system/systemd-suspend.service.d"

mkdir -p "${TARGET_DIR}"

# 1. Deploy drop-in overrides to /etc/systemd/system/
cp "${SCRIPT_DIR}/nvidia-suspend-nofreeze.conf" "${TARGET_DIR}/nvidia-suspend-nofreeze.conf"
cp "${SCRIPT_DIR}/timeout.conf" "${TARGET_DIR}/timeout.conf"

# 2. Deploy custom pre-suspend services
cp "${SCRIPT_DIR}/wayland-pre-suspend-blank.service" /etc/systemd/system/wayland-pre-suspend-blank.service
cp "${SCRIPT_DIR}/nvidia-pre-suspend-memory.service" /etc/systemd/system/nvidia-pre-suspend-memory.service

# 3. Restore SELinux file contexts so systemd does not silently ignore new units
restorecon -v "${TARGET_DIR}"/*.conf 2>/dev/null || true
restorecon -v /etc/systemd/system/wayland-pre-suspend-blank.service 2>/dev/null || true
restorecon -v /etc/systemd/system/nvidia-pre-suspend-memory.service 2>/dev/null || true

# 4. Patch nvidia-sleep.sh to avoid VT-switching conflicts on Wayland
if [ -f /usr/bin/nvidia-sleep.sh ]; then
    sed -i 's/^[[:space:]]*chvt 63/#chvt 63/g' /usr/bin/nvidia-sleep.sh
    sed -i 's/^[[:space:]]*fgconsole >/#fgconsole >/g' /usr/bin/nvidia-sleep.sh
fi

systemctl daemon-reload
systemctl enable wayland-pre-suspend-blank.service nvidia-pre-suspend-memory.service

# 5. Verify that FREEZE_USER_SESSIONS=false is no longer active
if systemd-analyze cat-service systemd-suspend.service 2>/dev/null | grep -q "FREEZE_USER_SESSIONS=false"; then
    echo "FAILED: FREEZE_USER_SESSIONS=false is still active!"
    exit 1
fi

echo "OK: All NVIDIA suspend/resume overrides applied and verified."
```

> [!IMPORTANT] SELinux Context Enforcement on Fedora
> Never omit `restorecon -v` after copying `.service` or `.conf` files from a user directory into `/etc/systemd/system/`. On Fedora systems running SELinux in Enforcing mode, unit files retaining `user_home_t` labels are silently ignored by `systemd` without obvious errors.

---

## Verification Matrix & Lockscreen Escape Hatch

After applying either Path 1 or Path 2 and rebooting, validate stability across three isolated test scenarios:

1. **Test A (3x Cycles with Idle VRAM):** Close GPU-heavy applications, run `systemctl suspend`, wait 10 seconds, and wake the machine. Repeat three times.
2. **Test B (3x Cycles Under GPU / CUDA Load):** Load a workload occupying significant VRAM (such as a local LLM or active 3D viewport) and run three suspend/resume cycles.
3. **Test C (1x DPMS Lockscreen Cycle):** Leave the machine idle until the monitor turns off completely via DPMS timeout, wait 1 minute, and wake the screen to verify cursor responsiveness on the lockscreen.

After each wake cycle, inspect the kernel suspend/resume pairing:

```bash
journalctl -b 0 -k | grep -E "PM: suspend|PM: resume|NVRM"
```

Every `PM: suspend entry` line **must** have a matching `PM: suspend exit` line. If the system hangs on wake and requires a hard power-off, inspect the tail of the failed boot on your next startup:

```bash
journalctl -b -1 --no-pager | tail -60
ls -la /sys/fs/pstore/
```

> [!TIP] Quick Lockscreen Escape Hatch Without a Hard Reboot
> If the mouse cursor freezes on the lockscreen after waking from DPMS monitor sleep, **do not reach for the physical power button immediately**. Press **`Ctrl + Alt + F3`** to switch to a text virtual terminal, wait 1–2 seconds, and press **`Ctrl + Alt + F2`** (or `F1`) to return to GNOME Wayland. Switching VTs forces a display pipeline re-modeset and frequently unfreezes the cursor without losing your active desktop session.

---

## Frequently Asked Questions (FAQ)

### Why does setting both `TimeoutSec=5` and `FREEZE_USER_SESSION_TIMEOUT_SEC=5` turn off the screen while leaving fans spinning?

`TimeoutSec` limits the total runtime of `systemd-suspend.service`, whereas `FREEZE_USER_SESSION_TIMEOUT_SEC` only bounds the userspace cgroup freeze phase. Dumping several gigabytes of VRAM to a disk swapfile takes longer than 5 seconds, so `TimeoutSec=5` kills the suspend service mid-operation. Keep `TimeoutSec=120` and restrict only the freeze timeout to `5`.

### How do I prevent vendor `nvidia-suspend-nofreeze.conf` from returning after `dnf update`?

Place an empty file with the exact same name (`nvidia-suspend-nofreeze.conf`) inside `/etc/systemd/system/systemd-suspend.service.d/`. In `systemd`'s configuration hierarchy, files under `/etc/systemd/system/` always override identically named files in `/usr/lib/systemd/system/`, and `dnf` never overwrites administrator overrides in `/etc/`. Verify after driver updates with `systemd-analyze cat-service systemd-suspend.service | grep FREEZE`.

### When should I use the Clean `s2idle` Baseline instead of the 5-part `fix-suspend/` stack?

Use the **Clean `s2idle` Baseline** (Path 1) when running modern NVIDIA Open Kernel drivers (`v595+` / `v615+` / `v620+`) on Fedora with `mem_sleep_default=s2idle`, because the driver's kernel suspend notifiers manage VRAM transitions natively. Use the full patch stack (Path 2) only if your hardware requires ACPI S3 (`deep`) sleep or if `xorg-x11-drv-nvidia-power` is installed.

### Why must `chattr +C` on a Btrfs swapfile run before `fallocate`?

On Btrfs filesystems, the `No_COW` (`+C`) attribute only applies to data extents allocated **after** the flag is set on an empty file. Running `fallocate` before `chattr +C` leaves the allocated extents Copy-on-Write enabled, causing `swapon` to reject the file with `Invalid argument`.
