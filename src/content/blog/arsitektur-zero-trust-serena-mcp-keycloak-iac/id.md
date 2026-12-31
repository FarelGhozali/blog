---
title: "Arsitektur Zero-Trust Serena MCP: Desain 3 Lapis & Keycloak 26.1 IaC"
seoTitle: "Serena MCP Bagian 2: Arsitektur Zero-Trust & Keycloak"
description: "Bagian 2 seri Serena MCP: peta pertahanan 3 lapis Zero-Trust, diagram OAuth 2.1 RFC 9728, prasyarat replikasi, dan Stack 1 Keycloak 26.1 IaC bebas snowflake."
pubDate: 2026-12-31
lang: "id"
tags: ["mcp", "serena", "security", "zero-trust", "keycloak", "oauth", "podman", "linux", "fedora"]
series: "Serena MCP: Dari Lokal ke Zero-Trust"
seriesOrder: 2
draft: false
---

Pada [Bagian 1: Hubungkan AI Web ke Codebase Lokal via Serena MCP](/id/blog/menghubungkan-gemini-web-ke-codebase-lokal-serena-mcp/), kita telah menyiapkan fondasi lokal (`uv`, LSP, inisialisasi `.serena/`) dan berhasil menjembatani Gemini Web, ChatGPT Web, dan Claude Web ke mesin lokal melalui *Streamable HTTP* serta Cloudflare Tunnel tanpa biaya API tambahan. Namun *baseline* awal tersebut menyimpan satu kompromi serius: *endpoint* MCP terekspos langsung tanpa autentikasi (*naked MCP*), sehingga keamanannya hanya bergantung pada kerahasiaan subdomain dan kedisiplinan mematikan server secara manual.

Begitu sebuah MCP server diberi akses baca-tulis *filesystem* sekaligus eksekusi shell di *workstation* pribadi, ada dua risiko nyata yang tidak dapat diselesaikan oleh subdomain acak:

1. **Akses Tanpa Identitas:** Siapa pun yang menemukan URL *endpoint* bisa langsung memanggil *tool* Serena.
2. **Dampak *Prompt Injection* & Kesalahan Model:** Bahkan pada sesi milik Anda sendiri, instruksi berbahaya yang terselip di *dependency* atau komentar repositori dapat memancing AI membaca `~/.ssh`, mengintip `.env`, atau menjalankan perintah shell di luar folder proyek.

Mulai bagian ini, seri **Serena MCP: Dari Lokal ke Zero-Trust** mendokumentasikan transformasi *baseline* Bagian 1 menjadi sistem yang **100% deklaratif (*Infrastructure as Code*)**, bebas *snowflake setup*, berbiaya operasional **Rp0** (tanpa VPS), mempertahankan Serena terkunci di **`127.0.0.1`** (**0% eksposur LAN/Wi-Fi**, tanpa `firewalld`), dan memisahkan mode kerja harian dari mode *break-glass* secara ketat:

- **[Bagian 1](/id/blog/menghubungkan-gemini-web-ke-codebase-lokal-serena-mcp/):** Fondasi lokal (`uv` + Python 3.14, LSP, `serena project create`, *Streamable HTTP*, dan Cloudflare Tunnel dasar).
- **Bagian 2 (Artikel ini):** Peta pertahanan 3 lapis (*first principles*), diagram arsitektur & OAuth 2.1 RFC 9728, prasyarat + checklist replikasi, serta **Stack 1 (`identity/` — Keycloak 26.1 + PostgreSQL IaC)**.
- **[Bagian 3](/id/blog/edge-gateway-serena-mcp-agentgateway-cloudflare-podman-loopback/):** Isolasi *host-loopback* Rootless Podman (`pasta --map-host-loopback`), **Stack 2 (`mcp-edge/` — Solo.io `agentgateway` v1.9 + `cloudflared`)**, dan routing 3 subdomain Cloudflare Tunnel + WAF blokir `/admin`.
- **[Bagian 4](/id/blog/sandbox-bwrap-serena-mcp-integrasi-gemini-runbook-day2/):** **Unit 3 (`bwrap` 3 mode)** + panduan berganti mode, integrasi Gemini Web (multi-subdomain & multi-`redirectUris`), runbook operasional *Day-2*, serta matriks 14 *troubleshooting* nyata.

> [!NOTE] Lingkungan Referensi
> Seluruh konfigurasi dalam seri ini diuji langsung di **Fedora Linux** dengan **Rootless Podman 5.3+** (`netavark` + `pasta`, `podman compose`, label SELinux `:ro,Z`), **Keycloak 26.1**, **Solo.io `agentgateway` `1.9.0-alpha.2`**, **Cloudflare Tunnel + WAF**, dan **Bubblewrap (`bwrap`)**. Serena tetap dijalankan **native di host** (bukan di dalam kontainer) agar dapat memanggil *binary* LSP lokal (`gopls`, `pyright`, `typescript-language-server`, `@astrojs/language-server`).

