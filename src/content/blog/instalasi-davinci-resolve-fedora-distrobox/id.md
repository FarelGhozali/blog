---
title: "Instalasi DaVinci Resolve di Fedora via Distrobox"
description: "Panduan teknis deklaratif memasang DaVinci Resolve di Fedora lewat Distrobox AlmaLinux 8, passthrough NVIDIA, bedah dependensi, dan fix launcher."
pubDate: 2026-12-07
lang: "id"
tags: ["fedora", "linux", "distrobox", "podman", "almalinux", "nvidia", "davinci-resolve", "containers"]
draft: false
---

Memasang DaVinci Resolve langsung di Fedora hampir selalu berakhir menjadi pekerjaan tambal sulam pustaka (*library*). Akar masalahnya bukan karena Fedora tidak stabil, melainkan **ketidakcocokan asumsi ABI (*Application Binary Interface*)**. Blackmagic Design membangun biner Linux Resolve di atas ekspektasi *userland* keluarga RHEL/CentOS/AlmaLinux 8, sementara Fedora bergerak jauh lebih cepat dengan versi pustaka sistem yang terus bergeser tiap rilis.

Dari sudut pandang *first principles*, masalah ini memiliki tiga lapisan terpisah yang tidak perlu dicampur di *host*:

1. **Kernel & driver GPU** tetap harus milik *host* Fedora agar modul kernel NVIDIA, CUDA, dan penjadwalan perangkat keras berjalan langsung tanpa virtualisasi berat.
2. ***Userland* kompatibilitas** cukup diisolasi pada basis `almalinux:8` agar SONAME dan perilaku pustaka sesuai dengan asumsi *installer* Blackmagic.
3. **Konfigurasi lingkungan** wajib deklaratif (*anti-snowflake*). Menginstal paket secara manual di dalam kontainer sekali pakai memang cepat hari ini, tetapi rapuh enam bulan lagi ketika kontainer perlu dibangun ulang.

Secara **ROI jangka pendek**, penyiapan hanya memakan waktu sekitar 10–15 menit tanpa mengotori `/usr` atau `/opt` di Fedora. Secara **ROI jangka panjang**, Anda tidak perlu mengulang *workaround* pustaka setiap kali `dnf upgrade` atau naik versi mayor Fedora—cukup simpan satu berkas `distrobox.ini` di Git.

---

## Arsitektur Integrasi Host & Kontainer

Distrobox bukan VM. Kontainer berbagi kernel Linux yang sama dengan Fedora, me-*mount* direktori `$HOME` serta soket sesi desktop, lalu menukar *rootfs* pustaka ke AlmaLinux 8:

```mermaid
flowchart TD
    subgraph Host["Host: Fedora Workstation"]
        DRV["Driver NVIDIA Proprietary<br/>+ CUDA + CDI Spec"]
        DSP["GNOME Wayland<br/>(XWayland + PipeWire-Pulse)"]
        HOME["$HOME & ~/Downloads<br/>(Bind Mount)"]
        DESK["~/.local/share/applications/<br/>com.blackmagicdesign.resolve.desktop"]
    end

    subgraph Runtime["Podman Rootless + Distrobox"]
        NS["User Namespace<br/>(root=false)"]
        CDI["nvidia-container-toolkit<br/>(nvidia=true)"]
    end

    subgraph Container["Kontainer: davinci-alma (almalinux:8)"]
        LIBS["EPEL + XCB / GLVND / OpenCL<br/>+ APR / Pango / ALSA-Pulse"]
        OPT["/opt/resolve<br/>(Overlay Kontainer)"]
        BIN["DaVinci Resolve<br/>(Qt via XCB)"]
    end

    DRV --> CDI --> LIBS
    HOME <--> Container
    DSP <--> BIN
    LIBS --> BIN
    OPT --> BIN
    DESK -->|"distrobox-enter davinci-alma"| BIN
```

---

## Perbandingan Pendekatan & Trade-Off

