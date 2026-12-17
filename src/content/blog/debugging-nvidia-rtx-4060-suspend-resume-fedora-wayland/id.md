---
title: "Debugging Suspend/Resume RTX 4060 di Fedora Wayland"
description: "Post-mortem suspend/resume NVIDIA RTX 4060 di Fedora Wayland (v580–v620 & Nouveau): bedah systemd freeze deadlock, Btrfs swapfile, dan clean s2idle baseline."
pubDate: 2026-12-09
lang: "id"
slug: "debugging-suspend-resume-rtx-4060-fedora-wayland"
tags: ["fedora", "linux", "nvidia", "wayland", "systemd", "kernel", "btrfs", "debugging"]
draft: false
---

Masalah *suspend* dan *resume* dengan GPU NVIDIA di desktop Linux sering kali tampak acak: terkadang mesin butuh tepat 60 detik sebelum masuk mode tidur, terkadang layar terkunci saat bangun dengan kursor membeku total, dan di lain waktu layar tetap hitam tanpa sinyal HDMI sementara kipas terus berputar. Menumpuk berbagai *kernel parameter* dan *unit* `systemd` hasil salin-tempel dari forum memang terkadang meredakan gejala sesaat, tetapi justru menciptakan *snowflake configuration* yang rapuh setiap kali driver atau kernel diperbarui.

Catatan ini mendokumentasikan proses *engineering post-mortem* selama beberapa bulan dalam membedah siklus *suspend/resume* NVIDIA GeForce RTX 4060 di Fedora Linux (GNOME Wayland)—mulai dari merakit lima *custom patch* untuk mode tidur `deep` (S3), menguji migrasi ke driver *open-source* `nouveau`, menemukan jebakan *hardware-level* `pcie_aspm=off`, hingga akhirnya membongkar seluruh *patch* lama untuk membangun **clean `s2idle` baseline**.

## Spesifikasi Sistem & Lingkungan Pengujian

Seluruh temuan dan log dalam tulisan ini berasal dari pengujian langsung pada konfigurasi perangkat keras dan perangkat lunak berikut:

| Komponen | Spesifikasi / Versi |
| :--- | :--- |
| **Sistem Operasi** | Fedora Linux (era Fedora 44, Kernel `7.x`, `systemd` v258) |
| **Desktop & Compositor** | GNOME Shell pada sesi **Wayland** murni (Mutter, tanpa sesi X11) |
| **Platform & GPU** | Platform AMD Ryzen (AM5) + NVIDIA GeForce RTX 4060 (`AD107`, PCI ID `10de:2882`, 8 GB VRAM) |
| **Memori & Filesystem** | 16 GB RAM fisik + 8 GB zRAM (`priority 100`), partisi *root* **Btrfs** |
| **Stack Driver Diuji** | NVIDIA Open Kernel Module (`v580` $
ight `v595.80` $
ight `v615.78.08` $
ight `v620.70.06` via RPM Fusion `akmod-nvidia`) serta `nouveau` + GSP Firmware |

---

## Analisis First Principles: Mengapa Suspend GPU di Wayland Gagal?

Jika diturunkan ke mekanisme dasar interaksi antara kernel Linux, driver grafis, dan *display server*, siklus *suspend/resume* pada GPU diskrit melibatkan tiga proses kritis yang tidak boleh saling bertabrakan:

