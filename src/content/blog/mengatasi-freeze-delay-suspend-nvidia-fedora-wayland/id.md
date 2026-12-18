---
title: "Mengatasi Freeze & Delay Suspend NVIDIA di Fedora Wayland (S3 vs s2idle)"
seoTitle: "Atasi Freeze & Delay Suspend NVIDIA di Fedora Wayland"
description: "Panduan teknis konfigurasi suspend/resume NVIDIA di Fedora Wayland: membedah S3 (deep) vs s2idle, override systemd freeze, Btrfs swapfile, dan clean baseline."
pubDate: 2026-12-09
lang: "id"
tags: ["fedora", "linux", "nvidia", "wayland", "systemd", "kernel", "btrfs", "power-management"]
series: "Manajemen Driver & Daya NVIDIA di Fedora"
seriesOrder: 1
draft: false
---

Menangani masalah *suspend* dan *resume* pada desktop Fedora Linux dengan GPU diskrit NVIDIA di sesi **Wayland** menuntut presisi arsitektural. Banyak panduan di internet mencampuradukkan parameter untuk mode tidur klasik **S3 (`deep`)** dengan mekanisme modern **`s2idle`**, atau menyarankan menonaktifkan *user session freeze* secara total—sebuah langkah yang justru memicu *race condition* antara *compositor* Mutter/GNOME dan *teardown* memori GPU.

Sebagai pendamping praktis dari [[debugging-nvidia-rtx-4060-suspend-resume-fedora-wayland|catatan post-mortem debugging RTX 4060 di Fedora Wayland]], artikel ini menyusun **panduan teknis implementasi (*engineering runbook*)** yang memisahkan dua arsitektur manajemen daya secara tegas:

1. **Arsitektur Modern (`s2idle` Clean Baseline):** Diperuntukkan bagi driver NVIDIA Open Kernel terbaru (`v595+` hingga `v620+` melalui RPM Fusion `akmod-nvidia`) yang menggunakan *kernel suspend notifiers* internal tanpa tumpukan *patch* eksternal.
2. **Arsitektur S3 (`deep`) & Paket `xorg-x11-drv-nvidia-power`:** Diperuntukkan bagi sistem yang wajib memakai mode tidur S3 atau lingkungan yang masih mengandalkan *unit* tidur *userspace* vendor beserta skrip otomasi `install-fix.sh` pasca-pembaruan driver.

---

## Arsitektur Perbandingan: S3 (`deep`) vs. `s2idle` pada Stack NVIDIA Wayland

Sebelum menerapkan satu baris konfigurasi pun, pastikan Anda memahami perbedaan jalur eksekusi di level kernel, `systemd`, dan modul driver NVIDIA antara kedua mode tidur tersebut.

| Dimensi Teknis | Mode `deep` (ACPI S3) | Mode `s2idle` (Suspend-to-Idle) |
| :--- | :--- | :--- |
| **Perilaku Perangkat Keras** | CPU dan rel daya utama diputus penuh; hanya RAM yang tetap dialiri daya (*self-refresh*). GPU kehilangan seluruh daya dan isi VRAM wajib dikosongkan. | CPU masuk ke kondisi daya paling dalam (*deepest C-state*), sementara perangkat PCIe dikelola melalui *runtime PM* (RTD3 / `D3cold`) tanpa memutus jalur kontrol penuh. |
| **Mekanisme Preservasi VRAM** | Wajib menyalin seluruh alokasi VRAM (mis. 8 GB pada RTX 4060) ke RAM sistem dan *swap* disk sebelum memasuki S3. | Tetap mempertahankan alokasi VRAM melalui `PreserveVideoMemoryAllocations`, namun transisi state dikendalikan lebih erat oleh *kernel suspend notifiers*. |
| **Titik Kegagalan Utama** | Delay 60 detik akibat *timeout* pembekuan `user.slice`, galat `NV_ERR_NO_MEMORY` saat *dump* VRAM, serta tabrakan render Wayland. | Kegagalan *wake* jika *software KMS state* dibongkar saat DPMS (`drmModeAtomicCommit`), atau ketidakstabilan bus PCIe pada platform AMD tanpa `pcie_aspm=off`. |
| **Kebutuhan Patch Userspace** | Tinggi — membutuhkan *override* `nvidia-suspend-nofreeze.conf`, penyesuaian *timeout*, Btrfs *swapfile*, kompaksi memori, dan *pre-suspend blanking*. | Minimal — berjalan optimal dengan **clean baseline** (`nvidia-persistenced.service` + parameter kernel minimal) tanpa *drop-in* `systemd-suspend` tambahan. |