---

## Peta 3 Lapisan Keamanan (First Principles)

Secara *First Principles*, pengamanan *remote* MCP server terdiri atas **3 lapisan pertahanan**. Dalam arsitektur ini, kita secara sadar memperkuat **Lapisan A** dan **Lapisan C** secara maksimal, sementara **Lapisan B** tetap memakai jalur Cloudflare Tunnel agar biaya tetap **Rp0** tanpa perlu merawat VPS publik.

> [!IMPORTANT] Modularitas Antar Lapisan
> Pemisahan 3 lapisan ini membuat infrastruktur tetap modular. Jika suatu saat Anda membutuhkan eksekusi *tool* di atas batas *timeout* ~100 detik milik Cloudflare Edge, Anda cukup mengganti **Lapisan B** saja (misalnya ke VPS + WireGuard) tanpa menyentuh konfigurasi autentikasi di Lapisan A maupun isolasi OS di Lapisan C.

| Lapisan | Pertanyaan yang Dijawab | Status di Seri Ini | Komponen yang Digunakan | Kapan Perlu Di-upgrade? |
| :--- | :--- | :--- | :--- | :--- |
| **Lapisan A: Autentikasi & Gateway** | *"Siapa yang boleh masuk dan tool/argumen apa yang boleh dipanggil?"* | **Aktif & Diperkuat** | **Keycloak 26.1 (IaC JSON)** (OAuth 2.1 + PKCE `S256` + MFA TOTP) + **Solo.io `agentgateway`** (Validasi JWT/Audience, CEL `require`, `mcpGuardrails`) | Sudah berstandar kuat; cukup rutin memperbarui *image*. |
| **Lapisan B: Transport & Jaringan** | *"Lewat pipa apa trafik bergerak dari internet ke mesin lokal?"* | **Standar (Eksisting + WAF)** | **Cloudflare Tunnel** (`cloudflared` **tanpa** `network_mode: host`) + Cloudflare WAF blokir `/admin` | Ganti ke **VPS + WireGuard** hanya jika butuh *timeout* >100 detik atau kontrol penuh *raw log* jaringan. |
| **Lapisan C: Isolasi OS & Kapabilitas** | *"Jika sesi sah terkena prompt injection atau salah perintah, apa yang bisa dirusak?"* | **Aktif & Diperkuat** | **Loopback-only `127.0.0.1`** (via `pasta --map-host-loopback 169.254.1.3`) + **Bubblewrap (`bwrap`)** 3 profil (`--strict`, `--wide`, `--unrestricted`) | Naikkan ke **VM / MicroVM** hanya jika menangani kode rahasia bertingkat tinggi. |

---

## Arsitektur Sistem & Alur Autentikasi

### Topologi 3 Unit Terpisah

Sistem dipisah menjadi 3 unit berdasarkan *state* dan siklus hidupnya: **Stack 1 (`identity`)** yang *stateful*, **Stack 2 (`mcp-edge`)** yang *stateless*, dan **Unit 3 (Host Terminal)** yang *ephemeral* (hanya menyala saat sesi *coding* aktif).

```mermaid
flowchart TD
    subgraph Cloud["Cloud & Edge (Lapisan B)"]
        WEB["Web AI Client<br/>(Gemini / ChatGPT / Claude Web)"]
        CF["Cloudflare Edge + WAF<br/>(Blokir auth.domainanda.com/admin*)"]
    end

    subgraph Stack2["Stack 2: mcp-edge (Rootless Podman - Stateless)"]
        CFD["cloudflared<br/>(Bridge Network: mcp-edge-net)"]
        AGW["Solo.io agentgateway (Rust)<br/>OAuth 2.1 + Audience + CEL Require + mcpGuardrails"]
    end

    subgraph Stack1["Stack 1: identity (Podman - Persistent)"]
        KC["Keycloak 26.1 (IaC --import-realm)<br/>MFA Wajib + PKCE S256 + 2 Scope & Audience Terisolasi"]
        PG[("PostgreSQL 16")]
    end

    subgraph Host["Unit 3: Terminal Host Linux (Lapisan C - Ephemeral)"]
        LO["Kernel Loopback 127.0.0.1<br/>(pasta --map-host-loopback 169.254.1.3;<br/>0% eksposur LAN/Wi-Fi tanpa firewalld)"]
        BWRAP1["bwrap --strict / --wide<br/>Serena MCP (127.0.0.1:8001)"]
        BWRAP2["bwrap --unrestricted (TTL 30m)<br/>Serena MCP (127.0.0.1:8002)"]
        PROJ["Folder Proyek / OS"]
    end

    WEB -->|"HTTPS"| CF
    CF -->|"Tunnel: auth.domainanda.com"| CFD
    CF -->|"Tunnel: serena.domainanda.com &<br/>serena-unrestricted.domainanda.com"| CFD
    CFD -->|"Hanya /realms/* (Tanpa /admin)"| KC
    KC --> PG
    CFD -->|"Route /strict/mcp, /unrestricted/mcp & /.well-known/*"| AGW
    AGW -.->|"Fetch JWKS (Internal identity-net)"| KC
    AGW -->|"TCP -> 169.254.1.3:8001<br/>(Scope: mcp:strict + aud)"| LO
    AGW -->|"TCP -> 169.254.1.3:8002<br/>(Scope: mcp:unrestricted + aud)"| LO
    LO --> BWRAP1
    LO --> BWRAP2
    BWRAP1 -->|"Akses Terbatas + Secret Masking"| PROJ
    BWRAP2 -->|"Break-Glass (Auto-Kill 30m)"| PROJ
```