1. **Volatilitas VRAM vs. Konteks Grafis Compositor:** Saat sistem masuk ke mode tidur dan rel daya GPU diputus, seluruh isi 8 GB VRAM hilang. Jika fitur preservasi memori video tidak aktif, driver menyapu bersih alokasi VRAM. Begitu sistem bangun, Mutter (compositor GNOME Wayland) mencoba membaca *buffer* DRM/KMS yang sudah hangus, memicu *crash* grafis fatal atau *compositor deadlock*.
2. **Beban I/O & Fragmentasi Memori saat Dumping VRAM:** Mengaktifkan preservasi memori video memaksa driver menyalin hingga 8 GB isi VRAM ke RAM sistem (dan diteruskan ke *swap* disk) sebelum daya GPU diputus. Pada mesin dengan 16 GB RAM fisik yang sebagian besar sudah terpakai kontainer atau beban kerja aktif, proses alokasi *staging buffer* untuk dump VRAM mudah gagal dengan galat `NV_ERR_NO_MEMORY`.
3. **Sinkronisasi Penghentian Render (Wayland vs. Kernel Power-Down):** Driver NVIDIA membutuhkan kondisi sunyi—tidak boleh ada klien grafis yang mengirim perintah *render* atau *modesetting* (`drmModeAtomicCommit`) ketika status perangkat keras sedang dibongkar. Jika `systemd` gagal membekukan `user.slice`, atau jika mekanisme pembekuan sesi dimatikan secara eksplisit, Wayland tetap merender saat GPU dimatikan. Tabrakan ini membuat proses masuk ke *uninterruptible sleep* (`D-state`) dan mengunci sesi grafis saat bangun.

```mermaid
flowchart TD
    A["Trigger Suspend<br/>(Idle / Tombol Power)"] --> B["Pre-Suspend Hook<br/>Lock & Blank Wayland (DPMS)"]
    B --> C["Memory Prep<br/>sync + drop_caches + compact_memory"]
    C --> D["systemd-sleep<br/>Freeze cgroup user.slice"]
    D --> E{"Driver NVIDIA<br/>Preserve VRAM (8 GB)"}
    E -->|"RAM Contiguous & Swap Cukup"| F["Dump VRAM ke RAM / Btrfs /swapfile"]
    E -->|"RAM Terfragmentasi / Swap Kurang"| G["NV_ERR_NO_MEMORY<br/>Suspend Gagal / Layar Hitam"]
    F --> H["Masuk Sleep State<br/>(deep S3 atau s2idle)"]
    H --> I{"Wake / Resume"}
    I -->|"State KMS Sinkron & VRAM Utuh"| J["Restore VRAM & Re-modeset Wayland"]
    I -->|"Wayland Masih Render Saat Power-Down"| K["Deadlock Mutter / Kursor Membeku"]
```

---

## Fase 1: Era S3 (`deep`) dan Jebakan Solusi Populer

Pada tahap awal menggunakan driver NVIDIA `v580` dengan mode tidur default kernel `deep` (S3), muncul tiga gejala beruntun yang mengungkap bagaimana solusi populer di internet justru memperburuk keadaan.

### 1. Delay 60 Detik Masuk Sleep & Jebakan `SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false`

Setiap kali perintah *suspend* dijalankan, PC selalu terdiam tepat **60 detik** sebelum kipas mati. Pemeriksaan `journalctl` menunjukkan bahwa `systemd` gagal membekukan unit `user.slice` karena proses GNOME/Wayland menolak sinyal *cgroup freeze*, sehingga `systemd` menunggu batas waktu bawaan 60 detik sebelum memaksa sistem tidur.

Saran yang paling sering muncul di forum adalah mematikan pembekuan sesi pengguna secara total melalui *drop-in* `SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false`. **Pendekatan ini terbukti fatal.** Ketika pembekuan sesi dimatikan, Wayland tetap menggambar *frame* ke GPU sementara driver NVIDIA sedang memutus daya perangkat keras. Kernel menolak proses *suspend* dengan kode galat `-EBUSY`, meninggalkan state VRAM dalam kondisi korup (`NV_ERR_INVALID_STATE`). Saat sistem dibangunkan, kursor mengalami *lag* ekstrem dan seluruh antarmuka terkunci total.