| Pendekatan | Polusi Host Fedora | Reproduksibilitas | Akses GPU NVIDIA | Biaya Operasional |
| :--- | :--- | :--- | :--- | :--- |
| **Pasang langsung di Fedora + *hack* pustaka** | Tinggi (bentrok *bundled* vs. sistem) | Rendah | Langsung | Buruk saat *upgrade* Fedora |
| **Distrobox imperatif (`dnf` manual)** | Rendah | Rendah (*snowflake*) | Langsung lewat CDI | Lupa paket apa saja yang pernah dipasang |
| **Distrobox deklaratif (`distrobox.ini` + `almalinux:8`)** | Sangat rendah (hanya `.desktop` & data `$HOME`) | Tinggi (1 berkas konfigurasi) | Langsung lewat CDI | *Installer* `.run` tetap dijalankan ulang saat *rebuild* |
| **VM Linux + GPU *passthrough*** | Nol | Tinggi | Tinggi, tetapi rumit | Boros RAM, butuh GPU kedua / *unbind* dinamis |

Pendekatan deklaratif dengan Distrobox bukan abstraksi sempurna—*installer* Blackmagic tetap biner *proprietary* interaktif—tetapi berada di titik paling rasional untuk *workstation* satu GPU.

---

## 1. Persiapan Host (Fedora)

Pastikan Fedora sudah memakai driver NVIDIA *proprietary* beserta dukungan CUDA (umumnya dari RPM Fusion). Verifikasi cepat di *host* sebelum menyentuh kontainer:

```bash
nvidia-smi
```

Jika `nvidia-smi` gagal atau jatuh ke `nouveau`, bereskan driver *host* dulu. Kontainer tidak bisa memperbaiki driver kernel yang belum aktif.

Setelah itu, pasang Distrobox, Podman, dan *toolkit* kontainer NVIDIA:

```bash
sudo dnf install -y distrobox podman nvidia-container-toolkit
```

Untuk Podman *rootless*, Distrobox mengandalkan spesifikasi **CDI (*Container Device Interface*)** agar perangkat `/dev/nvidia*` dan pustaka *userspace* driver ikut dipetakan ke kontainer. Pastikan berkas CDI tersedia:

```bash
ls /etc/cdi/nvidia.yaml || sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml
grep -E "^\s*-\s*name:" /etc/cdi/nvidia.yaml
```

Siapkan juga berkas *installer* DaVinci Resolve:

1. Unduh arsip `.zip` DaVinci Resolve for Linux dari situs resmi Blackmagic Design.
2. Ekstrak hingga memperoleh berkas `.run` (misalnya `DaVinci_Resolve_Studio_18.x_Linux.run`, atau versi rilis Linux yang Anda unduh).
3. Biarkan berkas tersebut berada di `~/Downloads`.

---

## 2. Konfigurasi Deklaratif (`distrobox.ini`)

Buat direktori khusus—misalnya `~/Containers/davinci-resolve/`—lalu simpan `distrobox.ini` di dalamnya:

```ini
[davinci-alma]
image="almalinux:8"
nvidia=true
pull=true
root=false
replace=true
start_now=true

# Menambahkan flag --disablerepo pada setiap perintah dnf agar repo Fedora milik host diabaikan
init_hooks="sudo dnf --disablerepo='rpmfusion*' install -y epel-release && sudo dnf --disablerepo='rpmfusion*' install -y fuse fuse-libs alsa-plugins-pulseaudio mesa-libGLU xcb-util-image xcb-util-keysyms xcb-util-renderutil xcb-util-wm xcb-util-cursor apr apr-util pango mesa-libGL libglvnd-glx libglvnd-opengl libglvnd-egl libgomp libXcursor libXinerama libxkbcommon-x11 libXrandr mtdev ocl-icd"
```

### Bedah Parameter `distrobox.ini`