### Alur Autentikasi OAuth 2.1 & Validasi Scope

Protokol MCP modern memanfaatkan **RFC 9728 (OAuth Protected Resource Metadata)** agar klien AI Web menemukan *authorization server* dan daftar *scope* secara otomatis:

```mermaid
sequenceDiagram
    autonumber
    participant AI as Web AI Client (Gemini Web)
    participant AGW as Solo.io agentgateway
    participant KC as Keycloak (MFA)
    participant SRN as Serena MCP (127.0.0.1 Host)

    AI->>AGW: POST /strict/mcp (Tanpa Token)
    AGW-->>AI: HTTP 401 Unauthorized + WWW-Authenticate (RFC 9728)
    AI->>AGW: GET /.well-known/oauth-protected-resource/strict/mcp
    AGW-->>AI: Protected Resource Metadata (scopes_supported: mcp:strict)
    AI->>AGW: GET /.well-known/oauth-authorization-server/strict/mcp
    AGW-->>AI: AS Metadata (proxy dari Keycloak OIDC Discovery)
    AI->>KC: OAuth 2.1 Authorization Code + PKCE S256 (Client ID & Secret)
    Note over AI,KC: User login di browser + Verifikasi MFA (TOTP)
    KC-->>AI: Access Token (JWT: sub, aud=/strict/mcp, scope=mcp:strict offline_access)
    AI->>AGW: POST /strict/mcp (Authorization: Bearer JWT)
    AGW->>AGW: Verifikasi JWT (JWKS + iss + aud), mcpAuthorization (require), & mcpGuardrails (.env/.ssh)
    AGW->>SRN: Forward Streamable HTTP via 169.254.1.3:8001 -> 127.0.0.1:8001 (Host: localhost:8001)
    SRN-->>AGW: Response JSON-RPC / SSE
    AGW-->>AI: Stream Response
```

### Peta Struktur Direktori

```text
~/app-service/web-mcp/
├── identity/                         # Stack 1: Persistent & Stateful (IaC) -> Bagian 2
│   ├── compose.yml
│   ├── .env                          # Rahasia lokal (JANGAN di-commit ke Git)
│   ├── realm-mcp.template.json       # Deklarasi Realm, Scope, Client, & User
│   ├── render-realm.sh               # Skrip render template -> import/realm-mcp.json
│   └── import/
│       └── realm-mcp.json            # Hasil render (mode 640, JANGAN di-commit)
└── mcp-edge/                         # Stack 2: Stateless Edge -> Bagian 3
    ├── compose.yml
    ├── config.yaml                   # Konfigurasi Solo.io agentgateway
    └── .env                          # Berisi TUNNEL_TOKEN & SESSION_KEY

~/.config/containers/
└── containers.conf                   # Mapping pasta: 169.254.1.3 -> 127.0.0.1 host -> Bagian 3

~/.local/bin/
└── serena-mcp                        # Unit 3: Skrip wrapper bwrap 3 mode -> Bagian 4
```

---

## Prasyarat & Panduan Replikasi Dari Nol

### 1. Paket yang Dibutuhkan

Pastikan paket berikut tersedia di sistem Linux Anda:

- **Podman 5.3+** (`netavark` + `pasta`) & `podman compose` (`docker-compose` plugin atau `podman-compose`)
- **`gettext`** (menyediakan `envsubst`), **`python3`**, **`openssl`**, **`curl`**, dan **`bubblewrap`** (`bwrap`)
- **`uv`** + **`serena`** dengan interpreter Python 3.14 terkelola (jika memakai Fedora 45 / Python 3.15+, lihat post-mortem [memperbaiki Serena MCP pasca upgrade Fedora](/id/blog/memperbaiki-serena-mcp-rusak-upgrade-fedora-python/))
- **Akun Cloudflare** dengan 1 domain aktif + token **Cloudflare Tunnel**