> [!CAUTION] Jangan Uji Coba `systemctl freeze user.slice` dari Terminal Aktif
> Menjalankan `sudo systemctl freeze user.slice` secara manual dari terminal di dalam sesi Wayland yang sedang berjalan akan langsung membekukan *compositor* Anda sendiri. Layar akan terkunci seketika disertai *audio buffer looping* berulang dan hanya bisa dipulihkan lewat *hard reboot*.

### 2. Pemisahan `TimeoutSec` dan `FREEZE_USER_SESSION_TIMEOUT_SEC`

Untuk menghindari delay 60 detik tanpa mematikan proteksi *freeze*, batas waktu pembekuan sesi dipisahkan dari batas waktu total proses *suspend* di `/etc/systemd/system/systemd-suspend.service.d/timeout.conf`.

Pada percobaan pertama, menetapkan `TimeoutSec=5` secara global justru memotong proses *suspend* di tengah jalan: layar mati, tetapi kipas dan GPU tetap menyala dan sistem tidak merespons. Penyebabnya adalah proses penyalinan 8 GB VRAM ke *swapfile* membutuhkan waktu lebih dari 5 detik; `systemd` menganggap `systemd-suspend.service` macet dan menghentikannya secara paksa. Konfigurasi yang benar memisahkan kedua parameter tersebut:

```ini
[Service]
TimeoutSec=120
Environment="SYSTEMD_SLEEP_FREEZE_USER_SESSION_TIMEOUT_SEC=5"
```

### 3. Konflik Virtual Terminal (`chvt 63`) pada `nvidia-sleep.sh`

Skrip bawaan `/usr/bin/nvidia-sleep.sh` secara historis memanggil `fgconsole` dan `chvt 63` untuk berpindah ke *virtual terminal* kosong selama proses tidur—mekanisme peninggalan era Xorg yang memicu konflik dengan manajemen sesi Wayland. Mengomentari kedua baris tersebut menghilangkan sumber gangguan perpindahan VT:

```bash
sudo sed -i 's/chvt 63/#chvt 63/g' /usr/bin/nvidia-sleep.sh
sudo sed -i 's/fgconsole >/#fgconsole >/g' /usr/bin/nvidia-sleep.sh
```

---

## Fase 2: Memory Pressure, Btrfs CoW Swapfile, dan Fragmentasi RAM

Setelah parameter `nvidia.NVreg_PreserveVideoMemoryAllocations=1` dipastikan aktif agar data VRAM diselamatkan saat tidur, muncul kegagalan baru: sistem gagal masuk *suspend* dengan galat `Out of memory [NV_ERR_NO_MEMORY]`.

Pada sistem dengan 16 GB RAM dan 8 GB zRAM (yang juga memakan porsi RAM fisik), menampung cadangan hingga 8 GB VRAM di atas beban kerja harian membuat kernel kehabisan ruang memori. Di Fedora, pembuatan *swapfile* berbasis disk tidak bisa dilakukan dengan perintah standar karena partisi *root* menggunakan **Btrfs**—perintah `swapon` akan menolak berkas dengan `Invalid argument` apabila atribut *Copy-on-Write* (CoW) masih aktif.

### Pembuatan Btrfs Swapfile 20 GB dengan Prioritas Terpisah

Berkas *swap* khusus sebesar 20 GB dibuat dengan menonaktifkan CoW sebelum alokasi blok dilakukan, serta diberi prioritas `50` agar tetap berada di bawah zRAM (`priority 100`) untuk aktivitas normal:

```bash
sudo touch /swapfile
sudo chattr +C /swapfile
sudo fallocate -l 20G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon -p 50 /swapfile
echo "/swapfile none swap defaults,pri=50 0 0" | sudo tee -a /etc/fstab
```

### Mengatasi Fragmentasi RAM Fisik Sebelum Suspend

