---
title: "Integrasi Blender MCP Resmi di Linux: OpenCode, Antigravity & Gemini"
seoTitle: "Blender MCP Resmi Linux: OpenCode, Antigravity & Gemini"
description: "Panduan integrasi Blender MCP resmi (Blender Lab) di Linux untuk OpenCode CLI, Antigravity CLI (stdio), dan Gemini Web via Streamable HTTP serta Cloudflare Tunnel."
pubDate: 2026-12-05
updatedDate: 2026-12-27
lang: "id"
tags: ["mcp", "blender", "3d", "ai-agents", "gemini", "opencode", "antigravity-cli", "cloudflare-tunnel", "linux"]
series: "Blender MCP di Linux"
seriesGroup: "Official (Blender Lab)"
seriesOrder: 1
draft: false
---

Menghubungkan perangkat lunak 3D seperti Blender ke agen AI melalui **Model Context Protocol (MCP)** membuka alur kerja baru untuk *prototyping* adegan 3D, pengaturan material, hingga diagnostik performa secara percakapan. Di ekosistem Blender saat ini, terdapat dua pendekatan utama: implementasi komunitas (`mcp-for-blender`, dibahas pada [panduan integrasi Blender MCP komunitas di Linux](/id/blog/integrasi-blender-mcp-komunitas-linux/)), serta server eksperimental resmi dari tim pengembang Blender sendiri, yaitu **[Blender Lab `blender_mcp`](https://projects.blender.org/lab/blender_mcp)**.

Artikel pertama dalam seri **Blender MCP di Linux** ini berfokus secara khusus pada **versi resmi Blender Lab (`blender_mcp`)** dan berlaku universal di seluruh distribusi Linux (Ubuntu/Debian, Fedora, Arch, openSUSE, maupun Linux Mint). Dibandingkan versi komunitas, `blender_mcp` resmi dirancang untuk **Blender 5.1 ke atas** dengan tiga keunggulan arsitektural utama:

1. **26 *Tools* Terstruktur + Eksekusi Python Terintegrasi:** Server resmi terbaru menyediakan 26 *tool* khusus yang mencakup inspeksi hierarki *scene* & objek (`get_objects_summary`, `get_object_detail_summary`), audit file `.blend` (*missing files*, *linked libraries*, *datablocks*), pencarian dokumentasi Python API & manual Blender bawaan, navigasi UI, tangkapan layar *viewport*/*window*, hingga eksekusi skrip Python (`execute_blender_code` dan `execute_blender_code_for_cli`).
2. **Dukungan *Native Streamable HTTP* Bawaan:** Server `blender-mcp` menyertakan flag `--transport http` secara bawaan, sehingga dapat langsung dihubungkan ke **Gemini Web (Custom Connectors)** melalui Cloudflare Tunnel tanpa memerlukan jembatan `mcp-proxy` tambahan (pola *tunnel* serupa juga dapat dipakai untuk [menghubungkan Gemini Web ke codebase lokal via Serena MCP](/id/blog/menghubungkan-gemini-web-ke-codebase-lokal-serena-mcp/)).
3. **Fleksibilitas Multi-Client (Lokal & Remote):** Satu instalasi *add-on* di dalam Blender dapat melayani berbagai klien CLI berlatensi rendah di terminal (**OpenCode CLI** maupun **Antigravity CLI** via `stdio`) sekaligus sesi jarak jauh berbasis browser (**Gemini Web** via HTTPS).

---

## Arsitektur Sistem

Integrasi bekerja dengan menjalankan *socket server* lokal di dalam sesi Blender aktif yang menerima instruksi dari proses server MCP Python eksternal. Anda dapat memilih salah satu dari dua jalur komunikasi berikut sesuai kebutuhan:

```mermaid
flowchart TD
    subgraph LocalClient["Jalur A: Lokal (CLI via stdio)"]
        OC["OpenCode CLI"]
        AGY["Antigravity CLI (agy)"]
    end

    subgraph RemoteClient["Jalur B: Remote (Gemini Web)"]
        GW["Gemini Web<br/>(Custom Connectors)"]
        CF["Cloudflare Edge<br/>(HTTPS Root Path /)"]
        CFD["cloudflared (Container)<br/>(network_mode: host)"]
    end

    subgraph Host["Mesin Lokal Linux"]
        MCP_STDIO["blender-mcp<br/>(--transport stdio)"]
        MCP_HTTP["blender-mcp<br/>(--transport http :8000)"]
        BLD["Blender 5.1+<br/>(Official Add-on Socket)"]
    end

    OC -->|"stdio"| MCP_STDIO
    AGY -->|"stdio"| MCP_STDIO
    MCP_STDIO -->|"Local Socket"| BLD

    GW -->|"HTTPS POST / SSE (/)"| CF
    CF -->|"Encrypted Tunnel"| CFD
    CFD -->|"HTTP -> localhost:8000"| MCP_HTTP
    MCP_HTTP -->|"Local Socket"| BLD
```

> [!WARNING] Batas Satu Koneksi Klien Aktif
> *Socket* di dalam *add-on* Blender hanya menerima **satu koneksi klien aktif dalam satu waktu**. Jika Anda sebelumnya menjalankan server HTTP untuk Gemini Web (atau membuka sesi CLI lain), hentikan proses tersebut terlebih dahulu sebelum menghubungkan OpenCode CLI maupun Antigravity CLI—begitu pula sebaliknya.

---

## Memilih Metode Instalasi Blender di Linux

Sebelum memasang *add-on*, pastikan paket Blender yang terpasang di sistem Linux Anda sudah sesuai. Selain syarat versi **minimal Blender 5.1**, metode pengemasan aplikasi memengaruhi akses ke direktori `/tmp` untuk pengambilan tangkapan layar *viewport* (*tool* `look`) serta isolasi keamanan sistem:

| Metode Instalasi Blender | Kestabilan MCP | Akses Folder `/tmp` (*Tool* `look`) | Tingkat Isolasi Keamanan | Catatan Teknis |
| :--- | :--- | :--- | :--- | :--- |
| **Native Binary (`.tar.xz` dari blender.org)** | Sangat Tinggi *(Direkomendasikan)* | Berbagi `/tmp` langsung dengan *host* | Rendah (hak akses penuh *user*) | Mendukung rilis Blender terbaru (5.1+) di semua distro Linux; seluruh *tool* termasuk render dan *screenshot viewport* berjalan normal tanpa hambatan *sandbox*. |
| **Paket Repositori Distro (`apt` / `dnf` / `pacman`)** | Tinggi | Berbagi `/tmp` langsung dengan *host* | Rendah (hak akses penuh *user*) | Mudah dikelola via manajer paket bawaan distro. Pastikan mengecek `blender --version` minimal `5.1` sebelum memakai *add-on* resmi Blender Lab. |
| **Flatpak (`org.blender.Blender`)** | Menengah | Terisolasi (`tmpfs` privat) | Tinggi (jika izin *host*/*home* dikunci) | Manipulasi *scene* dan material berjalan normal via *socket*, tetapi *tool* `look` (*screenshot viewport*) akan gagal karena `/tmp` internal Flatpak tidak terbaca dari *host*. |