```bash title="Instalasi Prasyarat di Fedora Linux"
sudo dnf install -y podman podman-compose gettext python3 openssl curl bubblewrap

# Jika uv & serena belum terpasang (pin Python 3.14 terkelola agar tahan upgrade OS):
curl -LsSf https://astral.sh/uv/install.sh | sh
uv python install 3.14
uv tool install --python 3.14 --managed-python --from git+https://github.com/oraios/serena serena-agent
```

Pastikan `~/.local/bin` terdaftar di `$PATH` shell Anda agar perintah `serena` dan `serena-mcp` langsung dikenali.

### 2. Urutan Eksekusi (Fresh Install Checklist)

Ikuti urutan ini secara persis saat membangun dari nol di mesin baru agar berjalan mulus sejak percobaan pertama:

1. **Buat `~/.config/containers/containers.conf` terlebih dahulu** (dibahas detail di [Bagian 3](/id/blog/edge-gateway-serena-mcp-agentgateway-cloudflare-podman-loopback/)) **sebelum** menyalakan kontainer pertama kali agar `pasta` langsung memuat `--map-host-loopback 169.254.1.3` tanpa perlu *restart* Podman Desktop.
2. **Buat struktur direktori proyek:**
   ```bash
   mkdir -p ~/app-service/web-mcp/identity/import \
            ~/app-service/web-mcp/mcp-edge \
            ~/.local/bin ~/.config/containers
   ```
3. **Siapkan dan jalankan Stack 1 (`identity/`, di bawah):** buat `.env`, `realm-mcp.template.json`, `render-realm.sh`, `compose.yml` → jalankan `./render-realm.sh` → `podman compose up -d` → tunggu 15–30 detik hingga Keycloak selesai *boot* pertama.
4. **Siapkan dan jalankan Stack 2 (`mcp-edge/`, Bagian 3):** buat `.env`, `config.yaml`, `compose.yml` → `podman compose up -d`.
5. **Atur Cloudflare Tunnel & WAF (Bagian 3):** daftarkan 3 subdomain 1-tingkat (`auth.`, `serena.`, `serena-unrestricted.`) dan aktifkan aturan WAF pemblokiran `/admin`.
6. **Pasang skrip wrapper `~/.local/bin/serena-mcp` (Bagian 4):** `chmod +x` lalu jalankan `serena-mcp /path/ke/proyek`.
7. **Hubungkan Gemini Web (Bagian 4):** ketik URL subdomain final terlebih dahulu, salin *redirect URI* uniknya ke Keycloak, lalu selesaikan login OAuth + pendaftaran MFA TOTP.

### 3. Daftar Nilai yang Wajib Disesuaikan Saat Replikasi

| Item Placeholder di Seri Ini | Yang Wajib Diganti | Lokasi File |
| :--- | :--- | :--- |
| `auth.domainanda.com` | Subdomain Auth milik Anda | `identity/.env`, `mcp-edge/config.yaml`, Cloudflare Tunnel & WAF |
| `serena.domainanda.com` & `serena-unrestricted.domainanda.com` | 2 subdomain MCP **1-tingkat** milik Anda (dipisah agar tidak ditolak Gemini Web) | `identity/realm-mcp.template.json`, `mcp-edge/config.yaml`, Cloudflare Tunnel |
| Semua *password* & *client secret* | Generate baru via `openssl rand -hex 32` | `identity/.env` |
| `MCP_USERNAME`, `MCP_USER_EMAIL`, `MCP_USER_FIRST_NAME`, `MCP_USER_LAST_NAME` | Identitas akun login Anda di realm `mcp` | `identity/.env` |
| `TUNNEL_TOKEN` & `SESSION_KEY` | Token Cloudflare Tunnel Anda + `openssl rand -hex 32` baru | `mcp-edge/.env` |
| `redirectUris` (`<hash-subdomain-...>`) | URI unik per **(akun Google + subdomain MCP)** — salin dari form Gemini Web atau `podman logs keycloak` | `identity/realm-mcp.template.json` + update via `kcadm.sh` |
| `~/app-service` | Folder tempat konfigurasi infrastruktur ini disimpan (untuk *secret masking* `--wide`) | `~/.local/bin/serena-mcp` |

---

## Stack 1: Identity Provider IaC (`identity/`)