Meskipun ruang *swap* disk sudah 20 GB, galat `NV_ERR_NO_MEMORY` tetap muncul sesekali setelah mesin menyala lama menjalankan kontainer atau kompiler. Akar masalahnya adalah **fragmentasi RAM fisik**: modul kernel NVIDIA tetap membutuhkan blok memori fisik yang bersebelahan (*contiguous*) sebagai area *staging* sebelum menuliskannya ke disk.

Solusinya adalah menambahkan *unit* `systemd` (`/etc/systemd/system/nvidia-pre-suspend-memory.service`) yang memaksa kernel menyinkronkan *buffer* disk, membersihkan *page cache*, dan melakukan kompaksi memori tepat sebelum *suspend*:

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

## Fase 3: Wayland Render Deadlock, DPMS Lockscreen Bug, dan Regresi Update Driver

### 1. Memaksa Wayland Berhenti Merender Sebelum VRAM Ditarik

Pada pengujian lanjutan dengan `systemd` v258, variabel `SYSTEMD_SLEEP_FREEZE_USER_SESSION_TIMEOUT_SEC=5` ternyata diabaikan dan `systemd` kembali menunggu 60 detik. Namun durasi *timeout* tersebut hanyalah gejala sekunder; akar masalah sebenarnya adalah **race condition** ketika `nvidia-suspend.service` mulai membongkar VRAM saat GNOME Shell masih aktif merender *frame*.

Untuk memutus *race condition* ini dari sisi *userspace*, dibuat layanan `/etc/systemd/system/wayland-pre-suspend-blank.service` yang mengunci seluruh sesi pengguna (memicu GNOME mematikan output layar/DPMS) dan memberi jeda 2 detik sebelum driver NVIDIA menyentuh GPU:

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

> [!IMPORTANT] Konteks SELinux pada File Service Kustom
> Saat menyalin atau memindahkan berkas `.service` dari direktori pengguna (`/home/...`) ke `/etc/systemd/system/`, label SELinux bawaan direktori rumah akan ikut terbawa dan membuat `systemd` mengabaikan unit tersebut secara diam-diam. Selalu jalankan `sudo restorecon -v /etc/systemd/system/<nama-unit>` sebelum `systemctl daemon-reload`.

### 2. Bug Lockscreen DPMS (`drmModeAtomicCommit: Invalid argument`)

Insiden terpisah mengungkap bahwa *freeze* di *lockscreen* tidak selalu disebabkan oleh proses *suspend*. Dalam sebuah skenario ketika mesin dibiarkan *idle* hingga layar mati (DPMS *screen-off* tanpa masuk `PM: suspend entry`), kursor langsung membeku begitu layar dibangunkan. Log kernel dan sesi mencatat:

```text
at-spi2-registryd: Disabling unresponsive app
gsd-power: Error setting property 'PowerSaveMode' on interface org.gnome.Mutter.DisplayConfig: Timeout was reached
```

Penyebabnya: saat monitor masuk mode hemat daya DPMS, driver NVIDIA membongkar *software state* GPU di RAM karena mengira tidak ada klien aktif. Ketika layar menyala kembali, GNOME Shell mencoba menggambar *hardware cursor plane* memakai *state* DRM lama lewat `drmModeAtomicCommit`, yang langsung ditolak driver dengan `Invalid argument` hingga Mutter mengalami *deadlock*.

Solusi *zero trade-off* untuk masalah ini adalah mengaktifkan **`nvidia-persistenced.service`**:

```bash
sudo systemctl enable --now nvidia-persistenced.service
```

Daemon ini menjaga *software state* driver tetap tersimpan di RAM selama layar mati tanpa menghalangi GPU masuk ke kondisi daya perangkat keras terendah (`P8` / RTD3) saat *idle*.