```mermaid
flowchart TD
    START["Mulai Diagnostik Suspend<br/>(Fedora + GNOME Wayland + NVIDIA)"] --> CHECK_SLEEP["Cek Mode Sleep Aktif<br/>cat /sys/power/mem_sleep"]
    CHECK_SLEEP -->|"s2idle aktif<br/>Driver v595+ (Kernel Notifiers)"| PATH_A["Jalur 1: Clean s2idle Baseline<br/>• Hapus drop-in fix-suspend lama<br/>• Aktifkan nvidia-persistenced.service<br/>• Set mem_sleep_default=s2idle pcie_aspm=off"]
    CHECK_SLEEP -->|"deep (S3) aktif atau<br/>xorg-x11-drv-nvidia-power terpasang"| PATH_B["Jalur 2: S3 & Userspace Patch Stack<br/>• Override nvidia-suspend-nofreeze.conf<br/>• Pisahkan TimeoutSec=120 & Freeze=5s<br/>• Btrfs non-CoW swapfile + compact_memory<br/>• Pre-suspend Wayland lock & blank"]
    PATH_A --> VERIFY["Verifikasi Jurnal & Uji 3x Siklus<br/>journalctl -b -1 -k"]
    PATH_B --> VERIFY
```

---

## Tahap 1: Forensik & Triage Kegagalan Sebelum Mengubah Konfigurasi

Jangan menebak penyebab kegagalan *suspend*. Jalankan empat perintah inspeksi berikut untuk memetakan kondisi aktual kernel, modul driver, dan antrean dependensi `systemd` di sistem Anda:

```bash
# 1. Periksa mode sleep yang didukung kernel dan mana yang sedang aktif ([...])
cat /sys/power/mem_sleep

# 2. Periksa parameter internal modul kernel NVIDIA yang sedang berjalan
cat /proc/driver/nvidia/params | grep -E "PreserveVideoMemoryAllocations|UseKernelSuspendNotifiers|TemporaryFilePath|EnableGpuFirmware"

# 3. Periksa seluruh drop-in dan override aktif pada systemd-suspend.service
systemd-analyze cat-service systemd-suspend.service | grep -E "TimeoutSec|FREEZE|ExecStart"

# 4. Periksa jejak siklus suspend/resume terakhir dari boot sebelumnya
journalctl -b -1 -k | grep -E "PM: suspend|PM: resume|NVRM|xHC"
```

### Matriks Klasifikasi Gejala dari Log

