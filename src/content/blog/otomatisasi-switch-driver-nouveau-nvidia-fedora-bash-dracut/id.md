---
title: "Otomatisasi Switch Driver Nouveau ↔ NVIDIA di Fedora dengan Bash & Dracut"
seoTitle: "Otomatisasi Switch Nouveau ↔ NVIDIA di Fedora"
description: "Skrip Bash otomatis untuk berpindah driver Nouveau dan NVIDIA di Fedora: sinkronisasi GRUB grubby, modprobe mask, dracut initramfs, dan systemd."
pubDate: 2026-12-09
lang: "id"
tags: ["fedora", "linux", "nvidia", "nouveau", "bash", "dracut", "grub", "systemd"]
series: "Manajemen Driver & Daya NVIDIA di Fedora"
seriesOrder: 2
draft: false
---

Pada workstation Fedora Linux dengan GPU diskrit NVIDIA modern (seperti arsitektur Ada Lovelace RTX 4060), kebutuhan beban kerja sering kali terbelah dua: sekitar 90–95% waktu harian dihabiskan untuk penjelajahan web, penyuntingan kode, dan pekerjaan terminal yang tidak membutuhkan akselerasi CUDA, sementara sisanya membutuhkan performa penuh NVIDIA untuk inferensi LLM lokal, *rendering* 3D, atau komputasi paralel.

Berpindah secara manual antara driver *open-source* **`nouveau`** dan driver resmi **`nvidia`** di Fedora jauh lebih rumit daripada sekadar mengganti modul kernel. Tanpa sinkronisasi yang ketat di tiga lapisan sekaligus—**parameter kernel GRUB**, **konfigurasi *modprobe* di dalam *initramfs***, dan **siklus hidup *unit* `systemd`**—sistem akan terjebak dalam kegagalan *boot*, resolusi darurat VESA `800x600`, banjiran log galat `NVRM: GPU is already bound to nouveau`, atau *hang* total saat *suspend*.

Melanjutkan [[mengatasi-freeze-delay-suspend-nvidia-fedora-wayland|panduan konfigurasi suspend/resume NVIDIA di Fedora Wayland]], artikel ini membedah arsitektur internal transisi driver grafis di Fedora dan menyajikan skrip otomasi Bash yang idempoten untuk melakukan *switching* dua arah secara aman.

---

## Analisis First Principles: Mengapa Switch Driver Butuh 3 Lapisan Sinkronisasi?

Banyak upaya pergantian driver gagal karena pengguna hanya menambahkan *blacklist* di `/etc/modprobe.d/` lalu melakukan *reboot*. Pada distribusi modern seperti Fedora yang mengandalkan *early Kernel Mode Setting* (KMS) dan `systemd`, urutan inisialisasi GPU terjadi jauh sebelum partisi *root* (`/`) terpasang sepenuhnya:

```mermaid
flowchart TD
    BOOT["1. Bootloader (GRUB2)<br/>Membaca argumen kernel via grubby<br/>(rd.driver.blacklist & mem_sleep_default)"] --> INITRAMFS["2. Early Userspace (initramfs / dracut)<br/>Memuat salinan /etc/modprobe.d/* & GSP firmware<br/>sebelum root filesystem di-mount"]
    INITRAMFS --> UDEV["3. PCI Device Probing (systemd-udevd)<br/>Mengikat PCI ID 10de:2882 ke modul<br/>nvidia ATAU nouveau berdasarkan blacklist"]
    UDEV --> SYSTEMD["4. Late Userspace (systemd)<br/>Menjalankan nvidia-persistenced, nvidia-powerd,<br/>serta drop-in systemd-suspend.service.d/"]
    SYSTEMD --> WAYLAND["5. Compositor (GNOME Mutter Wayland)<br/>Inisialisasi DRM/KMS & tampilan grafis"]
```

Jika salah satu dari empat tahap pertama tidak selaras dengan driver tujuan, terjadi tabrakan:

1. **Ketidaksinkronan GRUB vs. `initramfs` (`dracut`):** Berkas citra `/boot/initramfs-$(uname -r).img` menyimpan salinan aturan `/etc/modprobe.d/` dan *blob* firmware pada saat citra tersebut terakhir kali dibangun. Jika Anda mengubah `/etc/modprobe.d/nvidia-nouveau.conf` tanpa menjalankan `dracut --force`, `udev` di fase *early boot* tetap memuat modul lama sebelum sistem membaca `/etc/` di disk.
2. **Sisa Layanan & *Orphan Symlink* `systemd`:** Saat beralih ke `nouveau`, layanan latar belakang seperti `nvidia-persistenced.service` dan `nvidia-powerd.service` yang masih berstatus `enabled` akan terus mencoba berkomunikasi dengan modul `nvidia` dan membanjiri jurnal dengan galat `NVRM: GPU is already bound to nouveau`. Lebih parah lagi, menghapus berkas unit kustom di `/etc/systemd/system/` tanpa memutus *symlink* di direktori `.wants/` meninggalkan *dangling symlink* yang membuat `systemd-suspend.service` gagal menyelesaikan grafik dependensi dan menjatuhkan sistem ke layar TTY tak responsif.
3. **Invarian Perangkat Keras (`pcie_aspm=off` & GSP Firmware):** Berdasarkan temuan pada [[debugging-nvidia-rtx-4060-suspend-resume-fedora-wayland|post-mortem debugging RTX 4060]], parameter `pcie_aspm=off` pada platform AMD + NVIDIA bukanlah sisa konfigurasi driver *proprietary*, melainkan syarat fisik stabilitas bus PCIe untuk **kedua driver**. Selain itu, `nouveau` pada arsitektur Ada Lovelace (`AD107`) mewajibkan paket `nvidia-gpu-firmware` tersedia di dalam *initramfs* agar GSP (*GPU System Processor*) dapat diinisialisasi.

---

## Matriks Perbandingan State Sistem: Nouveau vs. NVIDIA

Tabel berikut merangkum seluruh perubahan konfigurasi yang dikelola secara simetris oleh skrip *switcher* pada setiap transisi:

| Komponen Sistem | State Target: **Nouveau** | State Target: **NVIDIA (Open Kernel)** |
| :--- | :--- | :--- |
| **Argumen Blacklist GRUB** | `rd.driver.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm` + `modprobe.blacklist=...` | `rd.driver.blacklist=nouveau,nova_core` + `modprobe.blacklist=nouveau,nova_core` |
| **Mode Tidur (`mem_sleep_default`)** | `mem_sleep_default=s2idle` *(wajib; S3 `deep` gagal bangun di RTX 4060)* | `mem_sleep_default=s2idle` *(atau dipertahankan sesuai profil mesin)* |
| **Invarian Bus PCIe** | `pcie_aspm=off` *(dipertahankan; mencegah fallback VESA 800x600)* | `pcie_aspm=off` *(dipertahankan)* |
| **Blacklist Bawaan Vendor (`/etc/modprobe.d/nvidia-nouveau.conf`)** | Di-*mask* ke `/dev/null` (`ln -sf /dev/null ...`) agar `nouveau` tidak terblokir | Dihapus *mask*-nya (`rm -f`) sehingga aturan *blacklist* vendor kembali aktif |
| **Firmware GSP (`nvidia-gpu-firmware`)** | Wajib terpasang di sistem & dibundel ke dalam `initramfs` | Tidak dipakai oleh modul kernel resmi (menggunakan GSP internal driver) |
| **Daemon NVIDIA (`nvidia-persistenced`, `nvidia-powerd`)** | `systemctl disable --now` | `systemctl enable --now` (`nvidia-persistenced`) |
| **Konfigurasi Suspend Kustom (`fix-suspend/`)** | Dinonaktifkan bersih beserta seluruh *symlink* `.wants/` | Disesuaikan dengan mode: **Clean `s2idle` Baseline** (kosong) atau **S3 Patch Stack** |
| **Citra Early Boot (`initramfs`)** | Dibangun ulang via `dracut --force` | Dibangun ulang via `dracut --force` |