| Kunci | Nilai | Fungsi & Implikasi Nyata |
| :--- | :--- | :--- |
| `[davinci-alma]` | Nama kontainer | Identitas target untuk `distrobox enter` dan pembungkus *shortcut* `.desktop`. |
| `image` | `"almalinux:8"` | Menyamakan *userland* dengan target kompatibilitas RHEL 8. |
| `nvidia` | `true` | Menyuntikkan perangkat GPU dan pustaka *userspace* NVIDIA dari *host* ke kontainer. |
| `pull` | `true` | Menarik *image* terbaru saat perakitan. Menjaga *security patch* EL8, tetapi bisa sedikit menggeser versi minor paket. |
| `root` | `false` | Menjalankan kontainer sebagai Podman *rootless* (terisolasi dalam *user namespace*). |
| `replace` | `true` | Menghapus lalu membuat ulang kontainer eksisting saat `assemble create` dijalankan lagi. |
| `start_now` | `true` | Langsung menyalakan kontainer setelah dirakit agar `init_hooks` tereksekusi tuntas. |
| `init_hooks` | Perintah `dnf` | Menginstal EPEL dan seluruh pustaka *runtime* secara otomatis saat inisialisasi. |

> [!NOTE] Catatan Jujur soal `--disablerepo='rpmfusion*'`
> Flag ini dipasang sebagai pengaman defensif agar repositori RPM Fusion milik Fedora tidak ikut terbaca di dalam AlmaLinux 8 jika konfigurasi repo *host* ikut terekspos. Pada lingkungan kontainer bersih yang tidak melihat repo `rpmfusion*`, pola *wildcard* DNF ini tetap aman dan tidak menggagalkan perintah.

### Mengapa Paket-Paket di `init_hooks` Dibutuhkan

| Kelompok | Paket | Peran Teknis |
| :--- | :--- | :--- |
| **Repositori tambahan** | `epel-release` | Membuka paket tambahan yang tidak tersedia di repo dasar AlmaLinux 8. |
| **FUSE** | `fuse`, `fuse-libs` | Dibutuhkan bila komponen atau *payload* pendukung memanfaatkan *userspace filesystem*. |
| **Audio** | `alsa-plugins-pulseaudio` | Menjembatani panggilan ALSA ke soket PulseAudio / `pipewire-pulse` milik *host*. |
| **GUI Qt & X11/XCB** | `xcb-util-image`, `xcb-util-keysyms`, `xcb-util-renderutil`, `xcb-util-wm`, `xcb-util-cursor`, `libXcursor`, `libXinerama`, `libxkbcommon-x11`, `libXrandr`, `mtdev` | Antarmuka Qt Resolve berjalan lewat *backend* XCB (di GNOME Wayland, ini melewati **XWayland**). |
| **OpenGL, GLVND & OpenCL** | `mesa-libGL`, `mesa-libGLU`, `libglvnd-glx`, `libglvnd-opengl`, `libglvnd-egl`, `ocl-icd` | Lapisan *dispatch* netral vendor agar pustaka NVIDIA dari *host* tersambung bersih tanpa menimpa *stack* grafis *host*. |
| **Runtime, teks & paralelisme** | `apr`, `apr-util`, `pango`, `libgomp` | Utilitas portabel Apache, tata letak teks, dan *runtime* OpenMP. |

---

## 3. Perakitan Kontainer Otomatis

Masuk ke folder tempat `distrobox.ini` disimpan, lalu rakit kontainer:

```bash
cd ~/Containers/davinci-resolve
distrobox assemble create
```

Perintah ini menarik `almalinux:8`, mengaitkan GPU NVIDIA, lalu menjalankan `init_hooks` secara berurutan. Jika ada paket gagal diunduh karena jaringan, jalankan ulang perintah yang sama—karena `replace=true`, hasilnya deterministik.

> [!WARNING] Konsekuensi `replace=true` Setelah Instalasi
> Menjalankan ulang `distrobox assemble create` akan menghapus kontainer `davinci-alma` beserta `/opt/resolve` di lapisan *overlay*-nya. Konfigurasi dan proyek di `$HOME` tetap aman karena di-*mount* dari *host*, tetapi Anda harus menjalankan ulang *installer* `.run` setelah *rebuild*.

