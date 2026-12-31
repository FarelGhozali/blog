---
title: "Hubungkan AI Web ke Codebase Lokal via Serena MCP"
description: "Panduan menghubungkan AI berbasis web (Gemini Web, ChatGPT Web, Claude Web) ke filesystem dan LSP lokal via Serena MCP, Streamable HTTP, dan Cloudflare Tunnel tanpa kuota API."
pubDate: 2026-12-03
updatedDate: 2026-12-31
lang: "id"
tags: ["mcp", "gemini", "chatgpt", "claude", "serena", "lsp", "cloudflare-tunnel", "fedora"]
series: "Serena MCP: Dari Lokal ke Zero-Trust"
seriesOrder: 1
draft: false
---

Banyak developer berlangganan paket AI konsumer—seperti **Google AI Pro/Ultra (Gemini Web)**, **ChatGPT Plus/Pro (ChatGPT Web)**, maupun **Claude Pro/Max (Claude Web)**—yang memberikan kuota besar di antarmuka web, namun kuota tersebut sering hangus begitu saja setiap siklus reset. Di sisi lain, menjalankan *coding agent* berbasis terminal (seperti Claude Code atau OpenCode) menuntut biaya langganan terpisah atau tagihan API *pay-as-you-go* yang cepat membengkak saat menangani *codebase* berukuran menengah hingga besar.

Solusinya bukan mencari *plugin* tidak resmi untuk membajak sesi web, melainkan memanfaatkan dukungan **Custom MCP / Custom Connectors** bawaan platform AI web untuk berbicara langsung dengan mesin lokal Anda.

> [!NOTE] Cakupan Kompatibilitas Klien AI Web
> Konfigurasi server Serena MCP dengan **Streamable HTTP** dan **Cloudflare Tunnel** ini tidak terikat pada satu vendor saja. Sejauh ini, *setup* ini telah diuji langsung dan berjalan normal pada **3 klien AI web**: **Gemini Web**, **ChatGPT Web**, dan **Claude Web**. Karena mengikuti standar terbuka MCP (*Streamable HTTP*), secara teori **klien AI web mana pun yang memiliki fitur *custom MCP* sendiri** juga dapat terhubung menggunakan *endpoint* yang sama—meskipun untuk platform di luar ketiganya hal ini masih bersifat teoretis karena belum diuji secara langsung.

Sebelum masuk ke konfigurasi, ada satu miskonsepsi arsitektural yang perlu diluruskan: **Anda tidak menghubungkan AI Web ke *code editor* (VS Code, Zed, atau Neovim).** *Code editor* berperan sebagai **MCP Client**, bukan **MCP Server**—dua *client* tidak bisa saling terhubung secara langsung. Sebagai gantinya, Anda menghubungkan AI Web ke **filesystem lokal dan Language Server Protocol (LSP)** melalui sebuah MCP Server. *Code editor* Anda cukup membuka direktori proyek yang sama dan mengandalkan fitur *auto-reload* setiap kali file di disk berubah.