### Catatan Keamanan Sandbox Flatpak vs. Migrasi ke Paket Native / Distro

1. **Mengunci Sandbox Flatpak (*Hardening*):**
   Secara bawaan, paket Flathub `org.blender.Blender` sering membawa izin `filesystem=host` atau `home`. Untuk membatasi akses file hanya ke satu folder proyek khusus:

   ```bash
   flatpak info --show-permissions org.blender.Blender | grep filesystems
   mkdir -p ~/blender-mcp-workspace
   flatpak override --user --nofilesystem=host --nofilesystem=home --filesystem=~/blender-mcp-workspace:create org.blender.Blender
   ```

   Verifikasi kembali dengan `flatpak info --show-permissions org.blender.Blender | grep filesystems` dan pastikan hanya `~/blender-mcp-workspace:create` yang terdaftar.

2. **Checklist Migrasi dari Flatpak ke Blender Native / Repositori Distro:**
   - **Verifikasi Versi:** Jalankan `blender --version` setelah instalasi. Jika repositori distro Anda masih menyediakan versi di bawah `5.1`, gunakan arsip Native `.tar.xz` langsung dari situs resmi [blender.org](https://www.blender.org/download/).
   - **Pasang Ulang Add-on & Konfigurasi Sistem/GPU:** Flatpak menyimpan konfigurasi di `~/.var/app/org.blender.Blender/config/blender/`, sedangkan Blender native/distro membaca `~/.config/blender/`. Anda wajib memasang ulang *add-on* Blender Lab, mengaktifkan kembali **Allow Online Access** (**System > Network**), serta **Cycles Render Devices (GPU)**.
   - **Akses Screenshot (`/tmp`) Otomatis Aktif:** Tanpa isolasi *sandbox*, *tool* `look` langsung dapat membaca hasil tangkapan layar *viewport* di `/tmp`.
   - **Hapus Paket Flatpak Lama:** Jalankan `flatpak uninstall org.blender.Blender` agar *app launcher* tidak membuka versi lama secara tidak sengaja.

---

## Prasyarat & Instalasi Official Blender Lab MCP (`blender_mcp`)

### 1. Instalasi `uv` di Linux

`uv` mengelola *virtual environment* (`.venv`) terisolasi per proyek Python tanpa mengotori paket Python bawaan sistem Linux Anda:

```bash
# Skrip installer resmi Astral (berlaku di semua distro Linux)
curl -LsSf https://astral.sh/uv/install.sh | sh
source ~/.bashrc

# Verifikasi instalasi
uv --version
```

*(Pengguna Arch Linux atau Fedora juga dapat memasangnya langsung lewat repositori resmi seperti `sudo pacman -S uv` atau `sudo dnf install uv`).*

### 2. Memasang Add-on Resmi ke Blender 5.1+

> [!NOTE] Abaikan Komponen Tambahan di Halaman Demo
> Anda **tidak perlu** menginstal antarmuka web `llama.cpp` yang ditampilkan pada halaman demonstrasi Blender Lab karena `blender_mcp` mengikuti standar protokol MCP terbuka dan kompatibel langsung dengan OpenCode CLI, Antigravity CLI, maupun Gemini Web. Abaikan pula paket unduhan `.mcpb` (*MCP Bundle*) karena kita akan menjalankan server langsung dari *source code* resmi menggunakan `uv`.

1. Pastikan tidak ada *add-on* MCP lain yang aktif di **Edit > Preferences > Add-ons** agar tidak terjadi konflik *socket*.
2. Buka halaman resmi **[Blender Lab MCP Server](https://www.blender.org/lab/mcp-server/)**.
3. Tarik dan lepas (*Drag and Drop*) tombol instalasi *add-on* dari browser ke jendela Blender **sebanyak dua kali** (pertama untuk mendaftarkan repositori ekstensi Blender Lab, kedua untuk memasang *add-on*), atau unduh arsip ekstensi lalu *drag and drop* langsung ke jendela Blender / pasang lewat **Edit > Preferences > Add-ons > Install from Disk**.
4. Buka **Edit > Preferences > System > Network** dan centang **Allow Online Access**. Meskipun *socket* MCP hanya berjalan secara lokal, Blender mewajibkan opsi ini aktif sebelum server *add-on* dapat dinyalakan—tanpa langkah ini, Blender akan menampilkan pesan *"Online access must be enabled in the system preferences"* saat Anda mencoba memulai MCP.
5. Pastikan *add-on* resmi dalam kondisi tercentang aktif di **Add-ons**, lalu klik ikon menu kiri bawah jendela Preferences > **Save Preferences**.

### 3. Clone Source Code Server Resmi & Bangun Environment `uv`

Unduh repositori resmi Blender Lab ke direktori kerja Anda:

```bash
mkdir -p ~/Documents/GitHub
cd ~/Documents/GitHub
git clone https://projects.blender.org/lab/blender_mcp.git
```

> [!IMPORTANT] Subfolder Proyek Python Berada di `blender_mcp/mcp`
> File `pyproject.toml` dan definisi *entrypoint* `blender-mcp` terletak di dalam subfolder **`mcp/`** (`blender_mcp/mcp`), bukan di direktori induk repositori. Selalu arahkan parameter `--directory` ke subfolder tersebut.

Inisialisasi *virtual environment* dan uji parameter CLI server (ganti `username` dengan nama *user* Linux Anda):

```bash
uv --directory /home/username/Documents/GitHub/blender_mcp/mcp run blender-mcp --help
```

Output terminal akan menampilkan opsi `--transport {stdio,http}`, `--host HOST` (*default*: `127.0.0.1`), dan `--port PORT` (*default*: `8000`).

### 4. Optimasi Desktop & Aktivasi Socket Server Blender

Jika Anda menggunakan lingkungan desktop **GNOME Wayland**, secara bawaan sistem akan memunculkan dialog *"Blender Is Not Responding"* apabila *main thread* Blender berhenti merespons selama 5 detik saat mengompilasi *shader* atau merender pratinjau. Naikkan batas waktu deteksi tersebut menjadi 30 detik (`30000` ms):

```bash
gsettings set org.gnome.mutter check-alive-timeout 30000
```

Disarankan pula untuk mengaktifkan akselerasi perangkat keras GPU melalui **Edit > Preferences > System > Cycles Render Devices** di dalam Blender.

Selanjutnya, aktifkan *socket server* di Blender:

1. Pastikan opsi **Allow Online Access** sudah aktif di **Edit > Preferences > System > Network** (jika belum dicentang, Blender akan menolak menyalakan server dengan pesan *"Online access must be enabled in the system preferences"*).
2. Khusus pengguna Blender versi Flatpak, pastikan izin jaringan aktif:

   ```bash
   flatpak override --user --share=network org.blender.Blender
   ```

3. Di jendela utama **3D Viewport** Blender, tekan tombol **`N`** untuk membuka *sidebar* kanan, lalu pilih tab *add-on* resmi **Blender Lab**.
4. Klik tombol **Start** / **Connect** untuk mengaktifkan server pada panel *sidebar* tersebut.

---

## Jalur A: Integrasi Lokal via `stdio` (OpenCode CLI & Antigravity CLI)

Jalur ini direkomendasikan untuk penggunaan harian di mesin lokal karena komunikasi berjalan langsung melalui memori via protokol `stdio` dengan latensi minimal. Anda dapat memilih salah satu klien CLI di bawah ini sesuai alur kerja Anda.

### Opsi A1: OpenCode CLI

#### 1. Konfigurasi File `~/.config/opencode/opencode.jsonc`

Buka atau buat file konfigurasi global OpenCode di `~/.config/opencode/opencode.jsonc`. Pastikan blok `"mcp"` berada di level terluar (*root*), sejajar dengan `"$schema"` dan `"provider"`, serta gunakan *path* absolut tanpa karakter tilde (`~`) maupun variabel `$HOME`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "blender": {
      "type": "local",
      "command": [
        "uv",
        "--directory",
        "/home/username/Documents/GitHub/blender_mcp/mcp",
        "run",
        "blender-mcp"
      ],
      "enabled": true
    }
  }
}
```

*(Ganti `username` dengan nama user Linux Anda. Jika OpenCode tidak menemukan biner `uv`, jalankan `which uv` di terminal dan gunakan path lengkapnya seperti `"/home/username/.local/bin/uv"`).*

#### 2. Buat Aturan Proyek (`AGENTS.md`) untuk Mencegah Viewport Freeze

Buat file `AGENTS.md` di direktori proyek Anda agar agen AI tidak memanggil *tool* tangkapan layar *viewport* secara berulang setelah membuat atau memodifikasi setiap objek:

```markdown
# Aturan MCP Blender