---

## 4. Eksekusi Installer Resolve

*Installer* Blackmagic bersifat *proprietary* dan interaktif, jadi eksekusinya dilakukan dari dalam kontainer:

```bash
distrobox enter davinci-alma
sudo ~/Downloads/DaVinci_Resolve_*_Linux.run -i
```

Ikuti wizard instalasi hingga selesai. Jika ada lebih dari satu berkas `.run` di `~/Downloads`, sebutkan nama berkas secara eksplisit agar ekspansi *wildcard* `*` tidak mengirim dua argumen sekaligus.

Pertanyaan yang wajar muncul: *mengapa memakai `sudo` padahal `root=false`?* Di dalam kontainer Distrobox *rootless*, `sudo` memetakan UID `0` kontainer ke *user* biasa Anda di *host* melalui *user namespace* Podman. Akibatnya, *installer* tetap bisa menulis ke `/opt/resolve` milik *rootfs* kontainer tanpa menyentuh `/opt` milik Fedora.

---

## 5. Ekspor Aplikasi ke Host Fedora

Agar DaVinci Resolve muncul di *App Launcher* Fedora, ekspor berkas `.desktop` dari dalam kontainer:

```bash
distrobox-export --app /usr/share/applications/com.blackmagicdesign.resolve.desktop
exit
```

Perintah ini membuat berkas pembungkus di `~/.local/share/applications/` yang mengarahkan `Exec=` ke `distrobox-enter`.

---

## 6. Perbaikan Bug Shortcut di Host

> [!WARNING] Gejala Kegagalan Peluncuran
> Tanpa langkah ini, DaVinci Resolve gagal dibuka dari *App Launcher* Fedora dengan galat `failed to change to directory "opt/resolve/"`.

Akar masalahnya sederhana: `distrobox-export` menulis ulang `Exec=` agar masuk ke kontainer, tetapi menyalin `Path=/opt/resolve/` apa adanya. Saat GNOME Shell meluncurkan aplikasi, ia mengevaluasi `Path=` **di sistem *host* sebelum `Exec=` sempat memanggil `distrobox-enter`**. Karena `/opt/resolve/` hanya ada di dalam kontainer, `chdir()` gagal di pintu masuk.

Pastikan Anda sudah keluar ke terminal **Fedora (host)**.

### Cara Cepat (Satu Baris)

```bash
sed -i 's/Path=\/opt\/resolve\//#Path=\/opt\/resolve\//g' ~/.local/share/applications/*com.blackmagicdesign.resolve.desktop
```

Jika Anda ingin perintah yang idempoten saat dijalankan lebih dari sekali, tambahkan jangkar awal baris `^` agar `#Path=...` tidak berubah menjadi `##Path=...`:

```bash
sed -i 's|^Path=/opt/resolve/|#Path=/opt/resolve/|g' ~/.local/share/applications/*com.blackmagicdesign.resolve.desktop
```

### Cara Manual (Alternatif)

1. Buka berkas `.desktop` hasil ekspor:
   ```bash
   nano ~/.local/share/applications/*com.blackmagicdesign.resolve.desktop
   ```
2. Ubah `Path=/opt/resolve/` menjadi `#Path=/opt/resolve/`.
3. Simpan (`Ctrl+O`, `Enter`) lalu keluar (`Ctrl+X`).

### Segarkan Database Desktop

```bash
update-desktop-database ~/.local/share/applications
```

> [!IMPORTANT] Khusus Pengguna GNOME Wayland
> GNOME menyimpan *cache* entri aplikasi dan ikon dengan agresif. Jika peluncur belum merespons setelah `update-desktop-database`, lakukan **Log Out** lalu **Log In** kembali—tidak perlu *restart* mesin.

---