| Bukti pada Output Perintah | Klasifikasi Akar Masalah | Jalur Penanganan |
| :--- | :--- | :--- |
| Terdapat baris `Failed to freeze unit 'user.slice': Connection timed out` setelah jeda 60 detik | **Cgroup Freeze Deadlock:** Wayland menolak pembekuan *cgroup* saat `systemd` menunggu *timeout* default 60 detik. | Gunakan Jalur 2 (`FREEZE_USER_SESSION_TIMEOUT_SEC=5` + `wayland-pre-suspend-blank.service`). |
| Terdapat baris `User sessions remain unfrozen on explicit request ($SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=0)` diikuti kursor membeku saat bangun | **Vendor No-Freeze Injection:** Paket `xorg-x11-drv-nvidia-power` menonaktifkan *freeze*, memicu tabrakan render Wayland vs. *power-down* GPU. | Timpa berkas vendor di `/etc/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf`. |
| Muncul `NV_ERR_NO_MEMORY` di `dmesg` / `journalctl` dan proses *suspend* batal | **VRAM Dump Memory Pressure:** RAM terfragmentasi atau *swap* disk tidak mencukupi untuk menampung cadangan VRAM. | Siapkan Btrfs *non-CoW swapfile* + unit kompaksi memori sebelum *suspend*. |
| Layar membeku di *lockscreen* setelah monitor mati otomatis (DPMS) tanpa `PM: suspend entry`, disertai `drmModeAtomicCommit: Invalid argument` | **DPMS KMS State Teardown:** Driver menghapus *software state* GPU saat monitor *blank* karena `nvidia-persistenced` mati. | Aktifkan `sudo systemctl enable --now nvidia-persistenced.service`. |
| Jurnal berhenti mendadak tepat di `PM: suspend entry (s2idle)` tanpa satu pun baris `PM: suspend exit` | **Kernel / Bus Wake Hang:** Kegagalan inisialisasi ulang perangkat keras saat bangun tidur. | Pastikan `pcie_aspm=off` aktif, aktifkan `nvidia-persistenced`, dan periksa pembaruan BIOS AGESA. |

> [!CAUTION] Jangan Pernah Menguji `systemctl freeze user.slice` Secara Manual
> Jangan menjalankan `sudo systemctl freeze user.slice` dari terminal di dalam sesi grafis Wayland yang aktif. Perintah tersebut akan langsung membekukan proses *compositor* GNOME Shell tempat terminal Anda berjalan, mengunci tampilan secara instan dengan suara *audio buffer looping*, dan memaksa *hard reboot*.

---

## Tahap 2: Jalur 1 — Konfigurasi Clean `s2idle` Baseline (Direkomendasikan untuk Driver Modern)

Jika Anda menggunakan Fedora dengan driver NVIDIA Open Kernel versi modern (`v595.80`, `v615.78+`, atau `v620+`), driver sudah memakai `UseKernelSuspendNotifiers: 1`. Pada mode ini, manajemen suspensi VRAM dieksekusi langsung melalui *notifier* internal kernel sehingga skrip lama `/usr/bin/nvidia-sleep.sh` dan paket `xorg-x11-drv-nvidia-power` tidak lagi diperlukan—bahkan sering kali justru menimbulkan konflik apabila dipaksakan.

### 1. Bersihkan Sisa Patch & Symlink Era S3

Pastikan tidak ada konfigurasi *drop-in* lama atau *orphan symlink* di `/etc/systemd/system/` yang dapat membelokkan alur `systemd-suspend.service`:

```bash
# Hapus drop-in override suspend lama jika ada
sudo rm -f /etc/systemd/system/systemd-suspend.service.d/timeout.conf
sudo rm -f /etc/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf
sudo rm -f /etc/systemd/system/systemd-suspend.service.d/disable-freeze.conf

# Hapus custom pre-suspend service era S3 dan symlink-nya
sudo systemctl disable --now nvidia-pre-suspend-memory.service wayland-pre-suspend-blank.service 2>/dev/null || true
sudo rm -f /etc/systemd/system/nvidia-pre-suspend-memory.service
sudo rm -f /etc/systemd/system/wayland-pre-suspend-blank.service
sudo rm -f /etc/systemd/system/systemd-suspend.service.wants/nvidia-pre-suspend-memory.service
sudo rm -f /etc/systemd/system/suspend.target.wants/wayland-pre-suspend-blank.service

# Muat ulang grafik dependensi systemd dan pastikan bersih
sudo systemctl daemon-reload
find /etc/systemd/system/ -name "*nvidia*" -o -name "*wayland-pre-suspend*"
```

Output perintah `find` di atas harus kosong.

### 2. Instalasi Modul Kernel Open via RPM Fusion dengan Versi Sinkron

