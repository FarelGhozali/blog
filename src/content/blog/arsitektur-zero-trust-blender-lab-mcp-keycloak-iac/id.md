---
title: "Arsitektur Zero-Trust Blender Lab MCP: Desain 3 Lapis, Audit Tool & Keycloak"
seoTitle: "Blender MCP Official #2: Zero-Trust & Keycloak"
description: "Jalur Official #2 seri Blender MCP: desain 3 lapis Zero-Trust, audit 26 tool resmi, diagram OAuth 2.1 RFC 9728, serta Keycloak 26.1 IaC & live sync."
pubDate: 2026-12-31T07:40:00Z
lang: "id"
tags: ["mcp", "blender", "3d", "security", "zero-trust", "keycloak", "oauth", "podman", "linux"]
series: "Blender MCP di Linux"
seriesGroup: "Official (Blender Lab)"
seriesOrder: 2
draft: false
---

Pada [Bagian 1: Integrasi Blender MCP Resmi di Linux](/id/blog/integrasi-blender-mcp-resmi-linux/), kita telah menghubungkan **Official Blender Lab MCP (`blender_mcp`)** ke klien lokal (`OpenCode CLI` dan `Antigravity CLI`) sekaligus ke **Gemini Web** melalui *native Streamable HTTP* dan Cloudflare Tunnel. Namun jalur *remote* awal tersebut memiliki kompromi keamanan serius: kontainer `cloudflared` berjalan dengan `network_mode: host` dan mengekspos server MCP langsung tanpa autentikasi (*naked MCP*).

Begitu sebuah *endpoint* HTTPS publik dapat memanggil `execute_blender_code`—yang mengeksekusi kode Python (`bpy`) secara penuh di dalam sesi Blender aktif di *workstation* Anda—mengandalkan kerahasiaan nama subdomain dan disiplin mematikan tunnel secara manual saja tidak lagi memadai.

Mulai bagian ini, kita meningkatkan jalur *remote* Official Blender Lab MCP ke **arsitektur Zero-Trust** dengan **biaya tambahan Rp0** dan **0 kontainer tambahan**, karena memanfaatkan ulang **Central Zero-Trust MCP Hub** (`identity/` + `mcp-edge/` + Rootless Podman `pasta` loopback) yang telah dibangun pada seri **Serena MCP: Dari Lokal ke Zero-Trust** ([Bagian 2](/id/blog/arsitektur-zero-trust-serena-mcp-keycloak-iac/), [Bagian 3](/id/blog/edge-gateway-serena-mcp-agentgateway-cloudflare-podman-loopback/), dan [Bagian 4](/id/blog/sandbox-bwrap-serena-mcp-integrasi-gemini-runbook-day2/)):