> [!IMPORTANT] Mengapa Memakai `ln -sf /dev/null` pada `/etc/modprobe.d/nvidia-nouveau.conf`?
> Paket driver NVIDIA dari RPM Fusion memasang berkas *blacklist* di `/usr/lib/modprobe.d/nvidia-nouveau.conf` (atau `/etc/modprobe.d/`). Membuat *symbolic link* bernama sama di `/etc/modprobe.d/nvidia-nouveau.conf` yang mengarah ke `/dev/null` mengikuti standar mekanisme *masking* `modprobe` dan `systemd`: aturan vendor tertimpa kosong tanpa memodifikasi berkas milik manajer paket `dnf`.

---

## Prasyarat Infrastruktur Sebelum Menjalankan Skrip

Sebelum menggunakan skrip otomasi, pastikan komponen dasar untuk kedua jalur driver sudah terpasang dengan benar di sistem Fedora Anda:

```bash
# 1. Pastikan paket driver NVIDIA Open Kernel (akmod-nvidia) dan firmware GSP Nouveau terpasang
sudo dnf install -y kernel-devel-$(uname -r) akmod-nvidia xorg-x11-drv-nvidia-cuda nvidia-gpu-firmware

# 2. Pastikan modul kernel NVIDIA sudah terkompilasi untuk kernel aktif
sudo akmods --force

# 3. Pastikan parameter bus PCIe wajib sudah tertanam di GRUB
sudo grubby --update-kernel=ALL --args="pcie_aspm=off"
```

Verifikasi bahwa berkas firmware GSP untuk GPU Anda tersedia di sistem (contoh untuk RTX 4060 / `AD107`):

```bash
ls -la /usr/lib/firmware/nvidia/ad107/gsp/
```

Jika direktori tersebut berisi berkas `.bin` / `.bin.zst`, `dracut` akan otomatis membundelnya setiap kali *initramfs* dibangun ulang.

---

## Implementasi Skrip `switch-gpu.sh` (Versi Hardened)

Skrip berikut merupakan penyempurnaan dari versi awal `switch-gpu.sh` dengan tiga perbaikan keandalan penting yang ditemukan selama pengujian jangka panjang:

1. **Pembersihan *Orphan Symlink* Systemd:** Secara eksplisit menonaktifkan layanan kustom (`systemctl disable`) sebelum menghapus berkas unit serta menyapu bersih sisa *symlink* di direktori `.wants/`, mencegah kegagalan dependensi `systemd-suspend.service`.
2. **Proteksi Invarian `pcie_aspm=off` & Validasi Firmware GSP:** Tidak pernah menghapus `pcie_aspm=off` saat beralih ke `nouveau`, serta memeriksa keberadaan paket `nvidia-gpu-firmware` sebelum membongkar driver NVIDIA agar pengguna tidak terjebak di layar VESA `800x600`.
3. **Pemisahan Profil NVIDIA (`clean-s2idle` vs. `s3-patches`):** Mendukung dua profil saat beralih ke NVIDIA—profil **Clean `s2idle` Baseline** (direkomendasikan untuk driver `v595+` dengan *kernel suspend notifiers*) maupun profil **S3 Patch Stack** apabila perangkat keras Anda mewajibkan mode tidur `deep` (S3) beserta berkas di folder `fix-suspend/`.

Simpan skrip berikut sebagai `switch-gpu.sh` di direktori proyek Anda:

```bash
#!/bin/bash

# ==============================================================================
# GPU Driver Switcher (NOUVEAU <-> NVIDIA) v3 — Hardened for Fedora Wayland
# Target: Fedora Linux (GRUB2 + grubby, dracut, systemd, GNOME Wayland)
# ==============================================================================

set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
    echo "ERROR: Skrip ini harus dijalankan sebagai root."
    echo "Contoh: sudo ./switch-gpu.sh"
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FIX_SUSPEND_DIR="${SCRIPT_DIR}/fix-suspend"

# ------------------------------------------------------------------------------
# HELPER FUNCTIONS
# ------------------------------------------------------------------------------
cleanup_nvidia_suspend_units() {
    echo "=> Membersihkan unit dan drop-in suspend kustom NVIDIA..."

    systemctl disable --now nvidia-pre-suspend-memory.service 2>/dev/null || true
    systemctl disable --now wayland-pre-suspend-blank.service 2>/dev/null || true

    rm -f /etc/systemd/system/systemd-suspend.service.d/timeout.conf
    rm -f /etc/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf
    rm -f /etc/systemd/system/systemd-suspend.service.d/disable-freeze.conf

    rm -f /etc/systemd/system/nvidia-pre-suspend-memory.service
    rm -f /etc/systemd/system/wayland-pre-suspend-blank.service

    # Hapus potensi orphan symlinks agar grafik dependensi systemd tetap bersih
    rm -f /etc/systemd/system/systemd-suspend.service.wants/nvidia-pre-suspend-memory.service
    rm -f /etc/systemd/system/suspend.target.wants/wayland-pre-suspend-blank.service
    rm -f /etc/systemd/system/hibernate.target.wants/wayland-pre-suspend-blank.service

    systemctl daemon-reload
}

ensure_btrfs_swapfile() {
    if [ ! -f /swapfile ]; then
        echo "=> Membuat swapfile 20GB (menonaktifkan Btrfs CoW terlebih dahulu)..."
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
        echo "=> /swapfile sudah tersedia, melewati pembuatan."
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
echo "   - Ideal untuk browsing, terminal, dan pekerjaan harian ringan."
echo "   - Mengaktifkan s2idle, mempertahankan pcie_aspm=off, dan"
echo "     membersihkan seluruh daemon serta drop-in NVIDIA."
echo "--------------------------------------------------------------"
echo "2) NVIDIA Open Kernel — Clean s2idle Baseline (Direkomendasikan)"
echo "   - Untuk driver modern (v595+ / v615+ / v620+) dengan kernel"
echo "     suspend notifiers tanpa tumpukan patch userspace lama."
echo "--------------------------------------------------------------"
echo "3) NVIDIA Open Kernel — Legacy S3 (deep) + fix-suspend/ Stack"
echo "   - Untuk sistem yang memakai mode sleep deep (S3) atau paket"
echo "     xorg-x11-drv-nvidia-power beserta Btrfs swapfile 20GB."
echo "--------------------------------------------------------------"
echo "4) Batal / Keluar"
echo "=============================================================="

read -rp "Masukkan pilihan Anda (1/2/3/4): " choice

case "${choice}" in
    1)
        echo ""
        echo "=== MEMULAI TRANSISI KE NOUVEAU ==="

        if ! rpm -q nvidia-gpu-firmware >/dev/null 2>&1; then
            echo "WARNING: Paket 'nvidia-gpu-firmware' belum terpasang!"
            echo "         Pada GPU RTX 20/30/40 series, nouveau membutuhkan GSP firmware"
            echo "         atau resolusi akan jatuh ke VESA 800x600."
            read -rp "Pasang nvidia-gpu-firmware sekarang via dnf? (y/n): " install_fw
            if [[ "${install_fw}" =~ ^[Yy]$ ]]; then
                dnf install -y nvidia-gpu-firmware
            fi
        fi

        echo "=> [1/5] Mengatur parameter kernel GRUB untuk Nouveau..."
        grubby --update-kernel=ALL --remove-args="rd.driver.blacklist=nouveau,nova_core modprobe.blacklist=nouveau,nova_core nvidia.NVreg_PreserveVideoMemoryAllocations=1"
        grubby --update-kernel=ALL --args="rd.driver.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm modprobe.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm mem_sleep_default=s2idle pcie_aspm=off"

        echo "=> [2/5] Melakukan mask pada blacklist nouveau bawaan NVIDIA..."
        ln -sf /dev/null /etc/modprobe.d/nvidia-nouveau.conf

        echo "=> [3/5] Menonaktifkan layanan latar belakang NVIDIA..."
        systemctl disable --now nvidia-persistenced.service 2>/dev/null || true
        systemctl disable --now nvidia-powerd.service 2>/dev/null || true
        systemctl disable --now nvidia-cdi-refresh.service 2>/dev/null || true
        systemctl disable --now nvidia-cdi-refresh.path 2>/dev/null || true

        echo "=> [4/5] Membersihkan konfigurasi suspend NVIDIA..."
        cleanup_nvidia_suspend_units

        echo "=> [5/5] Membangun ulang initramfs (dracut --force)..."
        dracut --force

        echo ""
        echo "=== VERIFIKASI KONFIGURASI NOUVEAU ==="
        grubby --info=DEFAULT | grep -E "^(kernel|args)="
        echo "Sisa unit NVIDIA di /etc/systemd/system/:"
        find /etc/systemd/system/ -name "*nvidia*" -o -name "*wayland-pre-suspend*" || true
        echo "Selesai! Sistem siap menggunakan Nouveau setelah reboot."
        ;;

    2)
        echo ""
        echo "=== MEMULAI TRANSISI KE NVIDIA (CLEAN S2IDLE BASELINE) ==="

        echo "=> [1/5] Mengatur parameter kernel GRUB minimalis..."
        grubby --update-kernel=ALL --remove-args="rd.driver.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm modprobe.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm nouveau.runpm=0 nvidia.NVreg_PreserveVideoMemoryAllocations=1"
        grubby --update-kernel=ALL --args="rd.driver.blacklist=nouveau,nova_core modprobe.blacklist=nouveau,nova_core mem_sleep_default=s2idle pcie_aspm=off"

        echo "=> [2/5] Membuka mask blacklist nouveau vendor..."
        rm -f /etc/modprobe.d/nvidia-nouveau.conf

        echo "=> [3/5] Membersihkan sisa drop-in suspend lama..."
        cleanup_nvidia_suspend_units

        echo "=> [4/5] Mengaktifkan nvidia-persistenced.service..."
        systemctl enable --now nvidia-persistenced.service 2>/dev/null || true

        echo "=> [5/5] Membangun ulang initramfs (dracut --force)..."
        dracut --force

        echo ""
        echo "=== VERIFIKASI KONFIGURASI NVIDIA (CLEAN BASELINE) ==="
        grubby --info=DEFAULT | grep -E "^(kernel|args)="
        echo "Status nvidia-persistenced: $(systemctl is-enabled nvidia-persistenced.service 2>/dev/null || echo 'disabled')"
        echo "Selesai! Sistem siap menggunakan NVIDIA (s2idle baseline) setelah reboot."
        ;;

    3)
        echo ""
        echo "=== MEMULAI TRANSISI KE NVIDIA (LEGACY S3 + FIX-SUSPEND STACK) ==="

        if [ ! -d "${FIX_SUSPEND_DIR}" ]; then
            echo "ERROR: Direktori ${FIX_SUSPEND_DIR} tidak ditemukan!"
            exit 1
        fi

        echo "=> [1/7] Mengatur parameter kernel GRUB untuk S3 + VRAM Preservation..."
        grubby --update-kernel=ALL --remove-args="rd.driver.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm modprobe.blacklist=nvidia,nvidia_drm,nvidia_modeset,nvidia_uvm nouveau.runpm=0"
        grubby --update-kernel=ALL --args="rd.driver.blacklist=nouveau,nova_core modprobe.blacklist=nouveau,nova_core nvidia.NVreg_PreserveVideoMemoryAllocations=1 pcie_aspm=off"

        echo "=> [2/7] Membuka mask blacklist nouveau vendor..."
        rm -f /etc/modprobe.d/nvidia-nouveau.conf

        echo "=> [3/7] Mengaktifkan layanan NVIDIA..."
        systemctl enable --now nvidia-persistenced.service 2>/dev/null || true
        systemctl enable nvidia-powerd.service 2>/dev/null || true

        echo "=> [4/7] Men-deploy konfigurasi override dan pre-suspend units..."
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

        echo "=> [5/7] Memastikan Btrfs swapfile 20GB tersedia..."
        ensure_btrfs_swapfile

        echo "=> [6/7] Melakukan patch nvidia-sleep.sh (nonaktifkan chvt 63)..."
        if [ -f /usr/bin/nvidia-sleep.sh ]; then
            sed -i 's/^[[:space:]]*chvt 63/#chvt 63/g' /usr/bin/nvidia-sleep.sh
            sed -i 's/^[[:space:]]*fgconsole >/#fgconsole >/g' /usr/bin/nvidia-sleep.sh
        fi

        echo "=> [7/7] Membangun ulang initramfs (dracut --force)..."
        dracut --force

        echo ""
        echo "=== VERIFIKASI KONFIGURASI NVIDIA (S3 PATCH STACK) ==="
        grubby --info=DEFAULT | grep -E "^(kernel|args)="
        ls -la /etc/systemd/system/systemd-suspend.service.d/
        echo "Selesai! Sistem siap menggunakan NVIDIA (S3 stack) setelah reboot."
        ;;

    4)
        echo "Operasi dibatalkan."
        exit 0
        ;;

    *)
        echo "Pilihan tidak valid! Masukkan angka 1, 2, 3, atau 4."
        exit 1
        ;;
esac

echo ""
read -rp "Apakah Anda ingin me-restart PC sekarang? (y/n): " ask_restart
if [[ "${ask_restart}" =~ ^[Yy]$ ]]; then
    echo "Melakukan reboot dalam 3 detik..."
    sleep 3
    reboot
else
    echo "Jangan lupa melakukan reboot agar perubahan modul kernel aktif."
fi
```