- Gunakan `get_objects_summary` (atau `get_scene_info` pada build lama) untuk memverifikasi objek yang telah dibuat.
- Jangan memanggil tool screenshot viewport secara otomatis setelah membuat atau memodifikasi objek kecuali diminta secara eksplisit oleh pengguna.
- Jika diminta mengecek tampilan secara visual, ambil screenshot viewport maksimal satu kali.
```

#### 3. Uji Koneksi dan Eksekusi Perintah

1. Pastikan jendela Blender terbuka dengan *add-on* resmi dalam status terhubung dan tidak ada proses server HTTP Gemini Web yang sedang berjalan.
2. Jalankan `opencode` di terminal, lalu ketik perintah `/mcp` untuk memastikan server `blender` berstatus **connected** dan **Enabled**.
3. Tekan tombol `Esc` untuk kembali ke kolom input utama pada mode **Build**, lalu kirim perintah uji coba:

   ```text
   Hapus kubus default di Blender, lalu buat meja kayu sederhana dengan 1 papan atas dan 4 kaki.
   ```

---

### Opsi A2: Antigravity CLI (`agy`)

**Antigravity CLI (`agy`)** menyediakan perintah manajemen MCP bawaan (`agy mcp add`) sekaligus *lazy loading* skema *tool*, sehingga penambahan 26 *tool* Blender tidak langsung membebani konteks *prompt* awal.

> [!IMPORTANT] Waspadai Jebakan `uvx blender-mcp` (Versi Komunitas)
> Server resmi Blender Lab **tidak dipublikasikan di PyPI**. Menjalankan `agy mcp add blender -- uvx blender-mcp` akan mengunduh paket komunitas pihak ketiga (`ahujasid/mcp-for-blender`), bukan server resmi Blender Lab. Jika Anda telanjur menambahkannya, hapus terlebih dahulu dengan `agy mcp remove blender`.

#### 1. Daftarkan Server Resmi Blender Lab ke Antigravity CLI

Semua *flag* CLI (`-t`, `-e`, `-H`) wajib diletakkan **sebelum** nama server, dan gunakan pemisah `--` agar argumen yang diawali tanda hubung (`-`) diteruskan langsung ke perintah server `stdio`. Pilih salah satu metode registrasi berikut:

* **Metode 1 — Menggunakan repositori hasil `git clone` (mudah diperbarui via `git pull`):**

  ```bash
  agy mcp add blender -- uv --directory "/home/username/Documents/GitHub/blender_mcp/mcp" run blender-mcp
  ```

* **Metode 2 — Instalasi sebagai *executable* terisolasi lewat `uv tool install`:**

  ```bash
  uv tool install "git+https://projects.blender.org/lab/blender_mcp.git#subdirectory=mcp"
  agy mcp add blender -- blender-mcp
  ```

  *(Pastikan direktori bin `uv`, umumnya `~/.local/bin`, sudah terdaftar di `$PATH` agar perintah `blender-mcp` terbaca).*

Secara bawaan, perintah `agy mcp add` menulis konfigurasi global ke `~/.gemini/config/mcp_config.json`. Jika Anda ingin membatasi server hanya pada satu proyek tertentu, Anda juga dapat menulisnya secara manual di `.agents/mcp_config.json` pada direktori proyek tersebut:

```json
{
  "mcpServers": {
    "blender": {
      "command": "blender-mcp",
      "args": []
    }
  }
}
```

Verifikasi pendaftaran dari shell dengan `agy mcp list` (tersedia juga `agy mcp enable blender`, `agy mcp disable blender`, dan `agy mcp remove blender`).

#### 2. Verifikasi di Sesi Interaktif & Navigasi `/mcp`

1. Pastikan jendela Blender terbuka dan *add-on* MCP resmi sudah dalam kondisi berjalan (default `localhost` port `9876`).
2. Jalankan `agy` di terminal, lalu ketik `/mcp`.
3. Pastikan entri **`✓ blender`** tampil dengan tanda centang hijau beserta daftar *tool*-nya (`execute_blender_code`, `get_objects_summary`, `get_screenshot_of_area_as_image`, dll.).
4. Tekan tombol **`Esc`** untuk keluar dari panel daftar server MCP dan kembali ke kolom input chat utama.

*(Catatan: jika muncul peringatan `Sign-in update needed` di terminal, jalankan `/logout` lalu selesaikan login ulang di browser agar pemanggilan agen tidak gagal).*

#### 3. Teknik *Prompting* Tanpa Tag (`@blender`) & Mencegah *Working-Directory Bias*

Anda **tidak perlu** mengetik tag seperti `@blender` atau `/blender` (tanda `/` khusus untuk perintah internal CLI seperti `/mcp` dan `/logout`). Antigravity CLI memilih *tool* MCP berdasarkan konteks niat (*intent routing*) dan direktori kerja aktif.

Namun, perhatikan **working-directory bias**: apabila Anda menjalankan `agy` dari dalam repositori proyek web (misalnya folder blog atau aplikasi frontend) lalu mengetik *"buatkan meja"*, agen coding berisiko mengartikannya sebagai komponen HTML `<table>` dan membuat file lokal di proyek Anda. Terapkan tiga langkah berikut agar instruksi selalu tepat sasaran:

1. **Jalankan dari folder kerja terisolasi:**

   ```bash
   mkdir -p ~/blender-work && cd ~/blender-work && agy
   ```

2. **Sebutkan konteks Blender secara eksplisit** di awal *prompt*, dan tambahkan dimensi serta verifikasi *screenshot* agar hasil proporsional:

   ```text
   Di scene Blender yang sedang terbuka (gunakan MCP blender), hapus Cube bawaan lalu buat meja kayu minimalis ukuran 120x60x75 cm dengan tebal papan 3 cm (bevel halus), 4 kaki silinder sedikit miring keluar, dan material kayu cokelat hangat. Jangan buat file apa pun di direktori lokal. Setelah selesai, ambil screenshot 3D Viewport untuk mengecek proporsinya.
   ```

3. **Gunakan dialog izin sebagai pengaman:** Saat konfirmasi muncul, periksa nama *tool* yang dipanggil. Jika yang muncul adalah *tool* penulis file lokal alih-alih *tool* `blender`, pilih tolak (*Reject*) lalu perjelas *prompt*.

#### 4. Manajemen Izin *Tool* & Mode Otomatis Per-Sesi

Secara bawaan, Antigravity CLI beroperasi pada mode *Ask* (meminta persetujuan sebelum mengeksekusi *tool*). Untuk proses pembuatan aset 3D yang panjang agar bisa ditinggal tanpa menunggu di depan layar, tersedia tiga opsi dengan tingkat kontrol berbeda:

| Metode Persetujuan | Cakupan Izin | Tingkat Risiko | Kapan Dipakai |
| :--- | :--- | :--- | :--- |
| **Pilih *Always allow* di dialog konfirmasi** | Per *tool* yang muncul (biasanya 2–3 *tool* inti Blender) | Rendah–Sedang | Paling praktis untuk sesi interaktif biasa tanpa mengubah konfigurasi |
| **Aturan policy `mcp(blender/*)`** | Semua *tool* milik server `blender` saja (edit file & shell lokal tetap *Ask*) | Sedang | Penggunaan rutin Blender MCP dengan batas izin terisolasi |
| **Flag per-sesi `agy --dangerously-skip-permissions`** | Seluruh *tool* tanpa konfirmasi **khusus satu sesi tersebut saja** | Tinggi | Proses generate panjang tanpa pengawasan di folder kerja kosong |

Karena `--dangerously-skip-permissions` bersifat **ephemeral per-sesi** (sesi `agy` berikutnya tanpa flag tersebut otomatis kembali ke mode *Ask* normal), Anda dapat membuat *alias* khusus di `~/.bashrc` atau `~/.zshrc` yang selalu mengarahkan sesi otomatis ke direktori terisolasi:

```bash
alias agy-blender='mkdir -p ~/blender-work && cd ~/blender-work && agy --dangerously-skip-permissions'
```

*(Untuk pengaturan sementara tingkat lanjutan yang tidak disimpan ke konfigurasi global, `agy` juga menyediakan flag `--settings` untuk menyuntikkan objek JSON konfigurasi khusus satu sesi).*

> [!WARNING] Risiko Eksekusi Python Tanpa Pengawasan (`execute_blender_code`)
> Tool `execute_blender_code` pada Blender MCP resmi menjalankan kode Python secara penuh di dalam proses Blender (termasuk akses ke modul sistem seperti `os` dan `subprocess`). Selalu buat salinan *backup* file `.blend` sebelum meninggalkan sesi dalam mode otomatis, dan hindari menjalankan `--dangerously-skip-permissions` di dalam direktori proyek penting.

---

## Jalur B: Integrasi Remote dengan Gemini Web via Cloudflare Tunnel (Native HTTP)

Fitur **Custom Connectors** di Gemini Web hanya menerima *endpoint* publik berprotokol HTTPS yang mendukung spesifikasi **Streamable HTTP**. Karena `blender_mcp` resmi sudah mendukung `--transport http` secara bawaan, kita tidak perlu menjalankan `mcp-proxy`.

> [!WARNING] Peringatan Keamanan Sesi Publik
> Server MCP memiliki akses kontrol langsung ke sesi Blender aktif Anda. Jangan pernah membiarkan server HTTP maupun *tunnel* menyala secara permanen. Jalankan layanan ini hanya saat sesi kerja berlangsung dan matikan segera setelah selesai, atau lindungi subdomain Anda menggunakan kebijakan autentikasi **Cloudflare Zero Trust (Access)**.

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

> [!IMPORTANT] Wajib Mengatur HTTP Host Header & Path Root (`/`)
> Tanpa mengisi `HTTP Host Header: localhost:8000`, server MCP akan menolak permintaan dari domain publik dengan **`HTTP/2 421 Invalid Host header`** akibat proteksi *DNS rebinding*. Selain itu, berbeda dari server komunitas yang memakai akhiran `/mcp`, **server resmi Blender Lab melayani permintaan HTTP langsung di jalur root (`/`)**.

### 3. Jalankan Server Native HTTP & Verifikasi Endpoint

Pastikan *add-on* di Blender sudah terhubung pada panel *sidebar*, lalu jalankan server dalam mode HTTP di terminal Linux Anda (ganti `username` dengan nama *user* Anda):

```bash
uv --directory /home/username/Documents/GitHub/blender_mcp/mcp run blender-mcp --transport http --host 127.0.0.1 --port 8000
```

Dari tab terminal lain, uji jalur publik langsung ke *root* (tanpa `/mcp`):

```bash
curl -i https://blender-mcp.<domain-anda>.com
```

Server harus mengembalikan status **`HTTP/2 406 Not Acceptable`** dengan pesan JSON-RPC `"Not Acceptable: Client must accept text/event-stream"`. Respons ini memastikan jalur jaringan dari internet hingga ke proses `blender-mcp` lokal sudah tembus sepenuhnya.

### 4. Hubungkan ke Gemini Web

1. Buka halaman **[Google Gemini Custom Connectors](https://gemini.google.com/customize/connectors)** dan klik **+ Custom**.
2. Pada kolom **MCP Server URL**, masukkan URL *root* tanpa akhiran `/mcp`:
   `https://blender-mcp.<domain-anda>.com`
3. Klik **Next** dan konfirmasi persetujuan konektor.
4. Buka sesi percakapan baru di Gemini Web, klik ikon **`+` (Tools)** di kotak *prompt*, lalu aktifkan *toggle* konektor Blender MCP.
5. Kirim instruksi pembuatan objek 3D. Jika pada percobaan pertama Gemini menjawab bahwa server belum terhubung akibat *cache handshake* awal pada UI web, kirim ulang perintah tersebut 1–2 kali sambil memantau log `POST / HTTP/1.1 200 OK` di terminal.
6. Saat kartu izin pemanggilan *tool* muncul, pilih **Selalu izinkan (*Always allow*)** untuk sesi tersebut agar rangkaian pemanggilan multi-langkah tidak terputus batas *timeout* HTTP Cloudflare (~100 detik).

---

## SOP Operasional Harian & Troubleshooting

### Urutan Menyalakan & Mematikan Sesi

- **Memulai Sesi Kerja:**
  1. Buka Blender > tekan `N` > buka tab *add-on* resmi Blender Lab > aktifkan koneksi *socket*.
  2. Untuk **OpenCode CLI** atau **Antigravity CLI**: pastikan tidak ada proses HTTP Gemini Web maupun klien CLI lain yang aktif, lalu jalankan `opencode` atau `agy` (disarankan dari folder kerja terisolasi seperti `~/blender-work`).
  3. Untuk **Gemini Web**: jalankan perintah `blender-mcp --transport http --host 127.0.0.1 --port 8000` dan pastikan kontainer `cloudflared` aktif.
- **Mengakhiri Sesi Kerja (Wajib untuk Jalur Gemini Web):**
  1. Tekan `Ctrl+C` pada terminal tempat server HTTP berjalan.
  2. Matikan kontainer *tunnel* (`docker compose down` / `podman compose down`) atau nonaktifkan rute subdomain di dasbor Cloudflare.

### Panduan Mengatasi Masalah (Troubleshooting)

| Gejala / Pesan Error | Penyebab Utama | Solusi Pasti |
| :--- | :--- | :--- |
| **`Online access must be enabled in the system preferences`** saat menyalakan server MCP di Blender | Pengaturan keamanan *offline-first* Blender masih memblokir akses jaringan ekstensi (atau Blender dijalankan dengan flag `--offline-mode`). | Buka **Edit > Preferences > System > Network**, centang **Allow Online Access**, klik **Save Preferences**, lalu nyalakan ulang server MCP (pastikan Blender tidak dibuka dengan `--offline-mode`). |
| **`error: Failed to spawn: blender-mcp` (`os error 2`)** | Parameter `--directory` pada `uv` diarahkan ke folder induk `blender_mcp`, bukan subfolder `blender_mcp/mcp`. | Arahkan `--directory` ke *path* lengkap subfolder `mcp` (contoh: `/home/username/Documents/GitHub/blender_mcp/mcp`) tempat `pyproject.toml` berada. |
| **`HTTP/2 404 Not Found` saat mengakses `/mcp`** | Server resmi Blender Lab melayani Streamable HTTP di jalur *root* (`/`), bukan di sub-path `/mcp`. | Hapus akhiran `/mcp` pada `curl` maupun di Custom Connectors Gemini Web (gunakan `https://blender-mcp.<domain-anda>.com`). |
| **`HTTP/2 421 Invalid Host header`** | Proteksi *DNS rebinding* pada server HTTP menolak *header* domain publik dari Cloudflare. | Pada pengaturan rute Cloudflare Tunnel, buka **Additional application settings > HTTP Settings** dan isi **HTTP Host Header** dengan `localhost:8000`. |
| **`502 Bad Gateway` atau server tidak terjangkau** | Kontainer `cloudflared` berjalan di *bridge network* sehingga `localhost:8000` merujuk ke dalam kontainer itu sendiri. | Tambahkan `network_mode: host` pada `compose.yml` dan jalankan ulang kontainer dengan `--force-recreate`. |
| **UI Gemini Web berputar (*Connecting*) > 1 menit lalu macet** | Sesi HTTP/SSE terputus akibat jeda klik izin manual atau batas *timeout* Cloudflare (~100 detik). | Tekan `Ctrl+C` di terminal, jalankan `pkill -f blender-mcp`, klik *Disconnect* lalu *Connect* ulang di Blender, jalankan ulang server, dan pilih **Always allow** di chat baru. |
| **Gemini Web menjawab "tidak terhubung" padahal log menunjukkan `POST 200 OK`** | *Toggle* konektor belum diaktifkan di menu `+` chat baru atau terjadi *cache handshake* awal. | Pastikan *toggle* konektor menyala di menu `+` pada kotak *prompt*, lalu kirim ulang perintah 1–2 kali hingga kartu izin *tool* muncul. |
| **`Error capturing screenshot: Screenshot file was not created`** | Blender berjalan di dalam Flatpak sehingga direktori `/tmp` terisolasi dari sistem *host*. | Gunakan Blender versi Native (`.tar.xz`) atau paket distro (`5.1+`), atau instruksikan agen untuk hanya memakai `get_scene_info` tanpa memanggil `look`. |
| **Dialog *"Blender Is Not Responding"* saat merender pratinjau** | *Main thread* UI Blender terblokir sementara saat mengompilasi *shader* untuk *tool* `look`. | Klik **Wait** (jangan *Force Quit*), atur `gsettings set org.gnome.mutter check-alive-timeout 30000` (pada GNOME), dan batasi pemanggilan *tool* `look`. |
| **MCP tidak muncul di menu `/mcp` OpenCode** | Blok `"mcp"` bersarang di dalam `"provider"`, memakai *key* `"mcpServers"`, atau menggunakan `~` / `$HOME`. | Pindahkan blok `"mcp"` ke level terluar `opencode.jsonc` sejajar `"$schema"` dan gunakan *path* absolut `/home/...`. |
| **Add-on atau GPU hilang setelah migrasi dari Flatpak ke Native/Distro** | Blender native/distro membaca `~/.config/blender/`, terpisah dari direktori konfigurasi Flatpak (`~/.var/app/...`). | Pasang ulang *add-on* Blender Lab, centang kembali **Allow Online Access** (**System > Network**), dan aktifkan **Cycles Render Devices (GPU)** di Blender baru, lalu klik **Save Preferences**. |
| **Error parsing flag saat menjalankan `agy mcp add`** | Flag (`-t`, `-e`, `-H`) diletakkan setelah `<name>` atau perintah `stdio` yang memakai `-` tidak diawali pemisah `--`. | Letakkan seluruh flag CLI sebelum nama server dan tambahkan `--` sebelum perintah server, mis. `agy mcp add blender -- uv --directory ... run blender-mcp`. |
| **Antigravity CLI mengunduh server komunitas saat memakai `uvx blender-mcp`** | Server resmi Blender Lab tidak tersedia di PyPI; paket PyPI `blender-mcp` adalah milik komunitas. | Jalankan `agy mcp remove blender`, lalu pasang versi resmi via `git clone` + `uv --directory .../mcp run blender-mcp` atau `uv tool install "git+https://projects.blender.org/lab/blender_mcp.git#subdirectory=mcp"`. |
| **Antigravity CLI membuat file HTML/kode lokal alih-alih objek 3D** | *Working-directory bias* saat `agy` dijalankan dari folder proyek web dengan *prompt* yang ambigu. | Pindah ke folder kerja kosong (`cd ~/blender-work && agy`), sebutkan konteks *"di scene Blender (pakai MCP blender)"* secara eksplisit, dan tambahkan instruksi untuk tidak membuat file lokal. |
| **Peringatan `Sign-in update needed` di Antigravity CLI** | Token sesi login kekurangan izin terbaru sehingga permintaan agen berpotensi gagal. | Jalankan `/logout` di dalam sesi `agy`, selesaikan login ulang di browser, lalu kirim ulang *prompt* Anda. |

---

## Pertanyaan Umum (FAQ)

### Apakah server MCP resmi Blender Lab bisa digunakan di Blender 4.x?

Tidak. Server resmi `blender_mcp` dari Blender Lab mensyaratkan **Blender 5.1 atau versi lebih baru** karena bergantung pada API internal serta sistem repositori ekstensi modern. Jika Anda menggunakan Blender 3.x atau 4.x, gunakan implementasi komunitas [`mcp-for-blender`](/id/blog/integrasi-blender-mcp-komunitas-linux/).

### Apa perbedaan utama antara Blender Lab `blender_mcp` dan `mcp-for-blender`?

Server resmi Blender Lab (`blender_mcp`) kini menyediakan **26 *tool*** yang mencakup inspeksi *scene*/objek mendalam, audit file `.blend`, pencarian dokumentasi API & manual bawaan, navigasi UI, eksekusi Python (`execute_blender_code`), serta dukungan **Streamable HTTP bawaan** (`--transport http`) di jalur *root* `/` untuk Blender 5.1+. Sebaliknya, `mcp-for-blender` mendukung rentang versi lebih luas (Blender 3.x–5.3+), membawa integrasi pustaka aset & generator 3D (Poly Haven, Sketchfab, Meshy, Tripo), tersedia langsung di PyPI via `uvx`, dan memakai `mcp-proxy` di jalur `/mcp` untuk terhubung ke Gemini Web.

### Mengapa endpoint Gemini Web untuk Blender Lab MCP tidak memakai akhiran `/mcp`?

Berbeda dari `mcp-proxy` atau server MCP berbasis FastMCP standar yang mengekspos rute pada `/mcp`, server HTTP bawaan Blender Lab melayani protokol Streamable HTTP langsung pada jalur **root (`/`)**. Menyertakan `/mcp` akan menghasilkan respons `HTTP/2 404 Not Found`.

### Apakah aman menghubungkan Blender ke Gemini Web melalui Cloudflare Tunnel?

Aman selama dijalankan secara **ephemeral (on-demand)** hanya saat sesi kerja berlangsung. Pastikan server HTTP hanya melakukan *binding* ke `127.0.0.1`, matikan proses server dan kontainer `cloudflared` segera setelah selesai, atau tambahkan lapisan autentikasi **Cloudflare Zero Trust (Access)** pada subdomain Anda.