> [!TIP] Jalur Evakuasi Cepat Tanpa Hard Reboot
> Jika kursor membeku di *lockscreen* akibat kegagalan *atomic commit* Wayland, tekan **`Ctrl + Alt + F3`** untuk berpindah ke TTY teks, tunggu 1–2 detik, lalu tekan **`Ctrl + Alt + F2`** (atau `F1`) untuk kembali ke sesi grafis. Langkah ini memaksa GPU melakukan *re-modeset* ulang dan mencairkan kursor tanpa mematikan mesin secara paksa. (Catatan: menekan `Alt + F3` tanpa tombol `Ctrl` tidak akan bereaksi di sesi grafis).

### 3. Regresi Pembaruan Driver `v580` $
ight `v595.80` via `dnf`

Pembaruan paket driver dari `v580` ke `v595.80` mengembalikan gejala *freeze* saat bangun tidur. Pemeriksaan log menunjukkan dua perubahan perilaku penting:

1. Paket `xorg-x11-drv-nvidia-power` memasang berkas vendor baru di `/usr/lib/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf` berisi `Environment = SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false`—aturan yang sebelumnya terbukti merusak sinkronisasi Wayland.
2. Pada `v595.80`, parameter driver menggunakan `UseKernelSuspendNotifiers: 1`, sehingga unit `nvidia-suspend.service` dan `nvidia-resume.service` berstatus `Skipped due to 'exec-condition'` karena manajemen VRAM kini ditangani langsung di level *kernel notifier*. Meskipun demikian, Wayland tetap wajib dibekukan sebelum *notifier* kernel menarik daya GPU.

Untuk menetralisir berkas vendor tanpa menghapusnya (karena akan dibuat ulang setiap kali `dnf update`), dibuat berkas kosong bernama **persis sama** di direktori prioritas `/etc/systemd/system/systemd-suspend.service.d/nvidia-suspend-nofreeze.conf`—berisi hanya header `[Service]` kosong—sehingga aturan dari `/usr/lib/` tertimpa secara permanen.

---

## Fase 4: Eksperimen Nouveau dan Mitos `pcie_aspm=off`

Karena sekitar 95% penggunaan harian mesin hanyalah penjelajahan web dan pekerjaan terminal ringan yang tidak membutuhkan akselerasi CUDA, muncul hipotesis untuk beralih ke driver *open-source* **`nouveau`** untuk penggunaan harian (dengan skrip otomasi `switch-gpu.sh` untuk berganti driver saat membutuhkan performa penuh). Eksperimen ini justru mengungkap tiga pelajaran arsitektural penting.

### 1. `pcie_aspm=off` Bukan Sisa Konfigurasi NVIDIA

Pada awalnya diasumsikan parameter kernel `pcie_aspm=off` hanya dibutuhkan oleh driver *proprietary* NVIDIA dan dapat dihapus saat memakai `nouveau` demi menghemat daya PCIe. Setelah parameter tersebut dihapus dan mesin di-boot ulang:

- Resolusi layar jatuh ke mode darurat VESA `800x600`.
- Konektor DRM berubah menjadi `Unknown-1` karena gagal membaca data EDID monitor.
- Log kernel mencatat kegagalan inisialisasi GSP firmware:
  ```text
  nouveau 0000:01:00.0: gsp: Failed to load required firmware for device.
  nouveau 0000:01:00.0: gsp ctor failed: -2
  nouveau 0000:01:00.0: probe with driver nouveau failed with error -2
  ```

Pada kombinasi motherboard AMD dan GPU NVIDIA RTX 4060, **`pcie_aspm=off` adalah persyaratan fisik level bus PCIe untuk kedua driver**—pola yang juga krusial pada [[arsitektur-home-server-wifi-almalinux-tanpa-lan|stabilisasi PCIe ASPM dan manajemen daya Linux]]. Tanpa menonaktifkan *Active State Power Management*, komunikasi PCIe dengan GPU gagal saat inisialisasi awal.

### 2. Ketergantungan GSP Firmware pada GPU Ada Lovelace (RTX 40 Series)