Pada repositori RPM Fusion Fedora, pasang paket `akmod-nvidia` (bukan `akmod-nvidia-open` yang rilisnya kerap tertinggal dari paket *userspace* CUDA). Skrip *build* `akmod-nvidia` memeriksa daftar pengecualian `nvidia-kmod-noopen-pciids.txt` dan otomatis mengompilasi modul `kernel-open` untuk arsitektur Ada Lovelace (seperti RTX 4060 `10de:2882`), sekaligus menyertakan `set_driver_defaults.patch` yang mengaktifkan preservasi VRAM secara bawaan:

```bash
# Pastikan kernel-devel sesuai dengan kernel yang sedang berjalan
sudo dnf install -y kernel-devel-$(uname -r) akmod-nvidia xorg-x11-drv-nvidia-cuda

# Paksa kompilasi modul kernel segera tanpa menunggu reboot
sudo akmods --force

# Verifikasi versi dan lisensi modul sebelum reboot
modinfo -F version nvidia
modinfo -F license nvidia
```

Pastikan keluaran `modinfo -F license nvidia` adalah **`Dual MIT/GPL`**, yang membuktikan modul *open kernel* aktif dan siap digunakan.

### 3. Konfigurasi Parameter Kernel Minimalis via `grubby`

Tetapkan `s2idle` sebagai mode tidur default dan pertahankan `pcie_aspm=off`. Pada platform prosesor AMD yang dipasangkan dengan GPU NVIDIA diskrit, `pcie_aspm=off` adalah persyaratan stabilitas fisik di level bus PCIe—menghapusnya dapat menggagalkan negosiasi tautan PCIe saat inisialisasi awal:

```bash
# Hapus argumen usang atau redundan jika masih tertinggal
sudo grubby --update-kernel=ALL --remove-args="nouveau.runpm=0 nvidia.NVreg_PreserveVideoMemoryAllocations=1"

# Terapkan blacklist nouveau serta parameter s2idle dan PCIe ASPM
sudo grubby --update-kernel=ALL --args="rd.driver.blacklist=nouveau,nova_core modprobe.blacklist=nouveau,nova_core mem_sleep_default=s2idle pcie_aspm=off"

# Bangun ulang initramfs untuk seluruh kernel terpasang
sudo dracut -f --regenerate-all
```

### 4. Aktifkan `nvidia-persistenced.service` (Zero-Trade-Off Fix)

Setelah *reboot*, aktifkan daemon persistensi NVIDIA agar *software state* driver tetap tersimpan di RAM ketika monitor masuk mode hemat daya DPMS:

```bash
sudo systemctl enable --now nvidia-persistenced.service
systemctl status nvidia-persistenced.service --no-pager
```

> [!NOTE] Dampak Daya dan Termal `nvidia-persistenced`
> Mengaktifkan `nvidia-persistenced.service` **tidak** membuat GPU tetap boros daya saat *idle*. GPU modern tetap turun secara dinamis ke kondisi daya perangkat keras terendah (`P8` / RTD3) ketika tidak ada beban render atau komputasi CUDA; daemon ini hanya mencegah driver membongkar struktur data *software* KMS/DRM dari memori sistem.

### 5. Isolasi Beban CUDA/LLM Saat Suspend (Opsional untuk Workstation AI)

Jika Anda menjalankan layanan *inference* lokal seperti **Ollama** yang menahan alokasi VRAM berkapasitas besar (4–7 GB) secara terus-menerus, kegagalan *suspend* khusus saat VRAM penuh dapat diisolasi tanpa mengubah konfigurasi driver—cukup instruksikan `systemd` untuk menghentikan layanan Ollama sebelum `sleep.target` dimulai:

```bash
sudo systemctl edit ollama.service
```

Tambahkan baris berikut pada bagian *override*:

```ini
[Unit]
Conflicts=sleep.target
Before=sleep.target
```

---

## Tahap 3: Jalur 2 — Konfigurasi Lengkap Mode S3 (`deep`) & Paket Vendor Power