Mengonfigurasi realm, *client scope*, dan *protocol mapper* secara manual lewat klik-klik Admin Console sangat rentan menjadi *snowflake setup* yang sulit dibangun ulang. Dengan menggabungkan `--import-realm`, template JSON deklaratif, dan variabel rahasia terpisah di `.env`, seluruh lapisan identitas dapat direplikasi secara identik kapan saja.

### 1. Konfigurasi Environment (`identity/.env`)

Generate setiap *password* dan *client secret* secara terpisah dengan `openssl rand -hex 32`:

```dotenv title="identity/.env"
# Database & Bootstrap Admin (khusus realm master di 127.0.0.1:8010/admin)
POSTGRES_DB=keycloak
POSTGRES_USER=keycloak
POSTGRES_PASSWORD=<generate-dengan-openssl-rand-hex-32>

KC_BOOTSTRAP_ADMIN_USERNAME=admin
KC_BOOTSTRAP_ADMIN_PASSWORD=<generate-dengan-openssl-rand-hex-32>

# Domain Publik Khusus Auth (WAJIB tanpa /mcp dan tanpa slash di akhir)
KC_HOSTNAME=https://auth.domainanda.com

# Kredensial User Pribadi di Realm "mcp" (dipakai saat login OAuth dari AI Web)
MCP_USERNAME=username-anda
MCP_USER_EMAIL=email@domainanda.com
MCP_USER_FIRST_NAME=NamaDepan
MCP_USER_LAST_NAME=NamaBelakang
MCP_USER_PASSWORD=<password-kuat-user-mcp-anda>

# Client Secrets (WAJIB berbeda antara jalur strict dan unrestricted)
MCP_STRICT_CLIENT_SECRET=<generate-dengan-openssl-rand-hex-32>
MCP_UNRESTRICTED_CLIENT_SECRET=<generate-dengan-openssl-rand-hex-32>
```

### 2. Memahami 3 Jebakan Kritis `--import-realm` di Keycloak 26.1

Sebelum menyalin template JSON di bawah, pahami **tiga perilaku penting Keycloak 26.1** yang sering menyebabkan integrasi OAuth 2.1 MCP gagal secara diam-diam:

> [!WARNING] 3 Jebakan Kritis `--import-realm` Keycloak 26.1
> 1. **Hilangnya Claim `sub` Jika `clientScopes` Ditulis Sebagian:** Saat file JSON impor menyertakan array `"clientScopes"`, Keycloak **tidak lagi membuat scope bawaan secara otomatis**. Mulai Keycloak 25+, mapper `oidc-sub-mapper` berpindah ke scope bawaan **`basic`**. Tanpa menyertakan 6 *built-in scopes* (`basic`, `acr`, `web-origins`, `profile`, `email`, `roles`), access token JWT akan terbit **tanpa claim `sub`** dan gagal divalidasi oleh klien/gateway.
> 2. **Isolasi Scope & Audience (RFC 8707):** Scope `mcp:strict` dan `mcp:unrestricted` sengaja **tidak** dimasukkan ke `defaultDefaultClientScopes` level realm, sementara kedua client menyetel `"fullScopeAllowed": false` dan `"pkce.code.challenge.method": "S256"`. Masing-masing scope membawa `oidc-audience-mapper` yang mengunci claim `aud` secara eksak ke URL *endpoint*-nya (`.../strict/mcp` vs `.../unrestricted/mcp`) sehingga token *strict* mustahil dipakai ulang pada *endpoint unrestricted*.
> 3. **Scope & Role `offline_access` Wajib untuk Gemini Web:** Gemini Web secara otomatis meminta scope `offline_access` agar bisa memperbarui sesi memakai *refresh token*. Jika `offline_access` tidak tercantum di `optionalClientScopes` client **dan** di `realmRoles` user, proses *account linking* mental kembali dengan galat `Invalid scopes: mcp:strict offline_access`.

Selain itu, menyertakan `email`, `firstName`, dan `lastName` langsung di definisi user membuat layar *Update Account Information* bawaan fitur *User Profile* Keycloak 26 terlewati otomatis pada login perdana.

### 3. Template Realm Deklaratif (`identity/realm-mcp.template.json`)