Berbeda dengan generasi GPU lama, arsitektur Ada Lovelace (`AD107`) mewajibkan firmware *GPU System Processor* (GSP) agar `nouveau` dapat mengendalikan perangkat keras. Di Fedora, berkas firmware di `/usr/lib/firmware/nvidia/ad107/gsp/` harus dipasang melalui paket `nvidia-gpu-firmware` dan dimasukkan ke dalam *initramfs*:

```bash
sudo dnf install nvidia-gpu-firmware
sudo dracut --force --kver $(uname -r)
```

### 3. Ketidakstabilan Suspend Nouveau & Jebakan Orphan Systemd Symlink

Dalam pengujian tidur dengan `nouveau`:
- Mode `deep` (S3) gagal total saat bangun karena manajemen daya Ada Lovelace pada `nouveau` belum mampu menginisialisasi ulang jalur tampilan dari kondisi daya mati penuh.
- Beralih ke `mem_sleep_default=s2idle` memperbaiki beberapa siklus tidur, tetapi tetap mengalami *black screen* acak saat bangun (jurnal terhenti tepat di `PM: suspend entry (s2idle)` tanpa satu pun baris log *resume*). Menambahkan `nouveau.runpm=0` memangkas fitur hemat daya *idle* (konsumsi daya GPU *idle* naik dari ~8W menjadi ~20–25W), namun tidak sepenuhnya menghilangkan risiko layar hitam saat bangun.
- Selain itu, saat membersihkan unit `systemd` NVIDIA secara manual, satu *orphan symlink* yang tertinggal di `/etc/systemd/system/systemd-suspend.service.wants/nvidia-pre-suspend-memory.service` (mengarah ke berkas unit yang sudah dihapus) menyebabkan `systemd-suspend.service` gagal menyelesaikan grafik dependensi dan menjatuhkan sistem ke layar TTY yang membeku total.

---

## Fase 5: Paradigma Baru — Clean `s2idle` Baseline pada NVIDIA Open Kernel

Kebutuhan menjalankan inferensi model LLM lokal berbasis CUDA (Ollama / `llama.cpp`—serupa dengan [[instalasi-davinci-resolve-fedora-distrobox|pengaturan driver NVIDIA dan CUDA di host Fedora]]) menuntut kembalinya driver resmi NVIDIA. Namun alih-alih memasang ulang kelima *custom patch* dari era S3 secara membabi buta, seluruh modifikasi lama dibongkar total untuk menguji perilaku asli driver modern pada mode `s2idle`.

### Fakta Paket RPM Fusion: `akmod-nvidia` vs `akmod-nvidia-open`

Sebelum memasang ulang driver, verifikasi terhadap spesifikasi paket RPM Fusion di Fedora mengungkap detail penting yang sering disalahpahami:

| Aspek | `akmod-nvidia` | `akmod-nvidia-open` |
| :--- | :--- | :--- |
| **Mekanisme Build** | Mendeteksi PCI ID saat *build* lewat `nvidia-kmod-noopen-pciids.txt`. Karena RTX 4060 (`10de:2882`) tidak ada di daftar pengecualian, paket ini **otomatis membangun modul `kernel-open`**. | Paket khusus modul terbuka, namun rilisnya sering tertinggal dibanding paket *userspace* CUDA/Xorg. |
| **Risiko Versi** | Selalu sinkron dengan `xorg-x11-drv-nvidia-cuda`. | Berisiko memicu *mixed-version stack* dan menarik kedua paket `akmod` sekaligus. |
| **Default VRAM Preservation** | Sudah diatur otomatis lewat `set_driver_defaults.patch` tanpa perlu argumen GRUB tambahan. | Memerlukan perhatian ekstra pada sinkronisasi paket *userspace*. |

Hasil instalasi `akmod-nvidia` diverifikasi langsung sebelum *reboot* untuk memastikan lisensi modul kernel adalah `Dual MIT/GPL` (menandakan *open kernel module* aktif):