- **[Official #1](/id/blog/integrasi-blender-mcp-resmi-linux/):** Instalasi *add-on* resmi Blender Lab, `uv`, integrasi CLI `stdio` (`OpenCode` & `Antigravity CLI`), dan *baseline* Streamable HTTP.
- **Official #2 (Artikel ini):** Desain 3 lapis Zero-Trust (*first principles*), diagram arsitektur & OAuth 2.1 RFC 9728, audit keamanan 26 tool resmi, alokasi port/subdomain, dan **Lapisan A (Bagian 1): Keycloak 26.1 IaC + live sync tanpa reset MFA**.
- **[Official #3](/id/blog/edge-gateway-blender-lab-mcp-agentgateway-guardrails-cloudflare/):** **Lapisan A (Bagian 2) & Lapisan B** — Solo.io `agentgateway` v1.9, 2 lapis `mcpGuardrails`, routing Cloudflare Tunnel & pensiun setup lama, opsi jalur *Read-Only*, serta verifikasi edge 8 titik.
- **[Official #4](/id/blog/wrapper-blender-mcp-web-integrasi-gemini-lapisan-c-runbook-day2/):** **Unit Host & Operasional** — wrapper `~/.local/bin/blender-mcp-web`, integrasi Gemini Web + uji penetrasi guardrail, **Lapisan C (*Deferred Option* — Flatpak/bwrap/VM)**, runbook harian *Day-2*, serta matriks 18 *troubleshooting* nyata.
- *(Jalur terpisah)* **[Komunitas #1](/id/blog/integrasi-blender-mcp-komunitas-linux/):** Panduan server komunitas `mcp-for-blender` untuk Blender 3.x–5.3+.

> [!NOTE] Prasyarat Hub Zero-Trust
> Panduan ini mengasumsikan fondasi **Stack 1 (`identity/` — Keycloak 26.1 + PostgreSQL)**, **Stack 2 (`mcp-edge/` — Solo.io `agentgateway` `1.9.0-alpha.2` + `cloudflared`)**, serta **`~/.config/containers/containers.conf`** (`pasta --map-host-loopback 169.254.1.3`) sudah berjalan dari seri Serena MCP. Jika Anda membangun dari nol, selesaikan [Serena MCP Bagian 2](/id/blog/arsitektur-zero-trust-serena-mcp-keycloak-iac/) dan [Bagian 3](/id/blog/edge-gateway-serena-mcp-agentgateway-cloudflare-podman-loopback/) terlebih dahulu.

---

## Ringkasan Keputusan & Peta 3 Lapisan (First Principles)

Secara *First Principles*, keamanan *remote* MCP server terdiri atas 3 lapisan pertahanan independen. Namun ada **perbedaan fundamental pada titik eksekusi kode** antara Serena MCP dan Official Blender Lab MCP:

- **Serena MCP (Model 1 Proses):** Proses `serena` bertindak sekaligus sebagai server MCP *dan* eksekutor baca-tulis file/shell. Membungkus proses `serena` dengan `bwrap` langsung membatasi dampak *prompt injection*.
- **Official Blender Lab MCP (Model 2 Proses Terpisah):**
  1. **`blender-mcp` (Proses Python MCP Server):** Menerima Streamable HTTP di `127.0.0.1:8003` (jalur root `/`), lalu meneruskan perintah lewat *local TCP socket* (`127.0.0.1:9876`) ke Add-on di dalam Blender GUI.
  2. **Blender 5.1+ GUI (Proses Eksekutor `bpy`):** Saat AI memanggil `execute_blender_code`, kode Python dieksekusi **di dalam memori proses Blender GUI**, bukan di dalam proses `blender-mcp`. *(Hanya 6 tool berakhiran `*_for_cli` yang men-spawn `blender --background` langsung dari proses `blender-mcp`.)*

Konsekuensinya:
- **Lapisan A dan Lapisan B dapat dipakai ulang ~95–100% langsung dari Hub Serena** tanpa menambah satu kontainer pun.
- **Lapisan C (OS Sandbox proses Blender GUI) sengaja ditunda (*deferred option*)** agar tidak terjebak pemetaan manual Wayland/X11, `/dev/dri`, NVIDIA/CUDA/OptiX, dan PipeWire pada `bwrap`. Risiko residu dikompensasi sementara lewat **blokir keras 6 tool `*_for_cli`**, **2 lapis `mcpGuardrails`**, **isolasi loopback `127.0.0.1`**, serta **eksekusi *on-demand***.

| Lapisan | Pertanyaan Keamanan | Status | Komponen Aktif | Perubahan dari Hub Serena |
| :--- | :--- | :--- | :--- | :--- |
| **Lapisan A: Autentikasi, Otorisasi & Guardrails** | *"Siapa yang boleh masuk, tool apa yang diizinkan, dan argumen berbahaya apa yang harus ditolak?"* | **Aktif Penuh** | Keycloak 26.1 (OAuth 2.1 + PKCE `S256` + MFA TOTP + Audience Isolation) + Solo.io `agentgateway` v1.9 (`require:` fail-closed + 2 lapis `mcpGuardrails`) | Tambah scope `mcp:blender`, client `mcp-blender-client`, endpoint `/blender/mcp` (upstream root `/`), blokir `*_for_cli`, dan guardrail path sensitif + primitif OS/shell/jaringan. |
| **Lapisan B: Transport & Isolasi Jaringan** | *"Lewat jalur apa trafik bergerak dan apakah ada port yang bocor ke LAN/Wi-Fi?"* | **Aktif (Minimal)** | Cloudflare Tunnel (`cloudflared` di `mcp-edge-net`, **tanpa** `network_mode: host`) + WAF blokir `/admin` + `pasta --map-host-loopback 169.254.1.3` | Tambah 1 rute subdomain 1-tingkat (`blender.domainanda.com` → `agentgateway:3000`); pensiunkan kontainer `cloudflared` lama (`network_mode: host`) & rute `blender-mcp.` yang *naked*. |
| **Lapisan C: Isolasi OS (Sandbox Proses Blender)** | *"Jika kode Python lolos dari guardrail di sesi sah, sejauh mana akses OS-nya?"* | **Ditunda (Deferred)** | Blender 5.1+ Native + skrip wrapper `blender-mcp-web` (`127.0.0.1:8003`, opsional `--ttl`) | Tidak membungkus GUI Blender saat ini. Playbook upgrade lengkap (Flatpak Hardened / `bwrap` / VM) dibahas tuntas di [Official #4](/id/blog/wrapper-blender-mcp-web-integrasi-gemini-lapisan-c-runbook-day2/). |

---

## Arsitektur Sistem & Diagram Lengkap

### 1. Topologi Central Zero-Trust MCP Hub (Serena + Blender Berdampingan)

```mermaid
flowchart TD
    subgraph Cloud["Cloud & Edge (Lapisan B)"]
        GW["Gemini Web / AI Web Client<br/>(Custom Connectors OAuth 2.1)"]
        CF["Cloudflare Edge + WAF<br/>(Blokir auth.domainanda.com/admin* -> 403)"]
    end

    subgraph Stack2["Stack 2: mcp-edge (Rootless Podman - Stateless)"]
        CFD["cloudflared<br/>(Bridge: mcp-edge-net & identity-net;<br/>TANPA network_mode: host)"]
        AGW["Solo.io agentgateway v1.9.0-alpha.2 (Rust)<br/>Port Internal 3000 | Admin 127.0.0.1:15000<br/>JWT + aud + CEL require + mcpGuardrails"]
    end

    subgraph Stack1["Stack 1: identity (Podman - Persistent)"]
        KC["Keycloak 26.1 (Realm: mcp)<br/>MFA TOTP + PKCE S256<br/>Admin hanya di 127.0.0.1:8010/admin"]
        PG[("PostgreSQL 16<br/>Volume: identity_kc_pg_data")]
    end

    subgraph Host["Host Linux - Loopback-Only 127.0.0.1"]
        PASTA["Podman pasta Loopback Mapping<br/>169.254.1.3 -> 127.0.0.1 Host<br/>(0% eksposur LAN/Wi-Fi, tanpa firewalld)"]

        subgraph SerenaGroup["Serena MCP (Sudah Eksis)"]
            SRN1["bwrap --strict/--wide<br/>127.0.0.1:8001 (/mcp)"]
            SRN2["bwrap --unrestricted (TTL 30m)<br/>127.0.0.1:8002 (/mcp)"]
        end

        subgraph BlenderGroup["Official Blender Lab MCP (Baru)"]
            BMCP["blender-mcp-web (Default Unlimited; Opsional --ttl)<br/>uv run blender-mcp --transport http<br/>Bind: 127.0.0.1:8003 (Root Path /)"]
            BGUI["Blender 5.1+ GUI (Native Binary)<br/>Official Add-on Socket: 127.0.0.1:9876<br/>[Lapisan C: Ditunda]"]
        end
    end

    GW -->|"HTTPS"| CF
    CF -->|"auth.domainanda.com"| CFD
    CF -->|"serena. / serena-unrestricted."| CFD
    CF -->|"blender.domainanda.com"| CFD

    CFD -->|"Hanya /realms/* (Tanpa /admin)"| KC
    KC --> PG
    CFD -->|"Route /strict/mcp, /unrestricted/mcp,<br/>/blender/mcp & /.well-known/*"| AGW
    AGW -.->|"Fetch JWKS (Internal identity-net)"| KC

    AGW -->|"169.254.1.3:8001/mcp<br/>Host: localhost:8001"| PASTA
    AGW -->|"169.254.1.3:8002/mcp<br/>Host: localhost:8002"| PASTA
    AGW -->|"169.254.1.3:8003/<br/>Host: localhost:8003"| PASTA

    PASTA --> SRN1
    PASTA --> SRN2
    PASTA --> BMCP
    BMCP -->|"Local TCP Socket (JSON + NUL)<br/>Screenshot base64 via socket"| BGUI
```

### 2. Alur Autentikasi OAuth 2.1 (RFC 9728), Validasi Scope & Guardrails

```mermaid
sequenceDiagram
    autonumber
    participant AI as Gemini Web (Custom Connector)
    participant AGW as Solo.io agentgateway
    participant KC as Keycloak 26.1 (Realm: mcp + MFA)
    participant BMCP as blender-mcp (127.0.0.1:8003 /)
    participant BLD as Blender 5.1+ GUI (127.0.0.1:9876)

    AI->>AGW: POST https://blender.domainanda.com/blender/mcp (Tanpa Token)
    AGW-->>AI: HTTP 401 Unauthorized + WWW-Authenticate (RFC 9728)
    AI->>AGW: GET /.well-known/oauth-protected-resource/blender/mcp
    AGW-->>AI: Metadata (resource: .../blender/mcp, scopes_supported: ["mcp:blender"])
    AI->>AGW: GET /.well-known/oauth-authorization-server/blender/mcp
    AGW-->>AI: OIDC Discovery (diproxy dari Keycloak)
    AI->>KC: OAuth 2.1 Authorization Code + PKCE S256 (mcp-blender-client + secret)
    Note over AI,KC: User login akun realm mcp + MFA TOTP (atau refresh via offline_access)
    KC-->>AI: JWT (sub, iss, aud="https://blender.domainanda.com/blender/mcp", scope="mcp:blender offline_access")

    AI->>AGW: POST /blender/mcp (Bearer JWT + tools/call)
    AGW->>AGW: 1. Validasi JWT (JWKS internal, iss, aud eksak)<br/>2. Evaluasi mcpAuthorization (require: scope & blokir *_for_cli)<br/>3. Evaluasi 2 lapis mcpGuardrails (toJson(mcp.params))

    alt Token salah audience / tool *_for_cli / terdeteksi .ssh, .env, subprocess
        AGW-->>AI: HTTP 401/403 atau JSON-RPC Reject ("Blocked by guardrail: ...")
        Note over BMCP,BLD: Permintaan TIDAK PERNAH mencapai blender-mcp atau Blender GUI
    else Lulus seluruh pemeriksaan Lapisan A
        AGW->>BMCP: Forward Streamable HTTP -> 169.254.1.3:8003/ (Host: localhost:8003)
        BMCP->>BLD: Kirim instruksi via Local TCP Socket 127.0.0.1:9876
        BLD-->>BMCP: Hasil inspeksi / eksekusi bpy / screenshot PNG base64
        BMCP-->>AGW: JSON-RPC / SSE Response
        AGW-->>AI: Stream Response
    end
```

### 3. Perbedaan Batas Eksekusi: Serena MCP vs. Official Blender Lab MCP

```mermaid
flowchart LR
    subgraph Serena["Model 1 Proses: Serena MCP"]
        direction TB
        S_REQ["Request Lolos Lapisan A"] --> S_BWRAP["Sandbox bwrap (--strict / --wide)"]
        subgraph S_BWRAP["Sandbox bwrap (--strict / --wide)"]
            S_PROC["Proses serena<br/>(MCP Server = Eksekutor File & Shell)"]
        end
        S_PROC -.->|"Diblokir Kernel Namespace"| S_HOST["~/.ssh, ~/app-service, Host OS"]
    end

    subgraph Blender["Model 2 Proses: Official Blender Lab MCP"]
        direction TB
        B_REQ["Request Lolos Lapisan A"] --> B_MCP["Proses 1: blender-mcp (Python)<br/>(Bridge HTTP <-> TCP Socket)"]
        B_MCP -->|"1. execute_blender_code<br/>via Socket :9876"| B_GUI["Proses 2: Blender 5.1+ GUI<br/>(Eksekutor bpy & Python Sebenarnya)"]
        B_MCP -.->|"2. *_for_cli (DIBLOKIR di Lapisan A)"| B_CLI["blender --background"]
        B_GUI -->|"Hak akses penuh user host<br/>(selama Lapisan C ditunda)"| B_HOST["Filesystem Host (Mitigasi: Guardrails + On-Demand + Manual Approval)"]
    end
```

---

## Audit Keamanan 26 Tool Official Blender Lab MCP

Audit langsung terhadap kode sumber repositori resmi `lab/blender_mcp` (`blmcp/tools/`) memetakan seluruh **26 tool** untuk menentukan aturan *fail-closed* di `agentgateway`:

| # | Nama Tool Resmi | Kategori | Lokasi Eksekusi | Risiko | Default (`/blender/mcp`) | Opsi Read-Only (`/blender-ro/mcp`) |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `execute_blender_code` | Eksekusi Python Arbitrer | Blender GUI (`:9876`) | **Kritis** | **Diizinkan + Guardrails** *(inti modeling)* | **Diblokir** |
| 2 | `execute_blender_code_for_cli` | Eksekusi Python Headless | `blender --background` | **Kritis** | **Diblokir** (`!endsWith("_for_cli")`) | **Diblokir** |
| 3 | `render_viewport_to_path` | Render & Tulis File Disk | Blender GUI (`:9876`) | **Tinggi** | **Diizinkan + Guardrails** *(opsional blokir)* | **Diblokir** |
| 4 | `render_thumbnail_to_path` | Render & Tulis File Disk | Blender GUI (`:9876`) | **Tinggi** | **Diizinkan + Guardrails** *(opsional blokir)* | **Diblokir** |
| 5 | `get_blendfile_summary_datablocks_for_cli` | Buka `.blend` Arbitrer | `blender --background` | **Sedang-Tinggi** | **Diblokir** | **Diblokir** |
| 6 | `get_blendfile_summary_missing_files_for_cli` | Buka `.blend` Arbitrer | `blender --background` | **Sedang-Tinggi** | **Diblokir** | **Diblokir** |
| 7 | `get_blendfile_summary_of_linked_libraries_for_cli` | Buka `.blend` Arbitrer | `blender --background` | **Sedang-Tinggi** | **Diblokir** | **Diblokir** |
| 8 | `get_blendfile_summary_path_info_for_cli` | Buka `.blend` Arbitrer | `blender --background` | **Sedang-Tinggi** | **Diblokir** | **Diblokir** |
| 9 | `get_blendfile_summary_usage_guess_for_cli` | Buka `.blend` Arbitrer | `blender --background` | **Sedang-Tinggi** | **Diblokir** | **Diblokir** |
| 10 | `jump_to_tab_by_name` | Navigasi UI Workspace | Blender GUI (`:9876`) | Rendah | **Diizinkan** | **Diblokir** *(strict RO)* |
| 11 | `jump_to_tab_by_space_type` | Navigasi / Duplikasi Tab | Blender GUI (`:9876`) | Rendah | **Diizinkan** | **Diblokir** *(strict RO)* |
| 12 | `jump_to_view3d_object_by_name` | Fokus Objek / Unhide | Blender GUI (`:9876`) | Rendah | **Diizinkan** | **Diblokir** *(strict RO)* |
| 13 | `jump_to_view3d_object_data_by_name` | Fokus Data / Unhide | Blender GUI (`:9876`) | Rendah | **Diizinkan** | **Diblokir** *(strict RO)* |
| 14 | `get_objects_summary` | Inspeksi Hierarki Scene | Blender GUI (`:9876`) | Sangat Rendah | **Diizinkan** | **Diizinkan** |
| 15 | `get_object_detail_summary` | Inspeksi Detail Objek | Blender GUI (`:9876`) | Sangat Rendah | **Diizinkan** | **Diizinkan** |
| 16 | `get_blendfile_summary_datablocks` | Audit Datablocks Aktif | Blender GUI (`:9876`) | Sangat Rendah | **Diizinkan** | **Diizinkan** |
| 17 | `get_blendfile_summary_missing_files` | Audit Missing Files | Blender GUI (`:9876`) | Sangat Rendah | **Diizinkan** | **Diizinkan** |
| 18 | `get_blendfile_summary_of_linked_libraries` | Audit Linked Libraries | Blender GUI (`:9876`) | Sangat Rendah | **Diizinkan** | **Diizinkan** |
| 19 | `get_blendfile_summary_path_info` | Info Path `.blend` Aktif | Blender GUI (`:9876`) | Sangat Rendah | **Diizinkan** | **Diizinkan** |
| 20 | `get_blendfile_summary_usage_guess` | Analisis Penggunaan File | Blender GUI (`:9876`) | Sangat Rendah | **Diizinkan** | **Diizinkan** |
| 21 | `get_screenshot_of_area_as_image` | Screenshot Area (PNG base64) | Blender GUI (`:9876`) | Sangat Rendah | **Diizinkan** | **Diizinkan** |
| 22 | `get_screenshot_of_window_as_image` | Screenshot Window (PNG base64) | Blender GUI (`:9876`) | Sangat Rendah | **Diizinkan** | **Diizinkan** |
| 23 | `get_screenshot_of_window_as_json` | Layout Window (JSON) | Blender GUI (`:9876`) | Sangat Rendah | **Diizinkan** | **Diizinkan** |
| 24 | `get_python_api_docs` | Baca Docs Python API | Proses `blender-mcp` | Nol | **Diizinkan** | **Diizinkan** |
| 25 | `search_api_docs` | Cari Docs Python API | Proses `blender-mcp` | Nol | **Diizinkan** | **Diizinkan** |
| 26 | `search_manual_docs` | Cari User Manual | Proses `blender-mcp` | Nol | **Diizinkan** | **Diizinkan** |

> [!IMPORTANT] Mengapa Seluruh 6 Tool `*_for_cli` Diblokir Secara Default?
> 1. Tool `*_for_cli` menerima argumen path `.blend` sembarang di disk host dan men-spawn `blender --background <blend_file>`.
> 2. Ini membuka permukaan enumerasi file di luar proyek aktif, risiko *embedded Python script* bila *Auto Run Python Scripts* aktif, serta eksekusi *headless* yang tak terlihat di viewport.
> 3. Untuk sesi interaktif dengan jendela Blender terbuka, 20 tool sisanya sudah mencakup 100% kebutuhan modeling, shader, inspeksi, screenshot, dan dokumentasi.

---

## Alokasi Port, Subdomain & Prasyarat

### 1. Peta Port Loopback Host (Anti-Bentrok)

| Alamat Bind Host | Layanan | Di-forward `agentgateway` via `pasta` | Eksposur LAN/Wi-Fi |
| :--- | :--- | :--- | :--- |
| `127.0.0.1:8001` | Serena MCP (`--strict` / `--wide`) | `http://169.254.1.3:8001/mcp` | `0%` (Loopback-only) |
| `127.0.0.1:8002` | Serena MCP (`--unrestricted`) | `http://169.254.1.3:8002/mcp` | `0%` (Loopback-only) |
| **`127.0.0.1:8003`** | **Official Blender Lab MCP (`blender-mcp-web`)** | **`http://169.254.1.3:8003/`** *(Root `/`)* | **`0%` (Loopback-only)** |
| `127.0.0.1:9876` | Blender 5.1+ Official Add-on Socket | Tidak langsung *(hanya via `blender-mcp`)* | `0%` (Loopback-only) |
| `127.0.0.1:8010` | Keycloak Admin Console (`/admin`) | Tidak *(khusus lokal)* | `0%` (Loopback-only) |
| `127.0.0.1:15000` | `agentgateway` Admin UI | Tidak *(khusus lokal)* | `0%` (Loopback-only) |

Port **`8003`** sengaja menggantikan default `8000` agar tidak bentrok dengan *dev server* lokal (`python -m http.server`, FastAPI, Astro) dan berurutan rapi dengan Serena (`8001`, `8002`).

### 2. Peta Subdomain Cloudflare (Wajib 1-Tingkat)

| Subdomain | Target Cloudflare Tunnel | Fungsi |
| :--- | :--- | :--- |
| `auth.domainanda.com` | `HTTP` → `keycloak:8080` | Login OAuth 2.1 + MFA (WAF blokir `/admin*`) |
| `serena.domainanda.com` | `HTTP` → `agentgateway:3000` | Serena Strict / Wide (`/strict/mcp`) |
| `serena-unrestricted.domainanda.com` | `HTTP` → `agentgateway:3000` | Serena Unrestricted (`/unrestricted/mcp`) |
| **`blender.domainanda.com`** | **`HTTP` → `agentgateway:3000`** | **Official Blender Lab MCP (`/blender/mcp`)** |
| *(Opsional)* `blender-ro.domainanda.com` | `HTTP` → `agentgateway:3000` | Blender Lab Read-Only (`/blender-ro/mcp`) — [Official #3](/id/blog/edge-gateway-blender-lab-mcp-agentgateway-guardrails-cloudflare/) |

### 3. Prasyarat Cepat Sebelum Eksekusi

1. **Stack 1 (`~/app-service/web-mcp/identity`) & Stack 2 (`~/app-service/web-mcp/mcp-edge`)** berjalan normal *(sesuaikan path jika Anda menaruhnya di `~/Documents/app-service/web-mcp/`)*.
2. **Mapping `pasta` aktif:** `ps -ef | grep "[p]asta"` wajib memuat `--map-host-loopback 169.254.1.3`.
3. **Blender 5.1+ Native** terpasang dengan Add-on resmi Blender Lab aktif, **Edit > Preferences > System > Network > Allow Online Access** dicentang, dan **Edit > Preferences > Save & Load > Auto Run Python Scripts** **dimatikan**.
4. **Source `blender_mcp`** sudah di-clone dan perintah uji berikut berjalan normal *(ingat: `pyproject.toml` ada di subfolder `mcp/`)*:
   ```bash
   uv --directory "$HOME/Documents/GitHub/blender_mcp/mcp" run blender-mcp --help
   ```
5. **(GNOME Wayland)** Naikkan batas deteksi hang dari 5 detik menjadi 30 detik agar tidak muncul dialog *"Blender Is Not Responding"* saat shader dikompilasi:
   ```bash
   gsettings set org.gnome.mutter check-alive-timeout 30000
   ```

---

## Lapisan A (Bagian 1): Keycloak 26.1 — IaC & Live Sync Tanpa Reset MFA

> [!WARNING] Peringatan Kritis `--import-realm` (`IGNORE_EXISTING`)
> Karena realm `mcp` sudah eksis di volume PostgreSQL **`identity_kc_pg_data`** (yang menyimpan secret MFA TOTP dan client Serena):
> 1. **JANGAN PERNAH** menjalankan `podman compose down -v` di `identity/` (itu akan menghapus database, MFA TOTP, dan seluruh client Anda).
> 2. Mengedit `realm-mcp.template.json` saja **tidak otomatis menerapkan perubahan ke Keycloak yang sedang berjalan**.
> 3. Oleh karena itu, jalankan **2 langkah wajib berurutan**: perbarui file IaC agar konfigurasi tetap 100% *reproducible*, lalu sinkronkan langsung ke Keycloak live via `kcadm.sh`.

### Langkah 1 — Pembaruan File IaC (`identity/`)

#### 1. Generate Client Secret Khusus Blender di `identity/.env`

Buat secret baru yang terpisah dari `MCP_STRICT_CLIENT_SECRET` dan `MCP_UNRESTRICTED_CLIENT_SECRET` dengan `openssl rand -hex 32`, lalu tambahkan ke bagian bawah `identity/.env`:

```dotenv title="Tambahan pada ~/app-service/web-mcp/identity/.env"
# Client Secret khusus Official Blender Lab MCP
MCP_BLENDER_CLIENT_SECRET=<generate-dengan-openssl-rand-hex-32>
```

#### 2. Tambahkan Scope `mcp:blender` & Client `mcp-blender-client` di `identity/realm-mcp.template.json`

**(a) Di dalam array `"clientScopes": [...]`**, tambahkan objek berikut setelah `mcp:unrestricted`:

```json title="Tambahan clientScopes pada identity/realm-mcp.template.json"
    {
      "name": "mcp:blender",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "true"
      },
      "protocolMappers": [
        {
          "name": "mcp-blender-audience",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-audience-mapper",
          "consentRequired": false,
          "config": {
            "included.custom.audience": "https://blender.domainanda.com/blender/mcp",
            "access.token.claim": "true",
            "id.token.claim": "false"
          }
        }
      ]
    }
```

**(b) Di dalam array `"clients": [...]`**, tambahkan objek berikut setelah `mcp-unrestricted-client`:

```json title="Tambahan clients pada identity/realm-mcp.template.json"
    {
      "clientId": "mcp-blender-client",
      "name": "MCP Blender Lab Client",
      "enabled": true,
      "protocol": "openid-connect",
      "publicClient": false,
      "secret": "${MCP_BLENDER_CLIENT_SECRET}",
      "fullScopeAllowed": false,
      "standardFlowEnabled": true,
      "directAccessGrantsEnabled": false,
      "implicitFlowEnabled": false,
      "serviceAccountsEnabled": false,
      "redirectUris": [
        "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<hash-subdomain-blender>"
      ],
      "webOrigins": [],
      "attributes": {
        "access.token.lifespan": "1800",
        "pkce.code.challenge.method": "S256"
      },
      "defaultClientScopes": [
        "web-origins",
        "acr",
        "profile",
        "roles",
        "basic",
        "email",
        "mcp:blender"
      ],
      "optionalClientScopes": [
        "offline_access"
      ]
    }
```

> [!NOTE] Isolasi Token & Persyaratan Keycloak 26.1
> - `"fullScopeAllowed": false` dan tidak memasukkan `mcp:blender` ke `defaultDefaultClientScopes` level realm memastikan token Serena mustahil dipakai ulang ke `/blender/mcp` dan sebaliknya.
> - Enam *built-in scopes* (`web-origins`, `acr`, `profile`, `roles`, `basic`, `email`) wajib terpasang di `defaultClientScopes` agar claim `sub` tetap terbit.
> - `offline_access` wajib ada di `optionalClientScopes` (dan pada `realmRoles` user Anda) agar Gemini Web tidak ditolak dengan `Invalid scopes: mcp:blender offline_access`.

#### 3. WAJIB: Daftarkan `${MCP_BLENDER_CLIENT_SECRET}` di `identity/render-realm.sh`

Detail kecil yang sering terlewat: `render-realm.sh` membatasi substitusi `envsubst` hanya pada variabel yang didaftarkan secara eksplisit. Tambahkan `${MCP_BLENDER_CLIENT_SECRET}` ke baris `envsubst`:

```bash title="Baris envsubst pada identity/render-realm.sh"
envsubst '${MCP_STRICT_CLIENT_SECRET} ${MCP_UNRESTRICTED_CLIENT_SECRET} ${MCP_BLENDER_CLIENT_SECRET} ${MCP_USERNAME} ${MCP_USER_EMAIL} ${MCP_USER_FIRST_NAME} ${MCP_USER_LAST_NAME} ${MCP_USER_PASSWORD}' \
  < realm-mcp.template.json > import/realm-mcp.json
```

Jalankan render dan pastikan variabel benar-benar ter-expand:

```bash
cd ~/app-service/web-mcp/identity
./render-realm.sh
grep -n 'MCP_BLENDER_CLIENT_SECRET' import/realm-mcp.json || echo "OK: variabel sudah ter-render!"
```

### Langkah 2 — Penerapan Live ke Keycloak yang Sedang Berjalan

#### Metode A (Direkomendasikan — Otomatis via `kcadm.sh`, Pure POSIX `sh`)

> [!IMPORTANT] 2 Temuan Lapangan pada `quay.io/keycloak/keycloak:26.1`
> 1. **Tidak Ada `awk`:** Image resmi Keycloak 26.1 berbasis Red Hat UBI micro tanpa `awk`, sehingga skrip `awk` akan gagal dengan `sh: awk: command not found`. Skrip di bawah memakai pure POSIX `sh` (`while IFS=, read -r`).
> 2. **Filter `--fields` Menyembunyikan Map `attributes`:** Memanggil `kcadm.sh get ... --fields ...,attributes` akan mencetak `"attributes": {}` meskipun PKCE `S256` & TTL `1800` sudah tersimpan. Verifikasi akhir sengaja memanggil `kcadm.sh get clients/$ID -r mcp` **tanpa** `--fields`.
> 3. **Meneruskan Secret Tanpa Argumen CLI:** Dengan `set -a && source .env`, flag `-e MCP_BLENDER_CLIENT_SECRET` (tanpa `=nilai`) meneruskan variabel langsung lewat environment sehingga nilai secret tidak pernah tampil di `ps aux`.

```bash title="Live Sync Keycloak via kcadm.sh (Idempoten, Tanpa Reset MFA)"
cd ~/app-service/web-mcp/identity
set -a && source .env && set +a

BLENDER_DOMAIN="blender.domainanda.com"
export BLENDER_RESOURCE_URL="https://${BLENDER_DOMAIN}/blender/mcp"

podman exec -i \
  -e MCP_BLENDER_CLIENT_SECRET \
  -e BLENDER_RESOURCE_URL \
  keycloak sh -e <<'SH'
KCADM="/opt/keycloak/bin/kcadm.sh"

# 1. Login admin ke realm master (internal container loopback)
$KCADM config credentials \
  --server http://127.0.0.1:8080 \
  --realm master \
  --user "$KC_BOOTSTRAP_ADMIN_USERNAME" \
  --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" >/dev/null

# Helper pure POSIX sh (tanpa awk) untuk mencari UUID scope mcp:blender
find_scope_id() {
  $KCADM get client-scopes -r mcp --fields id,name --format csv --noquotes | while IFS=, read -r id name; do
    if [ "$name" = "mcp:blender" ]; then
      printf '%s\n' "$id"
      break
    fi
  done
}

# 2. Buat Client Scope "mcp:blender" (lewati jika sudah ada)
SCOPE_ID=$(find_scope_id)
if [ -z "$SCOPE_ID" ]; then
  $KCADM create client-scopes -r mcp \
    -s name=mcp:blender \
    -s protocol=openid-connect \
    -s 'attributes."include.in.token.scope"=true'
  SCOPE_ID=$(find_scope_id)
  echo "Created client scope mcp:blender (ID: $SCOPE_ID)"
else
  echo "Client scope mcp:blender already exists (ID: $SCOPE_ID)"
fi

# 3. Pasang Audience Mapper (RFC 8707) pada scope mcp:blender
MAPPER_EXISTS=""
for m in $($KCADM get "client-scopes/$SCOPE_ID/protocol-mappers/models" -r mcp --fields name --format csv --noquotes); do
  if [ "$m" = "mcp-blender-audience" ]; then
    MAPPER_EXISTS="$m"
    break
  fi
done

if [ -z "$MAPPER_EXISTS" ]; then
  $KCADM create "client-scopes/$SCOPE_ID/protocol-mappers/models" -r mcp \
    -s name=mcp-blender-audience \
    -s protocol=openid-connect \
    -s protocolMapper=oidc-audience-mapper \
    -s consentRequired=false \
    -s "config.\"included.custom.audience\"=${BLENDER_RESOURCE_URL}" \
    -s 'config."access.token.claim"=true' \
    -s 'config."id.token.claim"=false'
  echo "Created protocol mapper mcp-blender-audience -> ${BLENDER_RESOURCE_URL}"
else
  echo "Protocol mapper mcp-blender-audience already exists"
fi

# 4. Buat OAuth Client "mcp-blender-client" (redirectUris diisi saat menautkan Gemini Web di Official #4)
CLIENT_ID_UUID=$($KCADM get clients -r mcp -q clientId=mcp-blender-client --fields id --format csv --noquotes)
if [ -z "$CLIENT_ID_UUID" ]; then
  cat <<JSON | $KCADM create clients -r mcp -f -
{
  "clientId": "mcp-blender-client",
  "name": "MCP Blender Lab Client",
  "enabled": true,
  "protocol": "openid-connect",
  "publicClient": false,
  "secret": "${MCP_BLENDER_CLIENT_SECRET}",
  "fullScopeAllowed": false,
  "standardFlowEnabled": true,
  "directAccessGrantsEnabled": false,
  "implicitFlowEnabled": false,
  "serviceAccountsEnabled": false,
  "redirectUris": [],
  "webOrigins": [],
  "attributes": {
    "access.token.lifespan": "1800",
    "pkce.code.challenge.method": "S256"
  },
  "defaultClientScopes": [
    "web-origins",
    "acr",
    "profile",
    "roles",
    "basic",
    "email",
    "mcp:blender"
  ],
  "optionalClientScopes": [
    "offline_access"
  ]
}
JSON
  CLIENT_ID_UUID=$($KCADM get clients -r mcp -q clientId=mcp-blender-client --fields id --format csv --noquotes)
  echo "Created client mcp-blender-client (UUID: $CLIENT_ID_UUID)"
else
  echo "Client mcp-blender-client already exists (UUID: $CLIENT_ID_UUID)"
fi

# 5. Verifikasi full objek client (tanpa --fields agar map attributes tampil lengkap)
$KCADM get "clients/$CLIENT_ID_UUID" -r mcp
SH
```

Pastikan pada output JSON tertera `"fullScopeAllowed": false`, `"pkce.code.challenge.method": "S256"`, `"access.token.lifespan": "1800"`, 6 *built-in scopes* + `mcp:blender` di `defaultClientScopes` (tanpa scope Serena), dan `offline_access` di `optionalClientScopes`.

#### Metode B (Alternatif Manual via Keycloak Admin Console UI)

1. Buka `http://127.0.0.1:8010/admin` → login realm `master` sebagai `admin` → ganti realm kiri atas ke **`mcp`**.
2. **Client scopes → Create client scope:** Name `mcp:blender`, Type **`None`** *(jangan Default)*, Protocol `OpenID Connect`, Include in token scope `ON` → **Save** → tab **Mappers** → **Audience** (`mcp-blender-audience`, Included Custom Audience `https://blender.domainanda.com/blender/mcp`, Access token `ON`, ID token `OFF`).
3. **Clients → Create client:** Client ID `mcp-blender-client`, Client authentication `ON`, hanya centang **Standard flow** → set secret dari `.env` → tab **Advanced** (`PKCE: S256`, `Access Token Lifespan: 30 Minutes`) → tab **Client scopes** (`Full scope allowed: OFF`, tambahkan `mcp:blender` sebagai Default, pastikan 6 built-in scopes Default & `offline_access` Optional).

---

## Langkah Selanjutnya

Fondasi identitas (`mcp:blender`, Audience Mapper, dan `mcp-blender-client`) kini sudah aktif live di Keycloak sekaligus tersinkron di IaC tanpa menyentuh MFA maupun jalur Serena.

Pada **[Official #3: Edge Gateway Blender Lab MCP — Solo.io `agentgateway`, Guardrails & Cloudflare](/id/blog/edge-gateway-blender-lab-mcp-agentgateway-guardrails-cloudflare/)**, kita akan menambahkan rute `/blender/mcp` ke `agentgateway` beserta 2 lapis `mcpGuardrails`, memensiunkan setup `cloudflared` lama, menyiapkan opsi jalur *Read-Only*, dan memverifikasi seluruh gerbang edge sebelum masuk ke wrapper host dan Gemini Web di Official #4.