```json title="identity/realm-mcp.template.json"
{
  "realm": "mcp",
  "enabled": true,
  "registrationAllowed": false,
  "resetPasswordAllowed": false,
  "defaultDefaultClientScopes": [
    "web-origins",
    "acr",
    "profile",
    "roles",
    "basic",
    "email"
  ],
  "defaultOptionalClientScopes": [
    "offline_access"
  ],
  "clientScopes": [
    {
      "name": "basic",
      "description": "OpenID Connect scope for add all basic claims to the token",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "false",
        "display.on.consent.screen": "false"
      },
      "protocolMappers": [
        {
          "name": "sub",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-sub-mapper",
          "consentRequired": false,
          "config": {
            "introspection.token.claim": "true",
            "access.token.claim": "true"
          }
        },
        {
          "name": "auth_time",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-usersessionmodel-note-mapper",
          "consentRequired": false,
          "config": {
            "user.session.note": "AUTH_TIME",
            "id.token.claim": "true",
            "introspection.token.claim": "true",
            "access.token.claim": "true",
            "claim.name": "auth_time",
            "jsonType.label": "long"
          }
        }
      ]
    },
    {
      "name": "acr",
      "description": "OpenID Connect scope for add acr (authentication context class reference) to the token",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "false",
        "display.on.consent.screen": "false"
      },
      "protocolMappers": [
        {
          "name": "acr loa level",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-acr-mapper",
          "consentRequired": false,
          "config": {
            "id.token.claim": "true",
            "access.token.claim": "true",
            "introspection.token.claim": "true"
          }
        }
      ]
    },
    {
      "name": "web-origins",
      "description": "OpenID Connect scope for add allowed web origins to the access token",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "false",
        "consent.screen.text": "",
        "display.on.consent.screen": "false"
      },
      "protocolMappers": [
        {
          "name": "allowed web origins",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-allowed-origins-mapper",
          "consentRequired": false,
          "config": {
            "access.token.claim": "true",
            "introspection.token.claim": "true"
          }
        }
      ]
    },
    {
      "name": "profile",
      "description": "OpenID Connect built-in scope: profile",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "true",
        "consent.screen.text": "${profileScopeConsentText}",
        "display.on.consent.screen": "true"
      },
      "protocolMappers": [
        {
          "name": "username",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-usermodel-attribute-mapper",
          "consentRequired": false,
          "config": {
            "introspection.token.claim": "true",
            "userinfo.token.claim": "true",
            "user.attribute": "username",
            "id.token.claim": "true",
            "access.token.claim": "true",
            "claim.name": "preferred_username",
            "jsonType.label": "String"
          }
        },
        {
          "name": "full name",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-full-name-mapper",
          "consentRequired": false,
          "config": {
            "id.token.claim": "true",
            "introspection.token.claim": "true",
            "access.token.claim": "true",
            "userinfo.token.claim": "true"
          }
        }
      ]
    },
    {
      "name": "email",
      "description": "OpenID Connect built-in scope: email",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "true",
        "consent.screen.text": "${emailScopeConsentText}",
        "display.on.consent.screen": "true"
      },
      "protocolMappers": [
        {
          "name": "email",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-usermodel-attribute-mapper",
          "consentRequired": false,
          "config": {
            "introspection.token.claim": "true",
            "userinfo.token.claim": "true",
            "user.attribute": "email",
            "id.token.claim": "true",
            "access.token.claim": "true",
            "claim.name": "email",
            "jsonType.label": "String"
          }
        },
        {
          "name": "email verified",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-usermodel-property-mapper",
          "consentRequired": false,
          "config": {
            "introspection.token.claim": "true",
            "userinfo.token.claim": "true",
            "user.attribute": "emailVerified",
            "id.token.claim": "true",
            "access.token.claim": "true",
            "claim.name": "email_verified",
            "jsonType.label": "boolean"
          }
        }
      ]
    },
    {
      "name": "roles",
      "description": "OpenID Connect scope for add user roles to the access token",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "false",
        "consent.screen.text": "${rolesScopeConsentText}",
        "display.on.consent.screen": "true"
      },
      "protocolMappers": [
        {
          "name": "realm roles",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-usermodel-realm-role-mapper",
          "consentRequired": false,
          "config": {
            "user.attribute": "foo",
            "introspection.token.claim": "true",
            "access.token.claim": "true",
            "claim.name": "realm_access.roles",
            "jsonType.label": "String",
            "multivalued": "true"
          }
        },
        {
          "name": "client roles",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-usermodel-client-role-mapper",
          "consentRequired": false,
          "config": {
            "user.attribute": "foo",
            "introspection.token.claim": "true",
            "access.token.claim": "true",
            "claim.name": "resource_access.${client_id}.roles",
            "jsonType.label": "String",
            "multivalued": "true"
          }
        },
        {
          "name": "audience resolve",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-audience-resolve-mapper",
          "consentRequired": false,
          "config": {
            "introspection.token.claim": "true",
            "access.token.claim": "true"
          }
        }
      ]
    },
    {
      "name": "mcp:strict",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "true"
      },
      "protocolMappers": [
        {
          "name": "mcp-strict-audience",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-audience-mapper",
          "consentRequired": false,
          "config": {
            "included.custom.audience": "https://serena.domainanda.com/strict/mcp",
            "access.token.claim": "true",
            "id.token.claim": "false"
          }
        }
      ]
    },
    {
      "name": "mcp:unrestricted",
      "protocol": "openid-connect",
      "attributes": {
        "include.in.token.scope": "true"
      },
      "protocolMappers": [
        {
          "name": "mcp-unrestricted-audience",
          "protocol": "openid-connect",
          "protocolMapper": "oidc-audience-mapper",
          "consentRequired": false,
          "config": {
            "included.custom.audience": "https://serena-unrestricted.domainanda.com/unrestricted/mcp",
            "access.token.claim": "true",
            "id.token.claim": "false"
          }
        }
      ]
    }
  ],
  "clients": [
    {
      "clientId": "mcp-strict-client",
      "name": "MCP Strict Client",
      "enabled": true,
      "protocol": "openid-connect",
      "publicClient": false,
      "secret": "${MCP_STRICT_CLIENT_SECRET}",
      "fullScopeAllowed": false,
      "standardFlowEnabled": true,
      "directAccessGrantsEnabled": false,
      "implicitFlowEnabled": false,
      "serviceAccountsEnabled": false,
      "redirectUris": [
        "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<hash-subdomain-strict>"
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
        "mcp:strict"
      ],
      "optionalClientScopes": [
        "offline_access"
      ]
    },
    {
      "clientId": "mcp-unrestricted-client",
      "name": "MCP Unrestricted Client",
      "enabled": true,
      "protocol": "openid-connect",
      "publicClient": false,
      "secret": "${MCP_UNRESTRICTED_CLIENT_SECRET}",
      "fullScopeAllowed": false,
      "standardFlowEnabled": true,
      "directAccessGrantsEnabled": false,
      "implicitFlowEnabled": false,
      "serviceAccountsEnabled": false,
      "redirectUris": [
        "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<hash-subdomain-unrestricted>"
      ],
      "webOrigins": [],
      "attributes": {
        "access.token.lifespan": "900",
        "pkce.code.challenge.method": "S256"
      },
      "defaultClientScopes": [
        "web-origins",
        "acr",
        "profile",
        "roles",
        "basic",
        "email",
        "mcp:unrestricted"
      ],
      "optionalClientScopes": [
        "offline_access"
      ]
    }
  ],
  "users": [
    {
      "username": "${MCP_USERNAME}",
      "email": "${MCP_USER_EMAIL}",
      "emailVerified": true,
      "firstName": "${MCP_USER_FIRST_NAME}",
      "lastName": "${MCP_USER_LAST_NAME}",
      "enabled": true,
      "realmRoles": [
        "offline_access"
      ],
      "requiredActions": [
        "CONFIGURE_TOTP"
      ],
      "credentials": [
        {
          "type": "password",
          "value": "${MCP_USER_PASSWORD}",
          "temporary": false
        }
      ]
    }
  ]
}
```