```bash
sudo dnf install -y kernel-devel-$(uname -r) akmod-nvidia xorg-x11-drv-nvidia-cuda
sudo akmods --force
modinfo -F version nvidia
modinfo -F license nvidia   # Harus menghasilkan: Dual MIT/GPL
```

### Metodologi Isolasi Variabel & Eskalasi Bertahap

Pada **clean baseline** ini, direktori `/etc/systemd/system/systemd-suspend.service.d/` dibiarkan kosong, paket `xorg-x11-drv-nvidia-power` tidak dipasang (karena `UseKernelSuspendNotifiers: 1` menangani suspensi VRAM langsung di kernel), dan parameter kernel dijaga seminimal mungkin:

```bash
sudo grubby --update-kernel=ALL --remove-args="nouveau.runpm=0 nvidia.NVreg_PreserveVideoMemoryAllocations=1"
sudo grubby --update-kernel=ALL --args="rd.driver.blacklist=nouveau,nova_core modprobe.blacklist=nouveau,nova_core mem_sleep_default=s2idle pcie_aspm=off"
sudo dracut -f --regenerate-all
```

Pengujian dilakukan menggunakan matriks tiga skenario terpisah (**Test A**: 3x *suspend* saat VRAM *idle*; **Test B**: 3x *suspend* saat model LLM dimuat penuh di VRAM; **Test C**: 1x *suspend* dalam kondisi layar terkunci).

Ketika terjadi kegagalan bangun *intermittent* pada **Test A** (jurnal berhenti di `PM: suspend entry (s2idle)` tanpa baris `PM: suspend exit`, sementara VRAM dalam keadaan kosong), eskalasi dilakukan **satu variabel per siklus uji**—dimulai dari mengaktifkan kembali `nvidia-persistenced.service`—tanpa langsung menumpuk seluruh *patch* era S3.

---

## Ringkasan Matriks Masalah, Akar Masalah, dan Solusi Terverifikasi

| Gejala di Lapangan | Akar Masalah Teknis | Solusi Terverifikasi |
| :--- | :--- | :--- |
| **Delay tepat 60 detik** sebelum masuk sleep | `systemd` menunggu *timeout* default saat gagal membekukan `user.slice` (Wayland) | Set `SYSTEMD_SLEEP_FREEZE_USER_SESSION_TIMEOUT_SEC=5` dengan `TimeoutSec=120` (khusus era S3 / unit tidur pengguna) |
| **Layar mati, kipas menyala terus** saat suspend | `TimeoutSec=5` terlalu singkat sehingga memotong proses dump 8 GB VRAM | Pisahkan `TimeoutSec=120` dari *timeout* pembekuan sesi |
| **Kursor membeku total** setelah bangun dari sleep | `SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false` (baik manual maupun dari paket vendor) memicu *race condition* render Wayland vs. *power-down* GPU | Pertahankan *session freeze* tetap aktif; timpa `nvidia-suspend-nofreeze.conf` vendor dengan berkas kosong di `/etc/systemd/system/systemd-suspend.service.d/` |
| **Galat `NV_ERR_NO_MEMORY`** saat suspend | RAM fisik 16 GB penuh/terfragmentasi saat menampung dump 8 GB VRAM | Buat `/swapfile` 20 GB di Btrfs dengan `chattr +C` (`pri=50`), atau jalankan `compact_memory` sebelum tidur |
| **Kursor membeku di lockscreen** setelah layar mati (DPMS) | Tanpa daemon persistensi, driver membongkar *state* GPU saat DPMS sehingga `drmModeAtomicCommit` gagal saat bangun | Aktifkan `sudo systemctl enable --now nvidia-persistenced.service` |
| **Resolusi jatuh ke `800x600`** & `gsp ctor failed: -2` | Menghapus `pcie_aspm=off` pada platform AMD + NVIDIA atau belum memasang GSP firmware untuk Nouveau | Pertahankan `pcie_aspm=off` secara permanen; pasang `nvidia-gpu-firmware` + `dracut --force` jika memakai Nouveau |
| **Suspend langsung jatuh ke TTY** tak responsif | *Orphan symlink* di `/etc/systemd/system/systemd-suspend.service.wants/` menunjuk ke unit yang sudah dihapus | Hapus *symlink* yatim dan jalankan `sudo systemctl daemon-reload` |