Berikan izin eksekusi pada skrip tersebut:

```bash
chmod +x switch-gpu.sh
```

---

## Verifikasi Pasca-Reboot & Checklist Diagnostik

Karena pengikatan modul kernel ke perangkat keras PCIe berlangsung saat proses *booting*, perubahan driver baru berlaku penuh setelah sistem di-restart. Jalankan perintah berikut setelah masuk kembali ke desktop untuk memastikan tidak ada sisa konflik antar-driver:

```bash
# 1. Pastikan driver kernel yang terikat ke GPU sesuai target ('nvidia' atau 'nouveau')
lspci -nnk | grep -A 3 -E "VGA|3D"

# 2. Periksa argumen kernel aktif yang benar-benar dibaca kernel saat boot
cat /proc/cmdline

# 3. Pastikan tidak ada tabrakan modul atau kegagalan firmware GSP di ring buffer kernel
journalctl -b 0 -k | grep -iE "nvidia|nouveau|gsp|NVRM"

# 4. Pastikan tidak ada orphan symlink tersisa di /etc/systemd/system/
find /etc/systemd/system/ -xtype l
```

### Interpretasi Hasil Verifikasi

- **Saat mode `nouveau` aktif:** `lspci -nnk` menampilkan `Kernel driver in use: nouveau`, `journalctl -b 0 -k` mencatat `gsp: RM version: ...` tanpa galat `-2`, dan `systemctl is-active nvidia-persistenced.service` berstatus `inactive` tanpa memunculkan pesan galat di jurnal.
- **Saat mode `nvidia` aktif:** `lspci -nnk` menampilkan `Kernel driver in use: nvidia`, perintah `nvidia-smi` menampilkan tabel GPU dan suhu dengan normal, serta `modinfo -F license nvidia` mengembalikan `Dual MIT/GPL`.
- **Pemeriksaan *broken symlink*:** Perintah `find /etc/systemd/system/ -xtype l` wajib menghasilkan keluaran kosong pada kedua mode.