Untuk peran MCP Server ini, **[Serena](https://github.com/oraios/serena)** (`oraios/serena`) jauh lebih unggul dibanding server MCP berbasis pembacaan teks mentah (*brute-force file reader*) karena tiga alasan fundamental:

1. **Efisiensi Konteks Hingga 10x Lipat via LSP/AST:** Antarmuka web chat tidak memiliki mekanisme *automatic context compaction* seagresif agen CLI. Membaca seluruh isi file berulang kali akan memenuhi *context window* dengan cepat dan menurunkan kualitas penalaran model. Serena mengekspos *tool* berbasis simbol AST/LSP (`get_symbols_overview`, `find_symbol`, `replace_symbol_body`), sehingga AI hanya mengambil struktur dan blok fungsi yang relevan.
2. **Dukungan Native Streamable HTTP:** Serena mendukung transport `--transport streamable-http` secara bawaan. Anda tidak perlu menjalankan *wrapper* atau *proxy* tambahan untuk menjembatani `stdio` ke HTTP.
3. **Memori Proyek Persisten (`.serena/memories/`):** Ringkasan arsitektur, konvensi kode, dan keputusan teknis disimpan secara lokal di folder proyek. Saat Anda membuka sesi chat baru di Gemini Web, ChatGPT Web, maupun Claude Web, AI cukup membaca memori tersebut tanpa perlu dijelaskan ulang dari nol.

---

## Arsitektur Sistem

Alur komunikasi bergerak dari server penyedia AI (Google, OpenAI, Anthropic, maupun klien MCP kustom lainnya) menuju *loopback interface* lokal Anda melalui terowongan terenkripsi Cloudflare, tanpa perlu membuka *port* publik di *router* maupun *firewall*:

```mermaid
flowchart TD
    subgraph Cloud["Cloud & Edge"]
        WEB["AI Web Client<br/>(Gemini / ChatGPT / Claude Web)"]
        CF["Cloudflare Edge<br/>(Batas timeout HTTP ~100 detik)"]
    end

    subgraph Local["Mesin Lokal (Host)"]
        CFD["cloudflared (Container)<br/>(network_mode: host)"]
        SRN["Serena MCP Server (Python)<br/>(Bind: 127.0.0.1:8001)"]
        PROJ["Local Project Folder<br/>(/path/absolut/ke/proyek)"]
        IDE["Code Editor<br/>(VS Code / Zed / Nvim)"]
    end

    WEB -->|"HTTPS (Streamable HTTP / POST & SSE)"| CF
    CF -->|"Encrypted Tunnel"| CFD
    CFD -->|"HTTP -> Host: localhost:8001"| SRN
    SRN -->|"AST / LSP Queries & File I/O"| PROJ
    PROJ <==>|"Auto-Reload<br/>(Disk File Sync)"| IDE
```

Menggunakan `network_mode: host` pada kontainer `cloudflared` memungkinkan daemon tunnel menjangkau `127.0.0.1:8001` secara langsung, sementara proses Serena tetap terisolasi hanya pada *interface loopback* lokal.

---

## Prasyarat Sistem & Instalasi LSP

Panduan ini menggunakan **Fedora Linux** sebagai lingkungan referensi utama, dengan catatan penyesuaian untuk distribusi Linux lainnya.

### 1. Instalasi dan Verifikasi `uv`

Serena dikelola dan dijalankan menggunakan `uv` dari Astral. Gunakan skrip instalasi resmi Astral agar perilaku manajemen Python konsisten lintas distribusi, atau gunakan paket repositori Fedora dengan konfigurasi *override* di bawah:

```bash
# Direkomendasikan (semua distro Linux, termasuk Fedora)
curl -LsSf https://astral.sh/uv/install.sh | sh

# Alternatif via repositori RPM Fedora
sudo dnf install uv

# Verifikasi instalasi
uv --version
```

> [!IMPORTANT] Kebijakan Paket RPM `uv` di Fedora (`/etc/uv/uv.toml`)
> Paket RPM resmi Fedora (`sudo dnf install uv`) menyertakan `/etc/uv/uv.toml` dengan `python-preference = "system"` dan `python-downloads = "manual"`. Akibatnya, *tool* yang dipasang akan menautkan *venv* ke `/usr/bin/python3` milik sistem (yang berisiko rusak saat *upgrade* distro menaikkan versi minor Python, misalnya Fedora 44 → 45 / Python 3.14 → 3.15) serta menolak mengunduh Python terkelola secara otomatis.
>
> Agar semua *tool* `uv` terisolasi dari siklus pembaruan DNF (baik memakai versi RPM maupun *standalone*), buat konfigurasi *override* di `~/.config/uv/uv.toml`:
>
> ```toml
> python-preference = "only-managed"
> python-downloads = "automatic"
> ```

### 2. Instalasi Binary Language Server (LSP)

Kemampuan navigasi simbolik Serena bergantung pada *binary* LSP masing-masing bahasa pemrograman yang terpasang di `$PATH` sistem Anda. Pasang LSP sesuai *stack* proyek yang Anda kerjakan:

```bash
# Go (gopls)
sudo dnf install golang-x-tools-gopls
# Atau via Go toolchain (semua distro Linux):
go install golang.org/x/tools/gopls@latest

# TypeScript / JavaScript (typescript-language-server)
npm install -g typescript typescript-language-server

# Python (pyright)
npm install -g pyright

# PHP (intelephense)
npm install -g intelephense

# Astro (@astrojs/language-server)
npm install -g @astrojs/language-server
```

Pastikan direktori *binary* seperti `~/.local/bin`, `~/go/bin`, dan *global npm bin* sudah terdaftar di variabel lingkungan `$PATH` shell Anda. Khusus untuk proyek **Astro**, perhatikan juga panduan [mengatasi error Astro LSP saat menjalankan Serena MCP Server](/id/blog/mengatasi-error-astro-lsp-serena-mcp/) apabila *startup* gagal akibat direktori *cache* `.astro/`.

### 3. Konfigurasi Code Editor (Mencegah Konflik *Dirty Buffer*)

Agar perubahan yang ditulis Serena ke disk langsung muncul di layar tanpa dialog timpa file:

- **Aktifkan *Auto-Reload*:** Pastikan editor otomatis memuat ulang file yang berubah di disk (aktif secara bawaan di VS Code/Zed; di Neovim aktifkan `set autoread` dan *autocmd* `FocusGained` / `BufEnter`).
- **Hindari *Dirty Buffer*:** Biasakan menyimpan perubahan manual (`Ctrl+S`) sebelum meminta AI mengedit file yang sama. Jika sebuah *tab* memiliki perubahan yang belum disimpan (*dirty buffer*), editor akan menahan *auto-reload* untuk mencegah hilangnya data.

---

## Konfigurasi Cloudflare Tunnel (Sekali Setup)

### 1. Menjalankan Kontainer `cloudflared` (Docker Compose)

Buat direktori khusus untuk layanan tunnel (misalnya `~/app-service/cloudflare-tunnel`), lalu siapkan dua file berikut agar kontainer dapat menjangkau `127.0.0.1:8001` di *host* secara langsung melalui `network_mode: host`:

**`compose.yml`**

```yaml
services:
  cloudflared:
    image: cloudflare/cloudflared:latest
    network_mode: host
    container_name: cloudflared
    restart: unless-stopped
    command: tunnel --no-autoupdate run
    environment:
      - TUNNEL_TOKEN=${TUNNEL_TOKEN}
```

**`.env`** (isi dengan token tunnel dari dashboard Cloudflare):

```dotenv
TUNNEL_TOKEN=eyJhIjoi...<token-tunnel-cloudflare-anda>
```

Jalankan kontainer di latar belakang:

```bash
docker compose up -d
```

*(Jangan lupa menambahkan `.env` ke `.gitignore` jika direktori konfigurasi ini disimpan di dalam repositori Git).*

### 2. Konfigurasi Public Hostname & Host Header

1. Buka **Cloudflare Zero Trust Dashboard** -> **Networks** -> **Tunnels**.
2. Pilih tunnel aktif Anda, klik **Configure**, lalu masuk ke tab **Public Hostname** dan klik **Add a public hostname**.
3. Isi konfigurasi *routing* berikut:
   - **Subdomain:** `serena-mcp`
   - **Domain:** `domainanda.com`
   - **Service Type:** `HTTP`
   - **URL:** `localhost:8001`
4. Buka bagian **Additional application settings** -> **HTTP Settings**, lalu atur nilai berikut:
   - **HTTP Host Header:** `localhost:8001`

> [!IMPORTANT] Wajib Mengatur HTTP Host Header
> Tanpa menimpa *Host Header* menjadi `localhost:8001`, Cloudflare akan meneruskan header `Host: serena-mcp.domainanda.com` ke server lokal. MCP Python SDK menerapkan proteksi *DNS rebinding* yang hanya mengizinkan `localhost` atau `127.0.0.1`, sehingga permintaan akan langsung ditolak dengan status **`HTTP 421 Invalid Host header`**.

Perlu dicatat juga bahwa **Cloudflare Edge menerapkan batas *timeout* HTTP sekitar 100 detik** pada paket standar. Setiap pemanggilan *tool* MCP yang memblokir respons lebih dari 100 detik akan diputus oleh Cloudflare.

---

## Instalasi & Menjalankan Serena MCP

### 1. Instalasi Permanen via `uv`

Paket `serena-agent` membatasi kompatibilitas interpreter di rentang `Requires-Python: >=3.11, <3.15`. Pada sistem modern dengan Python default `3.15+` (seperti Fedora 45), instalasi tanpa pin versi akan gagal di *dependency resolver*. Selain itu, mengikat *venv* ke `/usr/bin/python3` akan membuat Serena pecah saat distro menaikkan versi minor Python berikutnya.

Pasang interpreter Python 3.14 terkelola milik `uv`, lalu instal `serena-agent` dengan *pinning* eksplisit:

```bash
uv python install 3.14
uv tool install --python 3.14 --managed-python --from git+https://github.com/oraios/serena serena-agent
```

Verifikasi bahwa *entry point* berjalan dan *symlink* interpreter mengarah ke direktori terkelola `~/.local/share/uv/python/` (bukan `/usr/bin/python3`):

```bash
serena --help
readlink -f ~/.local/share/uv/tools/serena-agent/bin/python
```

### 2. Inisialisasi Proyek

Masuk ke direktori proyek target Anda dan buat konfigurasi proyek Serena:

```bash
cd /path/absolut/ke/proyek
serena project create
```

Perintah ini akan membuat folder `.serena/` di dalam proyek Anda yang berisi konfigurasi bahasa dan direktori memori. Tambahkan `.serena/` ke dalam `.gitignore` agar metadata sesi lokal tidak ikut ter-commit ke repositori tim:

```bash
echo ".serena/" >> .gitignore
```

### 3. Menjalankan Server MCP

Jalankan Serena dalam mode **Streamable HTTP** yang hanya mendengarkan koneksi lokal di *port* `8001`:

```bash
serena start-mcp-server   --transport streamable-http   --host 127.0.0.1   --port 8001   --project /path/absolut/ke/proyek
```

> [!WARNING] Jangan Pernah Menambahkan Flag --context ide-assistant
> Flag `--context ide-assistant` dirancang khusus untuk integrasi di dalam IDE yang sudah memiliki *tool* manipulasi file dan terminal sendiri. Jika flag ini disertakan, Serena akan **menonaktifkan seluruh *tool* penulisan/pengeditan file dan eksekusi perintah shell**, membuat AI Web hanya bisa membaca kode tanpa bisa melakukan perubahan apa pun.

> [!NOTE] Catatan Khusus Proyek Astro (`IsADirectoryError`)
> Jika Anda menjalankan Serena pada proyek **Astro** (atau *monorepo* dengan sub-direktori Astro) dan *startup* gagal dengan galat `Failed to start 1 language server(s): astro`, baca panduan lanjutan tentang [mengatasi error Astro LSP saat menjalankan Serena MCP Server](/id/blog/mengatasi-error-astro-lsp-serena-mcp/).

---

## Verifikasi Endpoint & Menghubungkan ke AI Web

### 1. Verifikasi Endpoint Publik

Sebelum mendaftarkan konektor di antarmuka AI web, uji konektivitas dari luar menggunakan `curl`:

```bash
curl -i https://serena-mcp.domainanda.com/mcp
```

Jika konfigurasi tunnel dan *Host Header* sudah benar, Anda akan menerima respons seperti berikut:

```text
HTTP/2 406 Not Acceptable
content-type: application/json
...

{"jsonrpc":"2.0","error":{"code":-32000,"message":"Not Acceptable: Client must accept text/event-stream"},"id":null}
```

Status **`HTTP/2 406 Not Acceptable`** dengan pesan `Client must accept text/event-stream` adalah **konfirmasi valid bahwa endpoint Streamable HTTP aktif** dan berhasil menembus Cloudflare Edge hingga ke proses Serena lokal.

### 2. Registrasi di Klien AI Web

URL *endpoint* yang digunakan identik untuk semua klien MCP berbasis **Streamable HTTP**:

```text
https://serena-mcp.domainanda.com/mcp
```

Berikut langkah penghubungan pada tiga platform yang sudah diuji langsung, beserta catatan untuk platform lain:

1. **Gemini Web (Sudah Diuji):**
   - Buka halaman pengaturan konektor di **`https://gemini.google.com/customize/connectors`**.
   - Tambahkan konektor kustom baru dengan URL `https://serena-mcp.domainanda.com/mcp`.
   - Buka sesi chat baru, klik ikon **`+` (Tools)** di kolom *prompt*, lalu aktifkan konektor Serena.
   - Pada pemanggilan *tool* pertama, pilih **Always allow** agar persetujuan manual tidak menggantung dan melewati batas *timeout* 100 detik Cloudflare.
2. **ChatGPT Web (Sudah Diuji):**
   - Buka menu pengaturan **Connectors / Apps (Custom MCP)** di ChatGPT Web (pastikan fitur *Custom MCP / Developer Mode* tersedia pada paket akun Anda).
   - Tambahkan server MCP baru dengan URL `https://serena-mcp.domainanda.com/mcp` (transport *Streamable HTTP*).
   - Aktifkan konektor Serena pada sesi percakapan dan berikan izin eksekusi *tool* saat diminta.
3. **Claude Web (Sudah Diuji):**
   - Buka **Settings -> Connectors** di `claude.ai`, klik **Add custom connector**, lalu masukkan URL `https://serena-mcp.domainanda.com/mcp`.
   - Aktifkan konektor Serena melalui tombol kontrol *tools/connectors* pada kotak *prompt*, lalu setujui izin pemanggilan *tool* (gunakan opsi izin permanen/sesi agar tidak memicu *timeout* 100 detik Cloudflare).
4. **Klien AI Web Lain dengan Fitur Custom MCP (Secara Teori):**
   - Untuk antarmuka AI web lain yang menyediakan fitur penambahan *Remote MCP Server* via URL HTTPS (*Streamable HTTP*), Anda dapat menggunakan *endpoint* `/mcp` yang sama. Secara arsitektural protokolnya kompatibel, namun statusnya masih teoretis karena baru tiga platform di atas yang telah diuji langsung.

---

## SOP Keamanan & Optimalisasi Sesi Vibe Coding

### Higienitas Keamanan (*Security Hygiene*)

Mengekspos MCP Server yang memiliki akses baca-tulis filesystem dan eksekusi shell ke URL publik—meskipun menggunakan subdomain acak—memperluas permukaan serangan jika dibiarkan menyala terus-menerus:

- **Jadikan Ephemeral (On-Demand):** Jangan pernah menjalankan Serena MCP sebagai *systemd daemon* permanen di latar belakang. Jalankan hanya saat Anda aktif melakukan sesi *coding*.
- **Selalu Bind ke `127.0.0.1`:** Pastikan flag `--host 127.0.0.1` selalu digunakan agar server tidak terekspos ke jaringan lokal (LAN/Wi-Fi).
- **Matikan Setelah Selesai:** Begitu sesi selesai, hentikan proses Serena di terminal dengan **`Ctrl+C`** dan hapus atau nonaktifkan *Public Hostname* di dashboard Cloudflare Tunnel.

> [!TIP] Naik Kelas ke Arsitektur Zero-Trust (Bagian 2–4)
> Konfigurasi pada Bagian 1 ini adalah *baseline* cepat tanpa autentikasi (menggunakan `network_mode: host`) agar Anda dapat langsung menguji Serena MCP dalam 10 menit. Untuk pemakaian rutin jangka panjang yang aman dari kebocoran URL maupun *prompt injection*, lanjutkan ke **[Bagian 2](/id/blog/arsitektur-zero-trust-serena-mcp-keycloak-iac/)** (Keycloak 26.1 OAuth 2.1 + MFA IaC), **[Bagian 3](/id/blog/edge-gateway-serena-mcp-agentgateway-cloudflare-podman-loopback/)** (Solo.io `agentgateway`, WAF `/admin`, & loopback Rootless Podman tanpa `network_mode: host`), dan **[Bagian 4](/id/blog/sandbox-bwrap-serena-mcp-integrasi-gemini-runbook-day2/)** (sandbox Bubblewrap `bwrap` 3 mode & runbook *Day-2*).

### Starter Guardrail Prompt

Tempelkan *prompt* berikut di awal setiap sesi chat baru di Gemini Web, ChatGPT Web, maupun Claude Web untuk menjaga penggunaan konteks tetap hemat dan mencegah *timeout* jaringan:

```markdown
Kamu terhubung ke codebase lokal saya melalui Serena MCP Server. Ikuti aturan operasional berikut secara ketat selama sesi ini:

1. **Pengecualian Direktori:** Abaikan sepenuhnya direktori `node_modules/`, `.git/`, `vendor/`, `dist/`, `build/`, dan `.serena/` kecuali diminta secara eksplisit. Jangan memindai atau membaca file di dalamnya.
2. **Prioritas Navigasi Simbolik (Hemat Konteks):** Jangan membaca seluruh isi file (`read_file`) untuk file berukuran besar. Gunakan `get_symbols_overview` dan `find_symbol` terlebih dahulu untuk memeriksa struktur kelas/fungsi, lalu baca body simbol yang spesifik saja. Gunakan `replace_symbol_body` untuk mengedit kode secara presisi.
3. **Hindari Timeout 100 Detik Cloudflare:** Untuk perintah shell yang berjalan lama (seperti dev server, test suite besar, atau build penuh), jalankan di background atau alihkan outputnya ke file log agar perintah segera mengembalikan kontrol sebelum batas timeout 100 detik.
4. **Orientasi Awal:** Periksa apakah ada memori proyek yang tersimpan di Serena (`list_memories`) atau tinjau struktur direktori root proyek sebelum mengusulkan perubahan arsitektur.
```

---

## Troubleshooting Cepat

| Gejala / Error | Akar Masalah | Solusi |
| :--- | :--- | :--- |
| **`HTTP/2 421 Invalid Host header`** saat `curl` atau konek dari AI Web | MCP SDK menolak header `Host` berupa domain publik karena proteksi *DNS rebinding*. | Masuk ke konfigurasi Public Hostname di Cloudflare Tunnel -> **Additional application settings** -> **HTTP Settings**, lalu isi **HTTP Host Header** dengan `localhost:8001`. |
| **Spinner `Connecting` berputar terus (>100 detik) lalu gagal** | Pemanggilan *tool* atau persetujuan izin manual melewati batas *timeout* ~100 detik Cloudflare Edge. | Pilih **Always allow** pada dialog izin pertama; minta AI menjalankan perintah shell berat di *background*; pastikan LSP tidak sedang *hang*. |
| **Resolusi simbol lambat atau tidak ditemukan** | *Binary* LSP bahasa terkait tidak terpasang di `$PATH`, atau LSP sedang melakukan *indexing* awal proyek besar. | Verifikasi `which gopls` / `which pyright` / `which typescript-language-server` di terminal yang sama; tunggu 10–30 detik setelah server *start* agar *indexing* selesai. |
| **File berubah di log Serena, tapi tampilan di *code editor* tidak berubah** | File yang bersangkutan memiliki perubahan manual yang belum disimpan (*dirty buffer*) di editor. | Simpan atau *revert* file di *code editor* (`Ctrl+S` atau *Reload from Disk*), lalu aktifkan fitur *auto-reload* file eksternal. |
| **`502 Bad Gateway` dari Cloudflare** | Kontainer `cloudflared` aktif, tetapi proses Serena belum berjalan atau tidak menggunakan `network_mode: host`. | Pastikan proses `serena start-mcp-server` aktif di `127.0.0.1:8001` dan kontainer `cloudflared` dikonfigurasi dengan `network_mode: host`. |
| **`Failed to start 1 language server(s): astro` (`IsADirectoryError`)** | `_find_all_astro_files()` di Serena memakai `rglob("*.astro")` yang ikut membaca direktori *cache* `.astro/` di sub-proyek. | Tambahkan pengecekan `is_file()` pada `astro_language_server.py` (lihat panduan lengkap [mengatasi error Astro LSP di Serena MCP](/id/blog/mengatasi-error-astro-lsp-serena-mcp/)). |
| **`ModuleNotFoundError: No module named 'serena'` pasca-upgrade OS / gagal `Requires-Python` di Python 3.15+** | *Venv* Serena tertaut ke `/usr/bin/python3` yang naik versi minor (misalnya 3.14 → 3.15 saat upgrade Fedora), atau `uv` RPM Fedora menolak mengunduh Python `<3.15`. | Pasang interpreter terkelola `uv python install 3.14` dan bangun ulang dengan `uv tool install --force --python 3.14 --managed-python` (lihat post-mortem lengkap [memperbaiki Serena MCP rusak setelah upgrade Fedora](/id/blog/memperbaiki-serena-mcp-rusak-upgrade-fedora-python/)). |

Dengan pola ini, Anda mendapatkan kapabilitas *agentic coding* berbasis LSP penuh di atas mesin lokal sambil memaksimalkan kuota langganan **Gemini Web**, **ChatGPT Web**, **Claude Web**—serta secara teoretis klien AI web lain yang mendukung *custom MCP*—tanpa kompleksitas infrastruktur tambahan dan tanpa biaya API per token.

Setelah fondasi lokal ini berjalan normal, lanjutkan ke **[Bagian 2: Arsitektur Zero-Trust Serena MCP (Desain 3 Lapis & Keycloak 26.1 IaC)](/id/blog/arsitektur-zero-trust-serena-mcp-keycloak-iac/)** untuk mengamankan *endpoint* Anda dengan OAuth 2.1 + MFA, *policy gateway*, dan isolasi OS. Apabila Anda menggunakan konfigurasi ini pada proyek berbasis **Astro** dan menemui kegagalan inisialisasi *language server* akibat direktori *cache* `.astro/`, lihat juga pembahasan teknis di [Mengatasi Error Astro LSP Saat Menjalankan Serena MCP Server](/id/blog/mengatasi-error-astro-lsp-serena-mcp/).
