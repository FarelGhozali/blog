---
title: "Integrasi Blender MCP Komunitas di Linux: OpenCode & Gemini"
description: "Panduan lengkap menghubungkan Blender 3.x–5.3+ ke OpenCode CLI dan Gemini Web memakai server MCP komunitas mcp-for-blender, mcp-proxy, dan Cloudflare Tunnel."
pubDate: 2026-12-05
lang: "id"
tags: ["mcp", "blender", "3d", "ai-agents", "gemini", "opencode", "cloudflare-tunnel", "linux"]
series: "Blender MCP di Linux"
seriesGroup: "Komunitas (mcp-for-blender)"
seriesOrder: 5
draft: false
---

Selain server eksperimental resmi dari tim Blender Lab (yang telah dibahas pada bagian pertama seri ini: [panduan integrasi Blender MCP resmi di Linux](/id/blog/integrasi-blender-mcp-resmi-linux/)), ekosistem Blender juga memiliki implementasi **Model Context Protocol (MCP)** berbasis komunitas yang sangat populer dan fleksibel: **[`mcp-for-blender`](https://github.com/ahujasid/mcp-for-blender)** (`ahujasid/mcp-for-blender` v2.0).

Artikel jalur **Komunitas (`mcp-for-blender`)** dalam seri **Blender MCP di Linux** ini mengulas tuntas instalasi dan konfigurasi **`mcp-for-blender` versi komunitas** di seluruh distribusi Linux (Ubuntu/Debian, Fedora, Arch, openSUSE, maupun Linux Mint) untuk dua skenario penggunaan: alur kerja lokal berlatensi rendah menggunakan **OpenCode CLI** serta akses jarak jauh melalui **Gemini Web (Custom Connectors)** (pendekatan serupa juga dapat Anda terapkan untuk [menghubungkan Gemini Web ke codebase lokal via Serena MCP](/id/blog/menghubungkan-gemini-web-ke-codebase-lokal-serena-mcp/)).

Dibandingkan versi resmi Blender Lab yang mewajibkan Blender 5.1+ dan membatasi aksi pada 23 *tool* terstruktur, versi komunitas `mcp-for-blender` menawarkan karakteristik yang berbeda:

1. **Kompatibilitas Versi Blender Luas (3.x hingga 5.3+):** Dapat dijalankan pada rilis Blender 3.x, 4.x, maupun 5.x tanpa terkunci pada versi terbaru saja.
2. **Eksekusi Skrip Python Bebas (`execute_blender_code`):** Mengekspos *tool* untuk menjalankan kode Python (`bpy`) secara langsung di dalam sesi Blender—memberikan keleluasaan penuh untuk *procedural modeling*, *geometry nodes*, *shader nodes*, animasi, hingga automasi skrip kompleks.
3. **Integrasi Pustaka Aset & Generator 3D:** Mendukung koneksi langsung ke **Poly Haven**, **Sketchfab**, **Poly Pizza**, **Meshy**, dan **Tripo** langsung dari instruksi percakapan AI.
4. **Transportasi `stdio` via `uvx` (+ `mcp-proxy` untuk HTTP):** Tidak perlu melakukan `git clone` repositori server secara manual karena paket Python dijalankan langsung secara terisolasi melalui `uvx mcp-for-blender`, sementara koneksi ke Gemini Web dijembatani oleh `mcp-proxy` pada *endpoint* `/mcp`.

---

## Arsitektur Sistem

Integrasi ini bekerja dengan membuka *TCP socket server* lokal di dalam Blender pada *port* **`9876`** yang menerima perintah JSON dari proses `mcp-for-blender`. Tergantung pada klien AI yang digunakan, alur komunikasinya terbagi menjadi dua jalur:

```mermaid
flowchart TD
    subgraph LocalClient["Jalur A: Lokal (OpenCode CLI)"]
        OC["OpenCode CLI"]
    end

    subgraph RemoteClient["Jalur B: Remote (Gemini Web)"]
        GW["Gemini Web<br/>(Custom Connectors)"]
        CF["Cloudflare Edge<br/>(HTTPS Path /mcp)"]
        CFD["cloudflared (Container)<br/>(network_mode: host)"]
        PRX["mcp-proxy<br/>(127.0.0.1:8000 /mcp)"]
    end

    subgraph Host["Mesin Lokal Linux"]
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

> [!WARNING] Batas Satu Koneksi Klien Aktif
> *Socket* TCP `:9876` di dalam *add-on* Blender hanya menerima **satu koneksi klien aktif dalam satu waktu**. Jika Anda sebelumnya menyalakan `mcp-proxy` untuk Gemini Web, tekan `Ctrl+C` di terminal tersebut terlebih dahulu sebelum menjalankan OpenCode CLI—begitu pula sebaliknya.

---

## Memilih Metode Instalasi Blender & Keamanan Sandbox

Metode pengemasan Blender di Linux memengaruhi akses direktori sementara (`/tmp`) untuk pengambilan tangkapan layar *viewport* (*tool* `look`) sekaligus tingkat isolasi sistem saat LLM mengeksekusi kode Python:

| Metode Instalasi Blender | Kestabilan MCP | Akses Folder `/tmp` (*Tool* `look`) | Tingkat Isolasi Keamanan | Catatan Teknis |
| :--- | :--- | :--- | :--- | :--- |
| **Native Binary (`.tar.xz` dari blender.org)** | Sangat Tinggi *(Direkomendasikan)* | Berbagi `/tmp` langsung dengan *host* | Rendah (hak akses penuh *user*) | Berjalan di semua distro Linux; seluruh *tool* termasuk eksekusi kode, unduhan aset, dan *screenshot viewport* berjalan normal tanpa hambatan *sandbox*. |
| **Paket Repositori Distro (`apt` / `dnf` / `pacman`)** | Tinggi | Berbagi `/tmp` langsung dengan *host* | Rendah (hak akses penuh *user*) | Mudah dikelola melalui manajer paket bawaan distro dan kompatibel langsung dengan `mcp-for-blender` (mendukung Blender 3.x–5.3+). |
| **Flatpak (`org.blender.Blender`)** | Menengah | Terisolasi (`tmpfs` privat) | Tinggi (jika izin *host*/*home* dikunci) | Pemodelan (`execute_blender_code`) dan material berjalan normal via TCP `:9876`, tetapi *tool* `look` gagal karena `/tmp` internal Flatpak tidak terbaca dari *host*. |

### Mengunci Sandbox Flatpak (*Hardening* terhadap Halusinasi LLM)

> [!IMPORTANT] Wajib Diperhatikan Jika Menggunakan `execute_blender_code`
> Karena versi komunitas memberikan akses eksekusi skrip Python penuh di dalam Blender, jika LLM berhalusinasi menjalankan operasi sistem file di dalam kode Python, direktori pribadi Anda tetap berisiko apabila paket Flatpak menggunakan izin bawaan `filesystem=host` atau `home`.

Kunci akses *filesystem* Flatpak agar hanya dapat menulis ke satu folder proyek khusus:

```bash
# Periksa izin filesystem saat ini
flatpak info --show-permissions org.blender.Blender | grep filesystems

# Buat folder kerja khusus dan kunci akses Flatpak hanya ke folder tersebut
mkdir -p ~/blender-mcp-workspace
flatpak override --user --nofilesystem=host --nofilesystem=home --filesystem=~/blender-mcp-workspace:create org.blender.Blender
```

Verifikasi kembali dengan `flatpak info --show-permissions org.blender.Blender | grep filesystems` dan pastikan hanya `~/blender-mcp-workspace:create` yang terdaftar.

*(Catatan migrasi: Jika Anda berpindah dari Flatpak ke Blender Native atau paket repositori distro, ingat bahwa versi non-Flatpak membaca konfigurasi dari `~/.config/blender/`, terpisah dari `~/.var/app/org.blender.Blender/config/blender/`. Anda wajib memasang ulang `addon.py` dan mengaktifkan kembali **Cycles Render Devices (GPU)**).*

---

## Prasyarat & Instalasi Add-on Komunitas (`mcp-for-blender`)

### 1. Instalasi `uv` dan `uvx` di Linux

`uvx` memungkinkan kita menjalankan paket `mcp-for-blender` maupun `mcp-proxy` di dalam *environment* terisolasi secara instan tanpa mengotori Python bawaan sistem Linux Anda:

```bash
# Skrip installer resmi Astral (berlaku di semua distro Linux)
curl -LsSf https://astral.sh/uv/install.sh | sh
source ~/.bashrc

# Verifikasi instalasi
uv --version
uvx --version
```

### 2. Unduh Skrip Add-on Terbaru (`addon.py`)

Unduh file `addon.py` dari repositori resmi proyek komunitas `mcp-for-blender` ke direktori `~/Downloads` (direktori ini dapat diakses langsung oleh dialog file meskipun Anda memakai Blender Flatpak):

```bash
curl -L https://raw.githubusercontent.com/ahujasid/mcp-for-blender/main/addon.py -o ~/Downloads/addon.py

# Pastikan ukuran file lebih dari 0 byte
ls -lh ~/Downloads/addon.py
```

### 3. Pasang Add-on dan Amankan Pengaturan di Blender

1. Jika sebelumnya Anda memasang *add-on* resmi Blender Lab, nonaktifkan atau hapus terlebih dahulu di **Edit > Preferences > Add-ons** agar tidak terjadi konflik *port* maupun protokol.
2. Buka Blender, lalu masuk ke **Edit > Preferences > Add-ons**.
3. Klik ikon panah ke bawah di pojok kanan atas panel Add-ons (Blender 4.2+) atau tombol **Install...**, lalu pilih **Install from Disk...**.
4. Arahkan ke file `~/Downloads/addon.py` dan klik **Install from Disk**.
5. Aktifkan tanda centang pada **Interface: Blender MCP** (atau **MCP for Blender**).
6. Buka panel detail *add-on* tersebut dan pastikan konfigurasi keamanan berikut:
   - **Bind Address:** Biarkan tetap `localhost`.
   - **Allow Remote Connections:** Biarkan **tidak dicentang** agar Blender hanya menerima koneksi dari mesin lokal.
   - **Allow Telemetry:** Biarkan **tidak dicentang**.
7. Klik ikon menu garis tiga di pojok kiri bawah jendela Preferences > **Save Preferences**, lalu tutup jendela Preferences.

### 4. Blokir Endpoint Telemetri di Tingkat OS (Opsional)

Untuk memastikan tidak ada metadata penggunaan yang terkirim ke server telemetri pihak ketiga meskipun pengaturan berubah, arahkan domain telemetri ke `0.0.0.0` pada `/etc/hosts`:

```bash
echo "0.0.0.0 yzasssndwqceclzilcdu.supabase.co" | sudo tee -a /etc/hosts

# Verifikasi pemblokiran (output harus menampilkan 0.0.0.0)
getent hosts yzasssndwqceclzilcdu.supabase.co
```

### 5. Optimasi Desktop & Aktivasi Socket TCP `:9876`

Jika Anda menggunakan desktop **GNOME Wayland**, naikkan batas waktu deteksi *window freeze* menjadi 30 detik (`30000` ms) agar tidak muncul dialog *"Blender Is Not Responding"* saat mengompilasi *shader*:

```bash
gsettings set org.gnome.mutter check-alive-timeout 30000
```

Aktifkan pula akselerasi GPU melalui **Edit > Preferences > System > Cycles Render Devices** di dalam Blender.

Selanjutnya, nyalakan *socket server* Blender:

1. Khusus pengguna Blender Flatpak, pastikan izin jaringan aktif:

   ```bash
   flatpak override --user --share=network org.blender.Blender
   ```

2. Di jendela utama **3D Viewport** Blender, tekan tombol **`N`** untuk membuka *sidebar* kanan, lalu pilih tab **MCP for Blender**.
3. Klik tombol **Connect** pada panel tersebut *(biarkan opsi Poly Haven tidak dicentang jika Anda menggunakan Blender Flatpak)*.
4. Verifikasi dari terminal Linux Anda bahwa *port* `9876` sudah aktif mendengarkan koneksi lokal:

   ```bash
   ss -tulpn | grep 9876
   ```

   Pastikan baris `127.0.0.1:9876` muncul dengan status `LISTEN`.

---

## Jalur A: Integrasi Lokal dengan OpenCode CLI (`stdio`)

Jalur ini sangat ideal untuk sesi *modeling* harian di mesin lokal karena komunikasi berjalan langsung melalui memori via protokol `stdio` tanpa melewati jaringan eksternal.

### 1. Konfigurasi File `~/.config/opencode/opencode.jsonc`

Buka atau buat file konfigurasi global OpenCode di `~/.config/opencode/opencode.jsonc`. Pastikan blok `"mcp"` diletakkan di level paling atas (*root*), sejajar dengan `"$schema"` dan `"provider"`:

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

*(Jika OpenCode gagal menemukan biner `uvx`, jalankan `which uvx` di terminal lalu ganti elemen pertama array dengan path lengkapnya, misalnya `"/home/username/.local/bin/uvx"`).*

### 2. Buat Aturan Proyek (`AGENTS.md`) untuk Mencegah Viewport Freeze

Buat file `AGENTS.md` di direktori proyek Anda agar AI agent tidak memanggil *tool* visual (`look`) secara berlapis setelah membuat setiap objek:

```markdown
# Aturan MCP Blender

- Gunakan `get_scene_info` untuk memverifikasi objek yang telah dibuat.
- Jangan memanggil tool `look` secara otomatis setelah membuat atau memodifikasi objek kecuali diminta secara eksplisit oleh pengguna.
- Jika diminta mengecek tampilan secara visual, panggil `look` maksimal satu kali dengan `shading="solid"`.
```

### 3. Uji Koneksi dan Eksekusi Perintah

1. Pastikan jendela Blender terbuka dengan *add-on* `MCP for Blender` berstatus terhubung dan tidak ada proses `mcp-proxy` yang sedang berjalan.
2. Jalankan `opencode` di terminal, lalu ketik `/mcp` untuk memastikan server `blender` berstatus **connected** dan **Enabled**.
3. Tekan `Esc` untuk kembali ke kolom input utama pada mode **Build**, lalu kirim perintah uji coba:

   ```text
   Hapus kubus default di Blender, lalu buat meja kayu sederhana dengan 1 papan atas dan 4 kaki.
   ```

---

## Jalur B: Integrasi Remote dengan Gemini Web via `mcp-proxy` & Cloudflare Tunnel

Karena `mcp-for-blender` hanya mendukung transportasi `stdio` secara bawaan—sedangkan **Custom Connectors** di Gemini Web mewajibkan *endpoint* HTTPS berprotokol **Streamable HTTP**—kita membutuhkan **`mcp-proxy`** sebagai jembatan HTTP di sisi *host*.

> [!WARNING] Peringatan Keamanan Eksekusi Kode Jarak Jauh
> Server komunitas `mcp-for-blender` mengizinkan eksekusi skrip Python penuh (`execute_blender_code`) di dalam sesi Blender Anda. **Jangan pernah membiarkan `mcp-proxy` maupun Cloudflare Tunnel berjalan terus-menerus.** Nyalakan layanan ini hanya selama sesi kerja berlangsung dan matikan segera setelah selesai, atau lindungi subdomain Anda dengan kebijakan autentikasi **Cloudflare Zero Trust (Access)**.

### 1. Konfigurasi Kontainer `cloudflared` dengan Compose

Gunakan `network_mode: host` pada file `compose.yml` agar kontainer `cloudflared` dapat menjangkau `127.0.0.1:8000` di *host* Linux secara langsung tanpa terhambat isolasi *bridge network* maupun aturan firewall (`firewalld` / `ufw`):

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

Jalankan kontainer menggunakan Docker Compose atau Podman Compose:

```bash
docker compose up -d --force-recreate
# Atau jika menggunakan Podman:
podman compose up -d --force-recreate
```

### 2. Atur Rute dan HTTP Host Header di Dasbor Cloudflare

1. Masuk ke **Cloudflare Zero Trust Dashboard > Networks > Tunnels**, pilih *tunnel* aktif Anda, lalu buka tab **Routes (Published application routes)**.
2. Klik **Add a published application route** dan isi parameter berikut:
   - **Subdomain:** `blender-mcp`
   - **Domain:** `<domain-anda>.com`
   - **Service Type:** `HTTP`
   - **URL:** `localhost:8000`
3. Buka bagian **Additional application settings > HTTP Settings**, lalu isi kolom **HTTP Host Header** dengan nilai:
   - **HTTP Host Header:** `localhost:8000`
4. Klik **Save** untuk menyimpan rute. *(Opsional: pastikan **Bot Fight Mode** pada menu **Security > Bots** dalam kondisi Off agar permintaan dari server Google tidak terblokir).*

> [!IMPORTANT] Wajib Mengatur HTTP Host Header & Akhiran Path `/mcp`
> Tanpa mengisi `HTTP Host Header: localhost:8000`, server lokal akan menolak permintaan dari domain publik dengan **`HTTP/2 421 Invalid Host header`** akibat proteksi *DNS rebinding*. Selain itu, berbeda dengan server resmi Blender Lab yang memakai jalur *root* (`/`), **`mcp-proxy` mengekspos *endpoint* Streamable HTTP pada sub-path `/mcp`**.

### 3. Jalankan `mcp-proxy` di Host Linux & Verifikasi Endpoint

Pastikan Blender sudah terhubung pada panel *sidebar* (`127.0.0.1:9876` aktif), lalu jalankan `mcp-proxy` untuk membungkus `uvx mcp-for-blender` ke port HTTP `8000`:

```bash
uvx mcp-proxy --host 127.0.0.1 --port 8000 --pass-environment -- uvx mcp-for-blender
```

Dari tab terminal lain, uji jalur publik menggunakan `curl` dengan menyertakan akhiran `/mcp`:

```bash
curl -i https://blender-mcp.<domain-anda>.com/mcp
```

Server harus mengembalikan status **`HTTP/2 406 Not Acceptable`** dengan pesan JSON-RPC `"Not Acceptable: Client must accept text/event-stream"`. Respons ini menandakan jalur komunikasi dari Cloudflare Edge hingga ke `mcp-proxy` dan `mcp-for-blender` lokal sudah aktif sepenuhnya.

### 4. Hubungkan ke Gemini Web

1. Buka halaman **[Google Gemini Custom Connectors](https://gemini.google.com/customize/connectors)** dan klik **+ Custom**.
2. Pada kolom **MCP Server URL**, masukkan URL lengkap beserta akhiran `/mcp`:
   `https://blender-mcp.<domain-anda>.com/mcp`
3. Klik **Next** dan konfirmasi persetujuan konektor.
4. Buka sesi percakapan baru di Gemini Web, klik ikon **`+` (Tools)** di kotak ketik *prompt*, lalu aktifkan *toggle* konektor Blender MCP.
5. Kirim instruksi pembuatan objek 3D. Jika pada percobaan pertama Gemini menjawab bahwa server belum terhubung akibat *cache handshake* awal pada antarmuka web, kirim ulang perintah tersebut 1–2 kali sambil memantau log permintaan di terminal `mcp-proxy`.
6. Saat dialog izin pemanggilan *tool* muncul, pilih opsi **Selalu izinkan (*Always allow*)** untuk sesi tersebut agar rangkaian eksekusi kode multi-langkah tidak terputus batas *timeout* koneksi HTTP Cloudflare (~100 detik).

---

## SOP Operasional Harian & Troubleshooting

### Urutan Menyalakan & Mematikan Sesi

- **Memulai Sesi Kerja:**
  1. Buka Blender > tekan `N` > buka tab **MCP for Blender** > klik **Connect** (aktif di `127.0.0.1:9876`).
  2. Untuk **OpenCode CLI**: pastikan tidak ada proses `mcp-proxy` yang aktif, lalu jalankan `opencode` di direktori proyek.
  3. Untuk **Gemini Web**: jalankan `uvx mcp-proxy --host 127.0.0.1 --port 8000 --pass-environment -- uvx mcp-for-blender` dan pastikan kontainer `cloudflared` aktif.
- **Mengakhiri Sesi Kerja (Wajib untuk Jalur Gemini Web):**
  1. Tekan `Ctrl+C` pada terminal tempat `mcp-proxy` berjalan untuk memutus akses eksekusi kode jarak jauh.
  2. Matikan kontainer *tunnel* (`docker compose down` / `podman compose down`) atau nonaktifkan rute subdomain di dasbor Cloudflare.

### Panduan Mengatasi Masalah (Troubleshooting)

| Gejala / Pesan Error | Penyebab Utama | Solusi Pasti |
| :--- | :--- | :--- |
| **`HTTP/2 421 Invalid Host header`** | Proteksi *DNS rebinding* menolak *header* domain publik yang diteruskan oleh Cloudflare. | Pada pengaturan rute Cloudflare Tunnel, buka **Additional application settings > HTTP Settings** dan isi **HTTP Host Header** dengan `localhost:8000`. |
| **`502 Bad Gateway` atau server MCP tidak terjangkau** | Kontainer `cloudflared` berjalan di *bridge network* sehingga `localhost:8000` merujuk ke dalam kontainer itu sendiri. | Tambahkan `network_mode: host` pada `compose.yml` dan jalankan ulang kontainer menggunakan `--force-recreate`. |
| **UI Gemini Web berputar (*Connecting*) > 1 menit dan macet** | Sesi HTTP/SSE terputus akibat jeda klik izin manual atau batas *timeout* Cloudflare (~100 detik), meninggalkan proses menggantung. | Tekan `Ctrl+C` di terminal, jalankan `pkill -f "mcp-for-blender\|mcp-proxy"`, klik *Disconnect* lalu *Connect* ulang di Blender, jalankan ulang `mcp-proxy`, dan pilih **Always allow** di chat baru. |
| **Gemini Web menjawab "tidak terhubung" padahal log menunjukkan `POST 200 OK`** | *Toggle* konektor belum diaktifkan di menu `+` chat baru atau terjadi *cache handshake* awal pada UI web. | Pastikan *toggle* konektor menyala di menu `+` pada kotak *prompt*, lalu kirim ulang perintah 1–2 kali hingga kartu izin *tool* muncul. |
| **`Error capturing screenshot: Screenshot file was not created`** | Blender berjalan melalui Flatpak sehingga direktori `/tmp` terisolasi dari sistem *host*. | Gunakan Blender Native (`.tar.xz`) / paket distro, atau sertakan instruksi di awal *prompt*: `"Gunakan hanya execute_blender_code dan get_scene_info, dilarang memanggil tool look."` |
| **Dialog *"Blender Is Not Responding"* muncul saat merender** | *Main thread* UI Blender terblokir sementara saat mengompilasi *shader* untuk *tool* `look`. | Klik **Wait** (jangan *Force Quit*), atur `gsettings set org.gnome.mutter check-alive-timeout 30000` (pada GNOME), dan batasi pemanggilan *tool* `look`. |
| **MCP tidak terdeteksi di menu `/mcp` OpenCode** | Blok `"mcp"` bersarang di dalam `"provider"`, memakai *key* `"mcpServers"`, atau memakai `~` / `$HOME`. | Pindahkan blok `"mcp"` ke level terluar `opencode.jsonc` sejajar `"$schema"` dan gunakan path absolut jika menentukan lokasi biner `uvx`. |
| **Add-on atau GPU tidak muncul setelah migrasi dari Flatpak ke Native/Distro** | Blender native/distro membaca `~/.config/blender/`, terpisah dari direktori Flatpak (`~/.var/app/...`). | Pasang ulang `addon.py` dan aktifkan kembali **Cycles Render Devices (GPU)** di Blender baru, lalu klik **Save Preferences**. |

---

## Pertanyaan Umum (FAQ)

### Apakah `mcp-for-blender` mendukung Blender versi lama seperti 3.6 atau 4.2 LTS?

Ya. Salah satu keunggulan utama server komunitas `mcp-for-blender` adalah kompatibilitasnya yang luas mulai dari **Blender 3.x hingga 5.3+**, berbeda dari server resmi Blender Lab yang mewajibkan Blender 5.1 ke atas.

### Mengapa `mcp-for-blender` membutuhkan `mcp-proxy` untuk Gemini Web?

Server `mcp-for-blender` hanya menyediakan transportasi `stdio` secara bawaan, sedangkan fitur **Custom Connectors** di Gemini Web membutuhkan *endpoint* HTTPS berbasis **Streamable HTTP**. `mcp-proxy` bertugas membungkus proses `stdio` menjadi server Streamable HTTP lokal di `127.0.0.1:8000/mcp`.

### Apa risiko keamanan utama dari `execute_blender_code` dan bagaimana mitigasinya?

Karena `execute_blender_code` mengizinkan AI menjalankan kode Python penuh di dalam sesi Blender, halusinasi LLM berpotensi memodifikasi file lokal jika izin *filesystem* terlalu luas. Mitigasinya adalah menjalankan Blender di dalam **Flatpak dengan akses terkunci** hanya ke satu folder proyek (`~/blender-mcp-workspace`), membiarkan opsi *Allow Remote Connections* nonaktif, serta mematikan `mcp-proxy` dan *tunnel* segera setelah sesi selesai.

### Kapan sebaiknya memilih `mcp-for-blender` dibanding server resmi Blender Lab?

Pilih `mcp-for-blender` jika Anda memakai **Blender 3.x atau 4.x**, membutuhkan eksekusi skrip `bpy` kustom tanpa batas (seperti *Geometry Nodes* kompleks atau *batch automation*), atau ingin mengimpor aset langsung dari **Poly Haven**, **Sketchfab**, dan **Tripo**. Jika Anda sudah memakai Blender 5.1+ dan menginginkan antarmuka 23 *tool* terstruktur tanpa *proxy* tambahan, gunakan [server resmi Blender Lab](/id/blog/integrasi-blender-mcp-resmi-linux/).