Apabila lingkungan Anda mewajibkan mode tidur `deep` (S3) atau paket `xorg-x11-drv-nvidia-power` terpasang di sistem Anda, satu *patch* saja tidak akan cukup. Kelima komponen berikut bekerja sebagai satu kesatuan berurutan untuk mencegah *deadlock* Wayland dan kehabisan memori saat *dump* VRAM.

### 1. Menetralisir `nvidia-suspend-nofreeze.conf` Bawaan Vendor

Paket `xorg-x11-drv-nvidia-power` memasang berkas di `/usr/lib/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf` berisi `Environment = SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false`. Jangan menghapus berkas di `/usr/lib/` karena akan dibuat ulang saat `dnf update`.

Sebagai gantinya, buat berkas dengan **nama yang identik** di direktori prioritas `/etc/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf` yang hanya berisi header kosong:

```ini
# Override vendor config: mengaktifkan kembali user session freeze.
# Berkas kosong ini menetralisir SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false dari /usr/lib/.
[Service]
```

### 2. Memisahkan Timeout Total Suspend dari Timeout Pembekuan Sesi

Buat berkas `/etc/systemd/system/systemd-suspend.service.d/timeout.conf` untuk memberikan waktu hingga 120 detik bagi proses *dump* VRAM ke disk, sekaligus membatasi waktu tunggu pembekuan *cgroup* Wayland maksimal 5 detik:

```ini
[Service]
TimeoutSec=120
Environment="SYSTEMD_SLEEP_FREEZE_USER_SESSION_TIMEOUT_SEC=5"
```

> [!WARNING] Bahaya Menurunkan `TimeoutSec` ke Nilai Kecil
> Jangan pernah mengatur `TimeoutSec=5`. Nilai tersebut berlaku untuk **keseluruhan** `systemd-suspend.service`. Karena penyalinan 8 GB VRAM ke *swapfile* disk membutuhkan waktu lebih dari 5 detik, `systemd` akan membunuh proses tidur di tengah jalan—membuat layar mati sementara kipas dan GPU tetap menyala tanpa respons.

### 3. Menghentikan Render Loop Wayland Sebelum Power-Down (`wayland-pre-suspend-blank.service`)

Buat berkas `/etc/systemd/system/wayland-pre-suspend-blank.service` untuk mengunci seluruh sesi pengguna (memicu GNOME mematikan layar via DPMS) dan memberi jeda 2 detik agar *pipeline* render Wayland benar-benar berhenti sebelum driver NVIDIA menyentuh VRAM:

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

### 4. Btrfs Non-CoW Swapfile & Kompaksi Memori Sebelum Suspend

Agar kernel selalu memiliki ruang penyimpanan disk sekaligus blok RAM fisik yang bersebelahan (*contiguous*) untuk *staging buffer* VRAM, siapkan berkas *swap* Btrfs 20 GB dengan atribut *Copy-on-Write* dinonaktifkan (`chattr +C` wajib dijalankan **sebelum** alokasi ruang):

```bash
sudo touch /swapfile
sudo chattr +C /swapfile
sudo fallocate -l 20G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon -p 50 /swapfile
echo "/swapfile none swap defaults,pri=50 0 0" | sudo tee -a /etc/fstab
```

Lalu buat unit `/etc/systemd/system/nvidia-pre-suspend-memory.service` untuk membersihkan *page cache* dan melakukan defragmentasi halaman memori fisik tepat sebelum *suspend*:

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

### 5. Skrip Otomasi Idempoten Pasca-Update (`install-fix.sh`)

Setiap kali `dnf update` memperbarui driver NVIDIA, berkas `/usr/bin/nvidia-sleep.sh` dapat tertimpa ulang oleh versi asli yang memanggil `chvt 63`. Simpan seluruh konfigurasi di atas dalam satu folder proyek beserta skrip `install-fix.sh` berikut untuk memulihkan *patch*, memperbaiki konteks SELinux (`restorecon`), dan memvalidasi status `systemd` secara otomatis:

```bash
#!/bin/bash
set -euo pipefail

if [ "${EUID}" -ne 0 ]; then
    echo "ERROR: Jalankan skrip ini menggunakan sudo."
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="/etc/systemd/system/systemd-suspend.service.d"

mkdir -p "${TARGET_DIR}"

# 1. Deploy drop-in override ke /etc/systemd/system/
cp "${SCRIPT_DIR}/nvidia-suspend-nofreeze.conf" "${TARGET_DIR}/nvidia-suspend-nofreeze.conf"
cp "${SCRIPT_DIR}/timeout.conf" "${TARGET_DIR}/timeout.conf"

# 2. Deploy dan aktifkan custom pre-suspend services
cp "${SCRIPT_DIR}/wayland-pre-suspend-blank.service" /etc/systemd/system/wayland-pre-suspend-blank.service
cp "${SCRIPT_DIR}/nvidia-pre-suspend-memory.service" /etc/systemd/system/nvidia-pre-suspend-memory.service

# 3. Pulihkan konteks SELinux agar systemd tidak mengabaikan unit baru
restorecon -v "${TARGET_DIR}"/*.conf 2>/dev/null || true
restorecon -v /etc/systemd/system/wayland-pre-suspend-blank.service 2>/dev/null || true
restorecon -v /etc/systemd/system/nvidia-pre-suspend-memory.service 2>/dev/null || true

# 4. Patch nvidia-sleep.sh untuk mencegah konflik VT switching pada Wayland
if [ -f /usr/bin/nvidia-sleep.sh ]; then
    sed -i 's/^[[:space:]]*chvt 63/#chvt 63/g' /usr/bin/nvidia-sleep.sh
    sed -i 's/^[[:space:]]*fgconsole >/#fgconsole >/g' /usr/bin/nvidia-sleep.sh
fi

systemctl daemon-reload
systemctl enable wayland-pre-suspend-blank.service nvidia-pre-suspend-memory.service

# 5. Verifikasi bahwa FREEZE_USER_SESSIONS=false tidak lagi aktif
if systemd-analyze cat-service systemd-suspend.service 2>/dev/null | grep -q "FREEZE_USER_SESSIONS=false"; then
    echo "FAILED: FREEZE_USER_SESSIONS=false masih terdeteksi aktif!"
    exit 1
fi

echo "OK: Seluruh konfigurasi suspend/resume NVIDIA telah diterapkan dan terverifikasi."
```

> [!IMPORTANT] Konteks SELinux pada Fedora
> Jangan pernah melewatkan perintah `restorecon -v` setelah menyalin berkas `.service` atau `.conf` dari direktori pengguna ke `/etc/systemd/system/`. Pada Fedora dengan SELinux mode *Enforcing*, berkas yang mempertahankan label `user_home_t` akan diabaikan secara diam-diam oleh `systemd` tanpa pesan galat yang mencolok.

---

## SOP Pengujian Matriks & Jalur Evakuasi Darurat

Setelah menerapkan konfigurasi (baik Jalur 1 maupun Jalur 2) dan melakukan *reboot*, validasi kestabilan sistem dengan protokol pengujian terisolasi berikut:

1. **Test A (3x Siklus VRAM Idle):** Tutup aplikasi grafis berat, jalankan `systemctl suspend`, tunggu 10 detik, lalu bangunkan sistem. Ulangi tiga kali.
2. **Test B (3x Siklus Beban GPU / CUDA):** Jalankan beban kerja yang mengalokasikan VRAM secara signifikan (misalnya memuat model LLM ke VRAM atau merender *viewport* 3D), lalu uji siklus *suspend/resume* sebanyak tiga kali.
3. **Test C (1x Siklus Lockscreen DPMS):** Biarkan sistem *idle* hingga layar mati sepenuhnya akibat *timeout* DPMS, tunggu 1 menit, lalu bangunkan layar dan uji pergerakan kursor di *lockscreen*.

Setelah setiap siklus bangun, periksa pasangan log kernel:

```bash
journalctl -b 0 -k | grep -E "PM: suspend|PM: resume|NVRM"
```

