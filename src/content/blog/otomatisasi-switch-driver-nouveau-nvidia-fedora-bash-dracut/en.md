---
title: "Automating Nouveau ↔ NVIDIA Driver Switching on Fedora with Bash & Dracut"
seoTitle: "Automate Nouveau ↔ NVIDIA Switching on Fedora"
description: "Hardened Bash script for switching between Nouveau and NVIDIA drivers on Fedora: syncing GRUB grubby, modprobe masks, dracut initramfs, and systemd."
pubDate: 2026-12-09
lang: "en"
slug: "automating-nouveau-nvidia-driver-switching-fedora-bash-dracut"
tags: ["fedora", "linux", "nvidia", "nouveau", "bash", "dracut", "grub", "systemd"]
series: "NVIDIA Driver & Power Management on Fedora"
seriesOrder: 2
draft: false
---

On a Fedora Linux workstation equipped with a modern discrete NVIDIA GPU (such as the Ada Lovelace RTX 4060), daily workloads often split cleanly into two profiles: roughly 90–95% of desktop time goes toward web browsing, code editing, and terminal work that need zero CUDA acceleration, while the remaining 5–10% demands full NVIDIA performance for local LLM inference, 3D rendering, or parallel compute.

Manually toggling between the open-source **`nouveau`** driver and the official **`nvidia`** kernel module on Fedora involves far more than swapping a single module blacklist. Without strict synchronization across three layers—**GRUB kernel arguments**, **early-boot `modprobe` rules inside `initramfs`**, and **`systemd` service/drop-in lifecycles**—a driver switch easily leaves the system stuck in boot loops, VESA `800x600` fallback resolution, flooded with `NVRM: GPU is already bound to nouveau` errors, or deadlocked on suspend.

Building on [[mengatasi-freeze-delay-suspend-nvidia-fedora-wayland|our technical runbook on fixing NVIDIA suspend freezes and delays on Fedora Wayland]], this article dissects the internal boot-time mechanics of GPU driver binding on Fedora and provides an idempotent Bash automation script for clean, bidirectional switching.

---

## First-Principles Analysis: Why Driver Switching Requires 3-Layer Synchronization

Most manual driver-switching attempts fail because users only drop a blacklist file into `/etc/modprobe.d/` and reboot. On modern distributions like Fedora that rely on early Kernel Mode Setting (KMS) and `systemd`, GPU initialization happens long before the root filesystem (`/`) is mounted:

```mermaid
flowchart TD
    BOOT["1. Bootloader (GRUB2)<br/>Reads kernel arguments via grubby<br/>(rd.driver.blacklist & mem_sleep_default)"] --> INITRAMFS["2. Early Userspace (initramfs / dracut)<br/>Loads embedded /etc/modprobe.d/* & GSP firmware<br/>before mounting root filesystem"]
    INITRAMFS --> UDEV["3. PCI Device Probing (systemd-udevd)<br/>Binds PCI ID 10de:2882 to either<br/>nvidia OR nouveau based on blacklists"]
    UDEV --> SYSTEMD["4. Late Userspace (systemd)<br/>Starts nvidia-persistenced, nvidia-powerd,<br/>and systemd-suspend.service.d/ drop-ins"]
    SYSTEMD --> WAYLAND["5. Compositor (GNOME Mutter Wayland)<br/>Initializes DRM/KMS & graphical session"]
```

Whenever any of the first four stages falls out of sync with the target driver, predictable failures occur:

1. **GRUB vs. `initramfs` (`dracut`) Desynchronization:** The `/boot/initramfs-$(uname -r).img` archive embeds a snapshot of `/etc/modprobe.d/` and firmware blobs captured at the moment the image was built. Modifying `/etc/modprobe.d/nvidia-nouveau.conf` without running `dracut --force` leaves `udev` loading the previous driver during early boot before `/etc/` on disk is ever read.
2. **Orphan `systemd` Services & Broken Symlinks:** When switching to `nouveau`, background daemons such as `nvidia-persistenced.service` and `nvidia-powerd.service` remain enabled, repeatedly probing the blacklisted `nvidia` module and flooding the journal with `NVRM: GPU is already bound to nouveau`. Worse, deleting custom unit files in `/etc/systemd/system/` without first disabling them leaves dangling symlinks inside `.wants/` directories—causing `systemd-suspend.service` to fail dependency resolution and drop straight to an unresponsive TTY fallback screen.
3. **Hardware-Level Invariants (`pcie_aspm=off` & GSP Firmware):** As established in [[debugging-nvidia-rtx-4060-suspend-resume-fedora-wayland|our RTX 4060 debugging post-mortem]], `pcie_aspm=off` on AMD + NVIDIA platforms is not proprietary-driver baggage; it is a physical PCIe bus stability requirement for **both drivers**. Additionally, `nouveau` on Ada Lovelace (`AD107`) requires the `nvidia-gpu-firmware` package baked into `initramfs` to initialize the GPU System Processor (GSP).