### 4. Skrip Render Template (`identity/render-realm.sh`)

Skrip ini hanya mengganti variabel eksplisit dari `.env` (menjaga variabel internal Keycloak seperti `${client_id}` atau `${profileScopeConsentText}` tetap utuh), memvalidasi JSON, membersihkan field profil opsional jika kosong, dan menetapkan **`chmod 640`**—bukan `600` (yang gagal dibaca UID `1000` Keycloak pada Rootless Podman) dan bukan `644` (*world-readable* di host):

```bash title="identity/render-realm.sh"
#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
mkdir -p import
set -a && source .env && set +a

export MCP_USER_EMAIL="${MCP_USER_EMAIL:-}"
export MCP_USER_FIRST_NAME="${MCP_USER_FIRST_NAME:-}"
export MCP_USER_LAST_NAME="${MCP_USER_LAST_NAME:-}"

envsubst '${MCP_STRICT_CLIENT_SECRET} ${MCP_UNRESTRICTED_CLIENT_SECRET} ${MCP_USERNAME} ${MCP_USER_EMAIL} ${MCP_USER_FIRST_NAME} ${MCP_USER_LAST_NAME} ${MCP_USER_PASSWORD}' \
  < realm-mcp.template.json > import/realm-mcp.json

# Hapus field profil opsional jika kosong, sekaligus validasi struktur JSON
python3 - <<'PY'
import json
path = "import/realm-mcp.json"
with open(path, "r", encoding="utf-8") as f:
    data = json.load(f)
for u in data.get("users", []):
    if not u.get("email"):
        u.pop("email", None)
        u.pop("emailVerified", None)
    if not u.get("firstName"):
        u.pop("firstName", None)
    if not u.get("lastName"):
        u.pop("lastName", None)
with open(path, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
PY

chmod 640 import/realm-mcp.json
echo "Berhasil render: import/realm-mcp.json (JSON valid, mode 640)"
```

Beri izin eksekusi:

```bash
chmod +x ~/app-service/web-mcp/identity/render-realm.sh
```

### 5. Podman Compose Stack Identity (`identity/compose.yml`)

Perhatikan tiga detail hardening pada berkas *compose* berikut:
- `postgres` diisolasi pada network `kc-internal` (`internal: true`) dan dilengkapi `healthcheck` `pg_isready` agar Keycloak tidak *crash* saat *boot* awal.
- Bind-mount `./import` memakai label SELinux **`:ro,Z`** agar aman di Fedora Linux.
- Port Admin Console hanya di-publish ke **`127.0.0.1:8010:8080`**, terpisah dari `KC_HOSTNAME` publik.

```yaml title="identity/compose.yml"
services:
  postgres:
    image: postgres:16-alpine
    container_name: kc-postgres
    restart: unless-stopped
    environment:
      POSTGRES_DB: ${POSTGRES_DB}
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
    volumes:
      - kc_pg_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER} -d ${POSTGRES_DB}"]
      interval: 5s
      timeout: 5s
      retries: 10
    networks:
      - kc-internal

  keycloak:
    image: quay.io/keycloak/keycloak:26.1
    container_name: keycloak
    restart: unless-stopped
    command: ["start", "--import-realm"]
    environment:
      KC_DB: postgres
      KC_DB_URL: jdbc:postgresql://postgres:5432/${POSTGRES_DB}
      KC_DB_USERNAME: ${POSTGRES_USER}
      KC_DB_PASSWORD: ${POSTGRES_PASSWORD}
      KC_BOOTSTRAP_ADMIN_USERNAME: ${KC_BOOTSTRAP_ADMIN_USERNAME}
      KC_BOOTSTRAP_ADMIN_PASSWORD: ${KC_BOOTSTRAP_ADMIN_PASSWORD}
      KC_HOSTNAME: ${KC_HOSTNAME}
      KC_HOSTNAME_ADMIN: "http://127.0.0.1:8010"
      KC_HOSTNAME_BACKCHANNEL_DYNAMIC: "true"
      KC_PROXY_HEADERS: xforwarded
      KC_HTTP_ENABLED: "true"
    ports:
      # Panel /admin HANYA diakses lewat localhost mesin Anda
      - "127.0.0.1:8010:8080"
    volumes:
      - ./import:/opt/keycloak/data/import:ro,Z
    depends_on:
      postgres:
        condition: service_healthy
    networks:
      - kc-internal
      - identity-net

volumes:
  kc_pg_data:

networks:
  kc-internal:
    internal: true
  identity-net:
    name: identity-net
    driver: bridge
```

### 6. Menjalankan & Memverifikasi Stack 1

Render berkas impor dan nyalakan PostgreSQL + Keycloak:

```bash
cd ~/app-service/web-mcp/identity
./render-realm.sh
podman compose up -d --force-recreate
```

Tunggu sekitar 15–30 detik pada *boot* perdana, lalu verifikasi bahwa `kc-postgres` berstatus `healthy` dan dokumen OIDC Discovery realm `mcp` sudah aktif:

```bash
podman ps --filter "name=kc-postgres|keycloak"
curl -s http://127.0.0.1:8010/realms/mcp/.well-known/openid-configuration | python3 -m json.tool | head -n 15
```

Pastikan field `"issuer"` mengarah ke `"https://auth.domainanda.com/realms/mcp"`.

> [!NOTE] Perilaku `--import-realm` (`IGNORE_EXISTING`)
> Keycloak hanya mengimpor `realm-mcp.json` apabila realm `mcp` belum eksis di PostgreSQL. Setiap kali Anda mengubah `identity/.env`, jalankan `podman compose up -d --force-recreate`. Namun untuk perubahan konfigurasi di dalam realm `mcp` setelah boot pertama (seperti menambah `redirectUris`), lakukan pembaruan lewat Admin UI (`127.0.0.1:8010/admin`) atau CLI `kcadm.sh`, lalu sinkronkan balik ke `realm-mcp.template.json` agar dokumentasi IaC tetap cocok 1-ke-1.

---

Fondasi identitas OAuth 2.1 + MFA kini sudah berdiri penuh secara deklaratif pada jaringan internal `identity-net`. Pada **[Bagian 3: MCP Edge Gateway, Cloudflare WAF & Isolasi Loopback Rootless Podman](/id/blog/edge-gateway-serena-mcp-agentgateway-cloudflare-podman-loopback/)**, kita akan memasang Solo.io `agentgateway` beserta CEL *authorization* & *guardrails*, merutekan 3 subdomain Cloudflare Tunnel + WAF blokir `/admin`, dan memetakan *host-loopback* Rootless Podman agar Serena tetap 100% terkunci di `127.0.0.1`.