### Checklist Diagnostik Cepat

Setiap kali melakukan pembaruan kernel atau driver NVIDIA di Fedora Wayland, empat perintah berikut cukup untuk memvalidasi kesehatan konfigurasi sebelum menguji siklus *suspend*:

```bash
# 1. Pastikan modul kernel open aktif dan versi sinkron
modinfo -F version nvidia && modinfo -F license nvidia

# 2. Pastikan daemon persistensi berjalan untuk mencegah bug DPMS lockscreen
systemctl is-enabled nvidia-persistenced.service && systemctl is-active nvidia-persistenced.service

# 3. Pastikan parameter kernel wajib aktif dan tidak ada sisa argumen usang
cat /proc/cmdline

# 4. Periksa log siklus tidur terakhir (pastikan setiap 'suspend entry' memiliki pasangan 'suspend exit')
journalctl -b -1 -k | grep -E "PM: suspend|PM: resume|NVRM"
```

---

## Pertanyaan yang Sering Diajukan (FAQ)

### Mengapa Fedora membutuhkan waktu tepat 60 detik sebelum masuk mode suspend dengan GPU NVIDIA di Wayland?
Keterlambatan tepat 60 detik terjadi karena `systemd` gagal membekukan *cgroup* `user.slice` saat proses GNOME Shell atau aplikasi Wayland menolak sinyal *freeze*, sehingga `systemd` menunggu batas waktu bawaan sebelum melanjutkan proses tidur. Menonaktifkannya lewat `SYSTEMD_SLEEP_FREEZE_USER_SESSIONS=false` justru berbahaya karena membiarkan Wayland tetap merender saat daya GPU diputus.

### Bagaimana cara mengatasi galat `NV_ERR_NO_MEMORY` saat suspend NVIDIA di Fedora dengan Btrfs?
Saat fitur preservasi memori video aktif, driver menyalin hingga 8 GB isi VRAM ke RAM sistem dan *swap*. Di Fedora yang memakai *filesystem* Btrfs, buat berkas *swap* khusus dengan atribut non-CoW (`sudo chattr +C /swapfile` sebelum `fallocate`), pasang dengan prioritas lebih rendah dari zRAM (`pri=50`), dan lakukan kompaksi memori (`compact_memory`) sebelum *suspend* jika RAM sering terfragmentasi.

### Mengapa kursor membeku total di lockscreen setelah monitor mati otomatis (DPMS)?
Tanpa daemon persistensi, driver NVIDIA membongkar *software state* GPU di RAM ketika monitor masuk mode hemat daya DPMS. Saat layar menyala kembali, GNOME Wayland mencoba memperbarui kursor menggunakan *state* DRM lama lewat `drmModeAtomicCommit` yang ditolak driver dengan `Invalid argument`. Mengaktifkan `sudo systemctl enable --now nvidia-persistenced.service` menyelesaikan masalah ini tanpa mencegah GPU masuk ke mode daya *idle*.

### Apakah parameter `pcie_aspm=off` boleh dihapus saat beralih ke driver open-source Nouveau di RTX 4060?
Tidak boleh. Pada kombinasi motherboard AMD dan GPU NVIDIA RTX 4060 (`AD107`), `pcie_aspm=off` adalah kebutuhan fisik di level bus PCIe bagi driver *proprietary* NVIDIA maupun `nouveau`. Menghapusnya menyebabkan inisialisasi GSP firmware gagal (`gsp ctor failed: -2`) dan resolusi jatuh ke VESA `800x600`.