---

## Troubleshooting & Edge Cases Saat Switching

| Gejala Setelah Reboot | Akar Masalah | Solusi Perbaikan |
| :--- | :--- | :--- |
| **Resolusi layar jatuh ke `800x600`** setelah pindah ke Nouveau dan konektor terbaca `Unknown-1` | Paket `nvidia-gpu-firmware` belum dibundel ke dalam `initramfs`, atau parameter `pcie_aspm=off` terhapus dari GRUB | Pasang `sudo dnf install -y nvidia-gpu-firmware`, pastikan `pcie_aspm=off` ada di `grubby --info=ALL`, lalu jalankan `sudo dracut --force --regenerate-all` |
| **Layar macet di logo boot (Plymouth)** setelah pindah dari Nouveau ke NVIDIA | Citra `initramfs` masih menyimpan konfigurasi *mask* `nouveau` atau belum memuat modul `nvidia` baru pasca-update kernel | Masuk ke TTY (`Ctrl + Alt + F3`), jalankan `sudo akmods --force && sudo dracut --force --regenerate-all`, lalu `reboot` |
| **Perintah `suspend` menjatuhkan sistem ke TTY hitam** tak responsif setelah pindah ke Nouveau | Tersisa *orphan symlink* di `/etc/systemd/system/systemd-suspend.service.wants/` yang menunjuk ke berkas unit NVIDIA yang sudah dihapus | Jalankan `find /etc/systemd/system/ -xtype l -delete && sudo systemctl daemon-reload` |
| **Log dipenuhi galat `NVRM: GPU is already bound to nouveau`** saat memakai Nouveau | Daemon `nvidia-persistenced` atau `nvidia-powerd` masih aktif saat modul kernel `nvidia` di-*blacklist* | Jalankan `sudo systemctl disable --now nvidia-persistenced.service nvidia-powerd.service` |
| **Perubahan di `grubby` tidak memengaruhi kernel terbaru** setelah `dnf upgrade` | `grubby` hanya diperbarui pada satu entri kernel tertentu, bukan seluruh entri BLS (`/boot/loader/entries/`) | Selalu gunakan flag `--update-kernel=ALL` pada `grubby` dan `--regenerate-all` pada `dracut` |