---

## System State Comparison Matrix: Nouveau vs. NVIDIA

The table below summarizes every system configuration managed symmetrically by the switcher script across both driver states:

| System Component | Target State: **Nouveau** | Target State: **NVIDIA (Open Kernel)** |
| :--- | :--- | :--- |
| **GRUB Blacklist Arguments** | `rd.driver.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm` + `modprobe.blacklist=...` | `rd.driver.blacklist=nouveau,nova_core` + `modprobe.blacklist=nouveau,nova_core` |
| **Sleep Mode (`mem_sleep_default`)** | `mem_sleep_default=s2idle` *(mandatory; S3 `deep` fails wake on RTX 4060)* | `mem_sleep_default=s2idle` *(or preserved per host sleep profile)* |
| **PCIe Bus Invariant** | `pcie_aspm=off` *(retained; prevents VESA 800x600 fallback)* | `pcie_aspm=off` *(retained)* |
| **Vendor Blacklist (`/etc/modprobe.d/nvidia-nouveau.conf`)** | Masked to `/dev/null` (`ln -sf /dev/null ...`) so `nouveau` can load | Unmasked (`rm -f`) so vendor blacklist blocks `nouveau` |
| **GSP Firmware (`nvidia-gpu-firmware`)** | Must be installed on host & bundled into `initramfs` | Unused by official module (uses driver's internal GSP) |
| **NVIDIA Daemons (`nvidia-persistenced`, `nvidia-powerd`)** | `systemctl disable --now` | `systemctl enable --now` (`nvidia-persistenced`) |
| **Custom Suspend Configs (`fix-suspend/`)** | Purged completely along with all `.wants/` symlinks | Matched to profile: **Clean `s2idle` Baseline** (empty) or **S3 Patch Stack** |
| **Early Boot Image (`initramfs`)** | Rebuilt via `dracut --force` | Rebuilt via `dracut --force` |

> [!IMPORTANT] Why Mask `/etc/modprobe.d/nvidia-nouveau.conf` with `ln -sf /dev/null`?
> RPM Fusion's NVIDIA driver packages ship a blacklist rule at `/usr/lib/modprobe.d/nvidia-nouveau.conf` (or `/etc/modprobe.d/`). Creating a symlink with the exact same filename in `/etc/modprobe.d/nvidia-nouveau.conf` pointing to `/dev/null` follows standard `modprobe` and `systemd` masking semantics: it overrides the vendor rule cleanly without editing package-owned files that `dnf` would restore on updates.

---

## Prerequisites Before Running the Switcher

Before using the automation script, ensure the base packages and kernel invariants for both drivers are present on your Fedora installation:

```bash
# 1. Install NVIDIA Open Kernel driver packages (akmod-nvidia) and Nouveau GSP firmware
sudo dnf install -y kernel-devel-$(uname -r) akmod-nvidia xorg-x11-drv-nvidia-cuda nvidia-gpu-firmware

# 2. Force immediate compilation of the NVIDIA kernel module for the running kernel
sudo akmods --force

# 3. Ensure the mandatory PCIe bus parameter is present in GRUB
sudo grubby --update-kernel=ALL --args="pcie_aspm=off"
```

Verify that the GSP firmware blobs for your GPU exist on disk (example for RTX 4060 / `AD107`):

```bash
ls -la /usr/lib/firmware/nvidia/ad107/gsp/
```

When those `.bin` / `.bin.zst` firmware files are present, `dracut` automatically includes them whenever `initramfs` is regenerated.

---

## Hardened `switch-gpu.sh` Implementation

The script below improves upon earlier switcher iterations by incorporating three reliability fixes uncovered during extended testing:

1. **Orphan Symlink Prevention:** Explicitly runs `systemctl disable --now` before deleting custom unit files and sweeps `.wants/` directories for leftover symlinks, preventing `systemd-suspend.service` dependency failures.
2. **`pcie_aspm=off` Invariant Protection & GSP Firmware Validation:** Never strips `pcie_aspm=off` when transitioning to `nouveau`, and checks whether `nvidia-gpu-firmware` is installed before unloading NVIDIA so the system never boots into `800x600` VESA fallback.
3. **Dual NVIDIA Profiles (`clean-s2idle` vs. `s3-patches`):** Supports both the **Clean `s2idle` Baseline** (recommended for `v595+` drivers using kernel suspend notifiers) and the **Legacy S3 Patch Stack** for machines requiring ACPI S3 (`deep`) sleep alongside the `fix-suspend/` directory.

Save the script below as `switch-gpu.sh` in your project directory:

```bash
#!/bin/bash

# ==============================================================================
# GPU Driver Switcher (NOUVEAU <-> NVIDIA) v3 — Hardened for Fedora Wayland
# Target: Fedora Linux (GRUB2 + grubby, dracut, systemd, GNOME Wayland)
# ==============================================================================

set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
    echo "ERROR: This script must be run as root."
    echo "Example: sudo ./switch-gpu.sh"
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FIX_SUSPEND_DIR="${SCRIPT_DIR}/fix-suspend"

# ------------------------------------------------------------------------------
# HELPER FUNCTIONS
# ------------------------------------------------------------------------------
cleanup_nvidia_suspend_units() {
    echo "=> Cleaning up custom NVIDIA suspend units and drop-ins..."

    systemctl disable --now nvidia-pre-suspend-memory.service 2>/dev/null || true
    systemctl disable --now wayland-pre-suspend-blank.service 2>/dev/null || true

    rm -f /etc/systemd/system/systemd-suspend.service.d/timeout.conf
    rm -f /etc/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf
    rm -f /etc/systemd/system/systemd-suspend.service.d/disable-freeze.conf

    rm -f /etc/systemd/system/nvidia-pre-suspend-memory.service
    rm -f /etc/systemd/system/wayland-pre-suspend-blank.service

    # Remove any orphan symlinks so systemd's dependency tree stays clean
    rm -f /etc/systemd/system/systemd-suspend.service.wants/nvidia-pre-suspend-memory.service
    rm -f /etc/systemd/system/suspend.target.wants/wayland-pre-suspend-blank.service
    rm -f /etc/systemd/system/hibernate.target.wants/wayland-pre-suspend-blank.service

    systemctl daemon-reload
}

ensure_btrfs_swapfile() {
    if [ ! -f /swapfile ]; then
        echo "=> Creating 20GB swapfile (disabling Btrfs CoW prior to allocation)..."
        touch /swapfile
        chattr +C /swapfile
        fallocate -l 20G /swapfile
        chmod 600 /swapfile
        mkswap /swapfile
        swapon -p 50 /swapfile
        if ! grep -q "^/swapfile[[:space:]]" /etc/fstab; then
            echo "/swapfile none swap defaults,pri=50 0 0" >> /etc/fstab
        fi
    else
        echo "=> /swapfile already exists, skipping creation."
    fi
}

# ------------------------------------------------------------------------------
# INTERACTIVE MENU
# ------------------------------------------------------------------------------
clear
echo "=============================================================="
echo "    FEDORA GPU DRIVER SWITCHER (NOUVEAU <-> NVIDIA)           "
echo "=============================================================="
echo "1) Nouveau (Open-Source Driver)"
echo "   - Ideal for browsing, terminal work, and light daily tasks."
echo "   - Enforces s2idle, preserves pcie_aspm=off, and purges all"
echo "     NVIDIA background daemons and suspend drop-ins."
echo "--------------------------------------------------------------"
echo "2) NVIDIA Open Kernel — Clean s2idle Baseline (Recommended)"
echo "   - For modern drivers (v595+ / v615+ / v620+) using kernel"
echo "     suspend notifiers without legacy userspace patches."
echo "--------------------------------------------------------------"
echo "3) NVIDIA Open Kernel — Legacy S3 (deep) + fix-suspend/ Stack"
echo "   - For hardware requiring ACPI S3 (deep) sleep or systems"
echo "     running xorg-x11-drv-nvidia-power + 20GB Btrfs swapfile."
echo "--------------------------------------------------------------"
echo "4) Cancel / Exit"
echo "=============================================================="

read -rp "Enter your choice (1/2/3/4): " choice

case "${choice}" in
    1)
        echo ""
        echo "=== STARTING TRANSITION TO NOUVEAU ==="

        if ! rpm -q nvidia-gpu-firmware >/dev/null 2>&1; then
            echo "WARNING: 'nvidia-gpu-firmware' package is not installed!"
            echo "         On RTX 20/30/40 GPUs, nouveau requires GSP firmware"
            echo "         or display output will fall back to VESA 800x600."
            read -rp "Install nvidia-gpu-firmware now via dnf? (y/n): " install_fw
            if [[ "${install_fw}" =~ ^[Yy]$ ]]; then
                dnf install -y nvidia-gpu-firmware
            fi
        fi

        echo "=> [1/5] Configuring GRUB kernel arguments for Nouveau..."
        grubby --update-kernel=ALL --remove-args="rd.driver.blacklist=nouveau,nova_core modprobe.blacklist=nouveau,nova_core nvidia.NVreg_PreserveVideoMemoryAllocations=1"
        grubby --update-kernel=ALL --args="rd.driver.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm modprobe.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm mem_sleep_default=s2idle pcie_aspm=off"

        echo "=> [2/5] Masking NVIDIA's built-in nouveau blacklist..."
        ln -sf /dev/null /etc/modprobe.d/nvidia-nouveau.conf

        echo "=> [3/5] Disabling NVIDIA background services..."
        systemctl disable --now nvidia-persistenced.service 2>/dev/null || true
        systemctl disable --now nvidia-powerd.service 2>/dev/null || true
        systemctl disable --now nvidia-cdi-refresh.service 2>/dev/null || true
        systemctl disable --now nvidia-cdi-refresh.path 2>/dev/null || true

        echo "=> [4/5] Purging NVIDIA suspend configurations..."
        cleanup_nvidia_suspend_units

        echo "=> [5/5] Rebuilding initramfs (dracut --force)..."
        dracut --force

        echo ""
        echo "=== VERIFYING NOUVEAU CONFIGURATION ==="
        grubby --info=DEFAULT | grep -E "^(kernel|args)="
        echo "Remaining NVIDIA units in /etc/systemd/system/:"
        find /etc/systemd/system/ -name "*nvidia*" -o -name "*wayland-pre-suspend*" || true
        echo "Done! System is configured for Nouveau upon reboot."
        ;;

    2)
        echo ""
        echo "=== STARTING TRANSITION TO NVIDIA (CLEAN S2IDLE BASELINE) ==="

        echo "=> [1/5] Setting minimal GRUB kernel arguments..."
        grubby --update-kernel=ALL --remove-args="rd.driver.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm modprobe.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm nouveau.runpm=0 nvidia.NVreg_PreserveVideoMemoryAllocations=1"
        grubby --update-kernel=ALL --args="rd.driver.blacklist=nouveau,nova_core modprobe.blacklist=nouveau,nova_core mem_sleep_default=s2idle pcie_aspm=off"

        echo "=> [2/5] Unmasking vendor nouveau blacklist..."
        rm -f /etc/modprobe.d/nvidia-nouveau.conf

        echo "=> [3/5] Purging legacy S3 suspend drop-ins..."
        cleanup_nvidia_suspend_units

        echo "=> [4/5] Enabling nvidia-persistenced.service..."
        systemctl enable --now nvidia-persistenced.service 2>/dev/null || true

        echo "=> [5/5] Rebuilding initramfs (dracut --force)..."
        dracut --force

        echo ""
        echo "=== VERIFYING NVIDIA (CLEAN BASELINE) CONFIGURATION ==="
        grubby --info=DEFAULT | grep -E "^(kernel|args)="
        echo "nvidia-persistenced status: $(systemctl is-enabled nvidia-persistenced.service 2>/dev/null || echo 'disabled')"
        echo "Done! System is configured for NVIDIA (s2idle baseline) upon reboot."
        ;;

    3)
        echo ""
        echo "=== STARTING TRANSITION TO NVIDIA (LEGACY S3 + FIX-SUSPEND STACK) ==="

        if [ ! -d "${FIX_SUSPEND_DIR}" ]; then
            echo "ERROR: Directory ${FIX_SUSPEND_DIR} not found!"
            exit 1
        fi

        echo "=> [1/7] Configuring GRUB kernel arguments for S3 + VRAM Preservation..."
        grubby --update-kernel=ALL --remove-args="rd.driver.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm modprobe.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm nouveau.runpm=0"
        grubby --update-kernel=ALL --args="rd.driver.blacklist=nouveau,nova_core modprobe.blacklist=nouveau,nova_core nvidia.NVreg_PreserveVideoMemoryAllocations=1 pcie_aspm=off"

        echo "=> [2/7] Unmasking vendor nouveau blacklist..."
        rm -f /etc/modprobe.d/nvidia-nouveau.conf

        echo "=> [3/7] Enabling NVIDIA services..."
        systemctl enable --now nvidia-persistenced.service 2>/dev/null || true
        systemctl enable nvidia-powerd.service 2>/dev/null || true

        echo "=> [4/7] Deploying override configs and pre-suspend units..."
        mkdir -p /etc/systemd/system/systemd-suspend.service.d/
        cp "${FIX_SUSPEND_DIR}/timeout.conf" /etc/systemd/system/systemd-suspend.service.d/timeout.conf
        cp "${FIX_SUSPEND_DIR}/nvidia-suspend-nofreeze.conf" /etc/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf
        cp "${FIX_SUSPEND_DIR}/nvidia-pre-suspend-memory.service" /etc/systemd/system/nvidia-pre-suspend-memory.service
        cp "${FIX_SUSPEND_DIR}/wayland-pre-suspend-blank.service" /etc/systemd/system/wayland-pre-suspend-blank.service

        restorecon -v /etc/systemd/system/systemd-suspend.service.d/*.conf 2>/dev/null || true
        restorecon -v /etc/systemd/system/nvidia-pre-suspend-memory.service 2>/dev/null || true
        restorecon -v /etc/systemd/system/wayland-pre-suspend-blank.service 2>/dev/null || true

        systemctl daemon-reload
        systemctl enable nvidia-pre-suspend-memory.service wayland-pre-suspend-blank.service

        echo "=> [5/7] Ensuring 20GB Btrfs swapfile exists..."
        ensure_btrfs_swapfile

        echo "=> [6/7] Patching nvidia-sleep.sh (disabling chvt 63)..."
        if [ -f /usr/bin/nvidia-sleep.sh ]; then
            sed -i 's/^[[:space:]]*chvt 63/#chvt 63/g' /usr/bin/nvidia-sleep.sh
            sed -i 's/^[[:space:]]*fgconsole >/#fgconsole >/g' /usr/bin/nvidia-sleep.sh
        fi

        echo "=> [7/7] Rebuilding initramfs (dracut --force)..."
        dracut --force

        echo ""
        echo "=== VERIFYING NVIDIA (S3 PATCH STACK) CONFIGURATION ==="
        grubby --info=DEFAULT | grep -E "^(kernel|args)="
        ls -la /etc/systemd/system/systemd-suspend.service.d/
        echo "Done! System is configured for NVIDIA (S3 stack) upon reboot."
        ;;

    4)
        echo "Operation cancelled."
        exit 0
        ;;

    *)
        echo "Invalid choice! Enter 1, 2, 3, or 4."
        exit 1
        ;;
esac

echo ""
read -rp "Do you want to reboot the PC now? (y/n): " ask_restart
if [[ "${ask_restart}" =~ ^[Yy]$ ]]; then
    echo "Rebooting in 3 seconds..."
    sleep 3
    reboot
else
    echo "Remember to reboot so the new kernel module binding takes effect."
fi
```

Make the script executable:

```bash
chmod +x switch-gpu.sh
```

---

## Post-Reboot Verification & Diagnostic Checklist

Because kernel module binding to the PCIe GPU happens during boot, the new driver takes full effect after restarting. Run these four commands after logging back into the desktop to confirm zero driver conflicts remain:

```bash
# 1. Verify the active kernel driver bound to the GPU ('nvidia' or 'nouveau')
lspci -nnk | grep -A 3 -E "VGA|3D"

# 2. Confirm the active kernel command line parsed at boot
cat /proc/cmdline

# 3. Check the kernel ring buffer for module collisions or GSP firmware errors
journalctl -b 0 -k | grep -iE "nvidia|nouveau|gsp|NVRM"

# 4. Verify zero broken/orphan symlinks remain inside /etc/systemd/system/
find /etc/systemd/system/ -xtype l
```

### Expected Verification Output

- **Under `nouveau`:** `lspci -nnk` reports `Kernel driver in use: nouveau`, `journalctl -b 0 -k` logs `gsp: RM version: ...` with no `-2` initialization errors, and `systemctl is-active nvidia-persistenced.service` reports `inactive` without journal noise.
- **Under `nvidia`:** `lspci -nnk` reports `Kernel driver in use: nvidia`, `nvidia-smi` outputs GPU utilization and thermals normally, and `modinfo -F license nvidia` returns `Dual MIT/GPL`.
- **Broken symlink audit:** `find /etc/systemd/system/ -xtype l` must return empty output in both modes.

---

## Troubleshooting & Edge Cases During Driver Switching

| Symptom After Reboot | Root Cause | Resolution |
| :--- | :--- | :--- |
| **Display resolution drops to `800x600`** under Nouveau and connector reads `Unknown-1` | `nvidia-gpu-firmware` was not bundled into `initramfs`, or `pcie_aspm=off` was stripped from GRUB | Install `sudo dnf install -y nvidia-gpu-firmware`, ensure `pcie_aspm=off` appears in `grubby --info=ALL`, and run `sudo dracut --force --regenerate-all` |
| **Boot stalls at Plymouth splash screen** after switching from Nouveau to NVIDIA | Stale `initramfs` still embeds the `nouveau` mask or lacks the compiled `nvidia` module after a kernel bump | Switch to a TTY (`Ctrl + Alt + F3`), run `sudo akmods --force && sudo dracut --force --regenerate-all`, and `reboot` |
| **Triggering `suspend` drops to an unresponsive black TTY** under Nouveau | An orphan symlink remains in `/etc/systemd/system/systemd-suspend.service.wants/` pointing to a deleted NVIDIA unit | Run `find /etc/systemd/system/ -xtype l -delete && sudo systemctl daemon-reload` |
| **Logs flooded with `NVRM: GPU is already bound to nouveau`** under Nouveau | `nvidia-persistenced` or `nvidia-powerd` remained enabled while the `nvidia` kernel module was blacklisted | Run `sudo systemctl disable --now nvidia-persistenced.service nvidia-powerd.service` |
| **`grubby` changes do not apply to the newest kernel** after `dnf upgrade` | `grubby` updated only a single kernel entry rather than all BLS entries (`/boot/loader/entries/`) | Always pass `--update-kernel=ALL` to `grubby` and `--regenerate-all` to `dracut` |

---

## Frequently Asked Questions (FAQ)

### Can I hot-swap between Nouveau and NVIDIA on Fedora without rebooting?

On an active desktop running a GNOME Wayland session, unbinding the primary GPU holding the active framebuffer immediately crashes the Mutter compositor and closes all GUI applications. Using GRUB + `dracut` + reboot ensures the target kernel module binds cleanly during early KMS without leaving corrupted DRM memory state behind.

### Why is `dracut --force` mandatory every time I switch drivers on Fedora?

Fedora loads graphics drivers inside `initramfs` before mounting the root filesystem in order to render the graphical Plymouth boot screen and GDM login manager. Without rebuilding `initramfs` via `dracut --force`, changes to `/etc/modprobe.d/nvidia-nouveau.conf` and GSP firmware blobs are invisible during early boot, allowing the kernel to bind the wrong driver.

### What happens after I update the kernel or NVIDIA driver with `dnf upgrade`?

If you upgrade the kernel or `akmod-nvidia` while running **Profile 2 (Clean `s2idle` Baseline)**, RPM Fusion automatically rebuilds the kernel module and preserves your configuration. However, if you use **Profile 3 (Legacy S3 Patch Stack)**, re-run Option 3 in `switch-gpu.sh` (or run `install-fix.sh`) after driver updates so `/usr/bin/nvidia-sleep.sh` gets re-patched if overwritten by `dnf`.

### Should I delete the 20 GB swapfile when switching to Nouveau?

No. Although originally created to stage 8 GB VRAM dumps under NVIDIA, `/swapfile` mounted at priority `50` continues serving as safe secondary system swap below zRAM (`priority 100`) without impacting daily performance under Nouveau.