## Batasan Nyata yang Perlu Diketahui Sejak Awal

Instalasi yang bersih tidak otomatis menghilangkan batasan bawaan DaVinci Resolve di Linux:

- **Codec versi Free vs. Studio:** Di Linux, edisi Free tidak mendukung *decode* H.264/H.265 (*HEVC*) secara bawaan. Edisi Studio membuka akselerasi H.264/H.265 pada GPU NVIDIA yang didukung, tetapi audio AAC di Linux tetap sering bermasalah sehingga *transcode* audio ke PCM tetap praktis:
  ```bash
  ffmpeg -i input.mp4 -c:v copy -c:a pcm_s16le output.mov
  ```
- **Skala HiDPI di XWayland:** Karena antarmuka Qt berjalan melalui XWayland, *fractional scaling* GNOME (misalnya 125% atau 150%) dapat membuat teks tampak kurang tajam dibanding aplikasi Wayland *native*.
- **Pembaruan driver NVIDIA di Fedora:** Setiap kali versi driver *host* berubah, perbarui `/etc/cdi/nvidia.yaml` lewat `sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml` sebelum menyalahkan kontainer.
- **Umur panjang basis `almalinux:8`:** EL8 memberi stabilitas ABI yang sangat baik hari ini, tetapi bukan target abadi. Begitu rilis Resolve mendatang menaikkan syarat *userland*, cukup ubah nilai `image=` di `distrobox.ini` dan uji ulang tanpa membongkar *host*.

---

## Alur Rebuild & Upgrade yang Aman

1. Pastikan proyek dan *preset* berada di `$HOME` (bukan di dalam `/opt/resolve`).
2. Perbarui `distrobox.ini` bila perlu, lalu jalankan `distrobox assemble create` di `~/Containers/davinci-resolve/`.
3. Masuk kembali lewat `distrobox enter davinci-alma` dan jalankan *installer* `.run` versi target.
4. Periksa `~/.local/share/applications/*com.blackmagicdesign.resolve.desktop`; bila `distrobox-export` dijalankan ulang, nonaktifkan kembali `Path=/opt/resolve/` dan jalankan `update-desktop-database ~/.local/share/applications`.

---

## Troubleshooting

| Gejala | Akar Masalah | Langkah Perbaikan |
| :--- | :--- | :--- |
| `failed to change to directory "opt/resolve/"` | `Path=/opt/resolve/` dievaluasi di *host* Fedora sebelum masuk kontainer. | Komentari baris `Path=/opt/resolve/` di `~/.local/share/applications/*com.blackmagicdesign.resolve.desktop` lalu jalankan `update-desktop-database`. |
| GPU NVIDIA tidak terdeteksi di Resolve | Driver *host* belum aktif atau `/etc/cdi/nvidia.yaml` usang/hilang. | Cek `nvidia-smi` di *host*, lalu jalankan `sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml`. |
| Tidak ada suara saat *playback* | Jalur ALSA kontainer tidak terhubung ke *daemon* audio *host*. | Pastikan `alsa-plugins-pulseaudio` terpasang di kontainer dan `pipewire-pulse` aktif di sesi *user* *host*. |
| Klip `.mp4` hanya tampil *offline* atau tanpa audio | Batasan *codec* H.264/H.265 (edisi Free) atau audio AAC di Linux. | Gunakan edisi Studio untuk H.264/H.265 yang didukung, atau *remux*/*transcode* audio ke `pcm_s16le` dalam `.mov`. |
| Aplikasi hilang setelah `distrobox assemble create` | `replace=true` menghapus *rootfs* kontainer beserta `/opt/resolve`. | Masuk ke `davinci-alma` dan jalankan ulang berkas `.run` dengan `-i`. |
| Ikon di GNOME tidak bereaksi setelah diedit | *Cache* peluncur GNOME Wayland belum tersinkronisasi. | Jalankan `update-desktop-database ~/.local/share/applications`, lalu Log Out dan Log In. |