---

## Pertanyaan Umum (FAQ)

### Apakah mengganti driver antara Nouveau dan NVIDIA bisa dilakukan tanpa reboot (hot-swap)?

Pada sistem desktop aktif dengan sesi grafis GNOME Wayland yang berjalan, *hot-unbinding* GPU utama yang sedang memegang *framebuffer* aktif akan langsung menjatuhkan *compositor* Mutter dan menutup seluruh aplikasi GUI. Pendekatan berbasis GRUB + `dracut` + *reboot* memastikan modul kernel terikat bersih sejak fase *early KMS* tanpa meninggalkan *state* memori DRM yang korup.

### Mengapa `dracut --force` wajib dijalankan setiap kali berpindah driver di Fedora?

Fedora memuat driver grafis di dalam *initramfs* sebelum sistem berkas *root* di-mount untuk menampilkan layar *boot* grafis (Plymouth) dan login GDM. Tanpa membangun ulang *initramfs* dengan `dracut --force`, perubahan pada `/etc/modprobe.d/nvidia-nouveau.conf` maupun *firmware* GSP tidak akan terbaca pada fase *early boot* dan kernel dapat memuat modul driver yang salah.

### Bagaimana perilaku skrip ini setelah saya memperbarui kernel atau driver NVIDIA lewat `dnf upgrade`?

Jika Anda memperbarui kernel atau paket `akmod-nvidia` saat berada di mode **NVIDIA (Clean `s2idle` Baseline)**, RPM Fusion otomatis membangun modul kernel baru dan menjaga konfigurasi Anda tetap sinkron. Namun, jika Anda menggunakan **Profil 3 (Legacy S3 Patch Stack)**, jalankan ulang opsi 3 pada `switch-gpu.sh` (atau jalankan `install-fix.sh`) setelah pembaruan driver agar berkas `/usr/bin/nvidia-sleep.sh` yang tertimpa paket `dnf` kembali ter-patch.

### Apakah swapfile 20 GB perlu dihapus saat saya beralih ke mode Nouveau?

Tidak perlu. Meskipun awalnya dibuat untuk menampung *dump* VRAM 8 GB pada driver NVIDIA, berkas `/swapfile` dengan prioritas `50` tetap berfungsi sebagai ruang *swap* cadangan sistem yang aman di bawah zRAM (`priority 100`) dan tidak memengaruhi performa harian saat menggunakan Nouveau.