Setiap entri `PM: suspend entry` **wajib** memiliki pasangan `PM: suspend exit`. Jika sistem mengalami *hang* saat bangun dan memerlukan *hard reboot*, periksa ujung log dari sesi yang gagal pada boot berikutnya:

```bash
journalctl -b -1 --no-pager | tail -60
ls -la /sys/fs/pstore/
```

> [!TIP] Jalur Evakuasi Cepat Saat Kursor Membeku di Lockscreen
> Jika kursor mouse membeku total di *lockscreen* setelah layar bangun dari mode hemat daya DPMS, **jangan langsung menekan tombol power untuk hard reboot**. Tekan **`Ctrl + Alt + F3`** untuk berpindah ke TTY teks, tunggu 1–2 detik, lalu tekan **`Ctrl + Alt + F2`** (atau `F1`) untuk kembali ke sesi grafis GNOME. Perpindahan VT ini memaksa *display pipeline* melakukan *re-modeset* ulang dan sering kali langsung mencairkan kursor tanpa kehilangan sesi kerja Anda.

---

## Pertanyaan Umum (FAQ)

### Mengapa kombinasi `TimeoutSec=5` dan `FREEZE_USER_SESSION_TIMEOUT_SEC=5` menyebabkan layar mati tetapi kipas tetap menyala?

`TimeoutSec` membatasi waktu total eksekusi seluruh `systemd-suspend.service`, sedangkan `FREEZE_USER_SESSION_TIMEOUT_SEC` hanya membatasi fase pembekuan *cgroup* aplikasi pengguna. Menyalin beberapa gigabita data VRAM ke *swapfile* disk membutuhkan waktu lebih dari 5 detik, sehingga `TimeoutSec=5` menghentikan layanan *suspend* secara paksa di tengah proses. Pertahankan `TimeoutSec=120` dan hanya batasi *freeze timeout* pada angka `5`.

### Bagaimana cara memastikan berkas `nvidia-suspend-nofreeze.conf` vendor tidak aktif kembali setelah `dnf update`?

Simpan berkas kosong bernama persis sama (`nvidia-suspend-nofreeze.conf`) di `/etc/systemd/system/systemd-suspend.service.d/`. Dalam hierarki `systemd`, berkas di `/etc/systemd/system/` selalu memiliki prioritas lebih tinggi daripada berkas bernama sama di `/usr/lib/systemd/system/`, dan manajer paket `dnf` tidak pernah menimpa berkas konfigurasi di dalam `/etc/`. Setelah pembaruan driver, pastikan hasilnya bersih dengan menjalankan `systemd-analyze cat-service systemd-suspend.service | grep FREEZE`.

### Kapan sebaiknya menggunakan Clean `s2idle` Baseline dibanding tumpukan 5 patch `fix-suspend/`?

Gunakan **Clean `s2idle` Baseline** (Jalur 1) apabila Anda memakai driver NVIDIA Open Kernel versi modern (`v595+` / `v615+` / `v620+`) di Fedora dengan `mem_sleep_default=s2idle`, karena *kernel suspend notifiers* bawaan driver sudah menangani siklus VRAM secara internal. Gunakan tumpukan *patch* lengkap (Jalur 2) hanya jika perangkat keras Anda mewajibkan mode tidur ACPI S3 (`deep`) atau jika Anda memasang paket `xorg-x11-drv-nvidia-power`.

### Mengapa `chattr +C` pada Btrfs swapfile harus dijalankan sebelum perintah `fallocate`?

Pada sistem berkas Btrfs, atribut `No_COW` (`+C`) hanya berlaku untuk blok data yang dialokasikan **setelah** atribut tersebut disematkan pada berkas kosong. Jika Anda menjalankan `fallocate` terlebih dahulu baru kemudian `chattr +C`, *extent* yang sudah teralokasi tetap mempertahankan mekanisme *Copy-on-Write* dan kernel akan menolak berkas tersebut saat perintah `swapon` dijalankan.
