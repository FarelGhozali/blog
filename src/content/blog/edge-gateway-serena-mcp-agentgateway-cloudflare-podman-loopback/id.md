---
title: "MCP Edge Gateway: Solo.io agentgateway, Cloudflare WAF & Loopback Rootless Podman"
seoTitle: "Serena MCP Bagian 3: agentgateway, WAF & Podman"
description: "Bagian 3 seri Serena MCP: Solo.io agentgateway v1.9 CEL & guardrails, 3 subdomain Cloudflare Tunnel + WAF, dan pasta host-loopback Podman tanpa firewalld."
pubDate: 2026-12-31
lang: "id"
tags: ["mcp", "serena", "security", "zero-trust", "cloudflare-tunnel", "podman", "networking", "linux", "fedora"]
series: "Serena MCP: Dari Lokal ke Zero-Trust"
seriesOrder: 3
draft: false
---

Pada [Bagian 2](/id/blog/arsitektur-zero-trust-serena-mcp-keycloak-iac/), kita telah merancang model keamanan 3 lapis dan mendirikan **Stack 1 (`identity/`)** berbasis Keycloak 26.1 + PostgreSQL secara deklaratif di jaringan internal `identity-net`. Namun *identity provider* saja belum cukup—kita membutuhkan gerbang *edge* yang memverifikasi setiap JWT, menegakkan kebijakan per-*tool* secara *fail-closed*, menyaring argumen sensitif, serta meneruskan paket dari kontainer *bridge* ke proses Serena di host tanpa membuka satu *port* pun ke jaringan lokal.

Artikel ketiga dalam seri **Serena MCP: Dari Lokal ke Zero-Trust** ini membedah tuntas tiga komponen inti di perbatasan jaringan tersebut:

1. **Isolasi Loopback Host di Rootless Podman (`pasta --map-host-loopback`):** Cara membuat kontainer menjangkau `127.0.0.1` host secara langsung—**0% eksposur LAN/Wi-Fi** dan **tanpa aturan `firewalld`**.
2. **Stack 2 (`mcp-edge/` — Solo.io `agentgateway` `1.9.0-alpha.2` + `cloudflared`):** Konfigurasi tanpa `network_mode: host` disertai **4 temuan skema & keamanan kritis** yang terverifikasi langsung pada rilis `agentgateway` v1.9.
3. **Cloudflare Tunnel 3 Subdomain 1-Tingkat + WAF Blokir `/admin`:** Alasan teknis pemisahan subdomain *strict* vs *unrestricted* untuk Gemini Web sekaligus verifikasi *end-to-end* gerbang edge.

---

## Isolasi Loopback Host di Rootless Podman (Tanpa `firewalld`)

Sebelum menyalakan Stack 2, kita wajib menyiapkan konfigurasi jaringan Rootless Podman terlebih dahulu. Langkah ini memecahkan dilema klasik saat menghubungkan kontainer Rootless Podman (`netavark` + `pasta`) ke layanan *native* di host:

- **Gateway bridge statis tidak ada di host:** IP seperti `172.28.0.1` hanya hidup di *network namespace* privat kontainer, sehingga proses Serena di host tidak bisa melakukan *bind* ke alamat tersebut.
- **Bahaya `host.containers.internal` (`169.254.1.2`) + `0.0.0.0`:** Secara bawaan, `host.containers.internal` mengarahkan trafik ke IP interface Wi-Fi/LAN utama host, yang memaksa Serena *bind* ke `0.0.0.0`. Pada zona bawaan `FedoraWorkstation` di Fedora Linux, seluruh port TCP **`1025–65535`** terbuka untuk jaringan lokal! Artinya, *bind* ke `0.0.0.0` otomatis membuka port Serena ke seluruh perangkat di Wi-Fi rumah, kafe, maupun kampus kecuali Anda mengelola aturan `firewalld` khusus yang membatasi pemakaian port.

Solusi paling bersih sekaligus bebas `firewalld` adalah memanfaatkan opsi `--map-host-loopback` milik **`pasta`** di level konfigurasi *user* Podman:

```toml title="~/.config/containers/containers.conf"
[network]
pasta_options = ["--map-host-loopback", "169.254.1.3"]
```

Dengan satu baris konfigurasi tersebut, alur paket dari `agentgateway` menuju Serena menjadi seperti berikut:

```mermaid
flowchart LR
    AGW["agentgateway<br/>(Bridge: mcp-edge-net)"] -->|"HTTP -> 169.254.1.3:8001<br/>Host: localhost:8001"| PASTA["Podman pasta<br/>(--map-host-loopback 169.254.1.3)"]
    PASTA -->|"Loopback Mapping"| LO["Host Kernel 127.0.0.1:8001<br/>(route_localnet=0)"]
    LO --> SRN["Serena MCP (Host)<br/>Bind: 127.0.0.1"]
    WIFI["Wi-Fi / LAN / Tailscale<br/>(Interface Eksternal)"] -.->|"Dibuang Kernel"| LO
```

Karena Serena hanya mendengarkan di **`127.0.0.1:8001`** dan **`127.0.0.1:8002`**, kernel Linux (`route_localnet=0`) secara otomatis membuang paket apa pun yang datang dari interface eksternal (`wlp2s0`, `tailscale0`, dll.) menuju `127.0.0.0/8`. Anda mendapatkan isolasi jaringan tingkat kernel tanpa perlu menyentuh `firewalld`.

### Menerapkan & Verifikasi `containers.conf`

Jika Anda sudah menyalakan Stack 1 sebelum membuat `~/.config/containers/containers.conf`, terapkan langkah berikut:

1. Hentikan seluruh kontainer Podman agar proses *shared* `rootless-netns` `pasta` berhenti total:
   ```bash
   podman stop agentgateway cloudflared keycloak kc-postgres 2>/dev/null || true
   ```
2. **Catatan penting pengguna Podman Desktop:** `podman compose` berbicara dengan daemon `podman system service` milik Podman Desktop yang men-cache `containers.conf` sejak pertama kali dibuka. Setelah pertama kali membuat atau mengubah file ini, **restart Podman Desktop** sekali (atau nyalakan kontainer perdana lewat `podman start kc-postgres keycloak`). Setelah *reboot* sistem berikutnya, opsi ini dimuat otomatis secara *reboot-persistent*.
3. Setelah kontainer kembali berjalan, pastikan opsi mapping aktif pada proses `pasta`:
   ```bash
   ps -ef | grep "[p]asta"
   # Wajib memuat: ... --map-host-loopback 169.254.1.3 ...
   ```

---

## Stack 2: MCP Edge Gateway & Cloudflare (`mcp-edge/`)

Stack 2 bersifat *stateless* dan **tidak memakai `network_mode: host`**. Baik `cloudflared` maupun **Solo.io `agentgateway`** berada di *bridge network* `identity-net` (eksternal dari Stack 1, untuk mengambil JWKS Keycloak secara internal) dan `mcp-edge-net`.

### 1. Konfigurasi Environment (`mcp-edge/.env`)

Buat `SESSION_KEY` dengan `openssl rand -hex 32` agar *MCP Session ID* terenkripsi tanpa melepas `:ro,Z` pada `config.yaml`. **Pastikan `TUNNEL_TOKEN` dan `SESSION_KEY` berada pada 2 baris terpisah** (jika menempel di 1 baris tanpa *newline*, `cloudflared` akan gagal konek dan `SESSION_KEY` terbaca kosong):

```dotenv title="mcp-edge/.env"
TUNNEL_TOKEN=eyJhIjoi...<token-tunnel-cloudflare-anda>
SESSION_KEY=<generate-dengan-openssl-rand-hex-32>
```

### 2. Empat Temuan Kritis `agentgateway` v1.9.0-alpha.2

Konfigurasi gateway di bawah telah diaudit langsung terhadap kode sumber dan perilaku *runtime* **`agentgateway 1.9.0-alpha.2`**. Empat detail berikut krusial untuk mencegah celah keamanan maupun error konfigurasi:

> [!IMPORTANT] 4 Fakta Teknis & Keamanan `agentgateway` v1.9.0-alpha.2
> 1. **Gunakan Top-Level `mcp: endpoints:`:** Format lama berbasis `binds:` + `replacePrefixMatch` sudah dihapus (memicu error `unknown variant 'replacePrefixMatch'`) serta menyebabkan `404` pada rute metadata OAuth. Format native `mcp: endpoints:` otomatis mendaftarkan rute **`/.well-known/oauth-protected-resource/<path>`** dan **`/.well-known/oauth-authorization-server/<path>`**, serta memakai `jwks.url` (menggantikan `jwksUrl`).
> 2. **Celah Logika OR pada `mcpAuthorization.rules`:** Menulis ekspresi CEL sebagai string polos di bawah `mcpAuthorization.rules` dievaluasi oleh `agentgateway` sebagai aturan `allow` dengan logika **OR**—artinya cukup satu syarat terpenuhi untuk meloloskan permintaan! Anda **wajib** memakai kunci **`require:`** (logika **AND**, *fail-closed*) agar validasi *scope* dan pemblokiran *tool* `execute_shell_command` selalu ditegakkan bersamaan.
> 3. **Filter Argumen Wajib via `mcpGuardrails` + `toJson()`:** Variabel `mcp.params` tidak eksis di dalam konteks `mcpAuthorization`. Untuk menolak argumen yang menyasar `.ssh` atau `.env`, definisikan prosesor **`mcpGuardrails`** pada metode `"tools/call": request` dengan fungsi CEL **`toJson(mcp.params)`** (bukan `string(mcp.params)`).
> 4. **Admin UI & Target-Level `Host` Rewrite:** Nilai bawaan `adminAddr` di `agentgateway` hanya *bind* `127.0.0.1` di dalam kontainer, sehingga `config.adminAddr: "0.0.0.0:15000"` dibutuhkan agar *port publish* `127.0.0.1:15000:15000` dapat diakses dari host. Sementara itu, `requestHeaderModifier` di level *target* menulis ulang header `Host` menjadi `localhost:8001` / `localhost:8002` agar proteksi *DNS rebinding* pada MCP Python SDK di Serena tidak menolak trafik dengan **`HTTP 421 Invalid Host header`**.

### 3. Konfigurasi Gateway (`mcp-edge/config.yaml`)

```yaml title="mcp-edge/config.yaml"
config:
  # Agar Admin UI dapat diakses dari host lewat port publish 127.0.0.1:15000:15000
  # Catatan: di dalam network internal container (identity-net/mcp-edge-net), port 15000 juga terbuka.
  adminAddr: "0.0.0.0:15000"

gateways:
  default:
    port: 3000

mcp:
  endpoints:
    # ==========================================
    # JALUR 1: STRICT / WIDE (Harian -> Port 8001)
    # ==========================================
    - path: /strict/mcp
      targets:
        - name: serena-strict-host
          mcp:
            # 169.254.1.3 dipetakan ke 127.0.0.1 host oleh Podman pasta (--map-host-loopback)
            host: "http://169.254.1.3:8001/mcp"
          policies:
            requestHeaderModifier:
              set:
                # Wajib agar MCP SDK di Serena tidak menolak dengan HTTP 421
                Host: "localhost:8001"
      policies:
        mcpAuthentication:
          issuer: "https://auth.domainanda.com/realms/mcp"
          audiences:
            - "https://serena.domainanda.com/strict/mcp"
          jwks:
            url: "http://keycloak:8080/realms/mcp/protocol/openid-connect/certs"
          provider:
            keycloak: {}
          resourceMetadata:
            resource: "https://serena.domainanda.com/strict/mcp"
            scopesSupported: ["mcp:strict"]
        mcpAuthorization:
          rules:
            # Wajib memiliki scope mcp:strict (require = AND, fail-closed)
            - require: '"mcp:strict" in jwt.scope.split(" ")'
            # Blokir tool eksekusi shell secara keras di jalur harian
            - require: '!has(mcp.tool) || mcp.tool.name != "execute_shell_command"'
        mcpGuardrails:
          processors:
            # Guardrail: Tolak argumen tools/call yang mencoba menyentuh file rahasia
            - kind: expression
              methods:
                "tools/call": request
              condition: 'toJson(mcp.params).contains(".ssh") || toJson(mcp.params).contains(".env")'
              reject: "Blocked by guardrail: access to .ssh or .env is forbidden"

    # ==========================================
    # JALUR 2: UNRESTRICTED (Break-Glass -> Port 8002)
    # ==========================================
    - path: /unrestricted/mcp
      targets:
        - name: serena-unrestricted-host
          mcp:
            host: "http://169.254.1.3:8002/mcp"
          policies:
            requestHeaderModifier:
              set:
                Host: "localhost:8002"
      policies:
        mcpAuthentication:
          issuer: "https://auth.domainanda.com/realms/mcp"
          audiences:
            - "https://serena-unrestricted.domainanda.com/unrestricted/mcp"
          jwks:
            url: "http://keycloak:8080/realms/mcp/protocol/openid-connect/certs"
          provider:
            keycloak: {}
          resourceMetadata:
            resource: "https://serena-unrestricted.domainanda.com/unrestricted/mcp"
            scopesSupported: ["mcp:unrestricted"]
        mcpAuthorization:
          rules:
            # Wajib memiliki scope mcp:unrestricted (require = AND, fail-closed)
            - require: '"mcp:unrestricted" in jwt.scope.split(" ")'
```

### 4. Podman Compose Stack Edge (`mcp-edge/compose.yml`)

Karena `agentgateway` masih berkembang cepat, *image* dipin secara eksplisit ke *multi-arch OCI digest* (`1.9.0-alpha.2`) yang telah diuji agar skema `config.yaml` 100% *reproducible* saat direplikasi di mesin baru:

```yaml title="mcp-edge/compose.yml"
services:
  agentgateway:
    # Di-pin ke multi-arch digest teruji (agentgateway 1.9.0-alpha.2) agar 100% reproducible
    image: ghcr.io/agentgateway/agentgateway@sha256:ff5254f103860d11fbfe2eec6da155ec08b449b18ae55ab61223104ece88e892
    container_name: agentgateway
    restart: unless-stopped
    command: ["-f", "/etc/agentgateway/config.yaml"]
    environment:
      - SESSION_KEY=${SESSION_KEY}
    volumes:
      - ./config.yaml:/etc/agentgateway/config.yaml:ro,Z
    ports:
      # Admin UI & Tool Playground HANYA untuk localhost Anda
      - "127.0.0.1:15000:15000"
    networks:
      - identity-net
      - mcp-edge-net

  cloudflared:
    image: cloudflare/cloudflared:latest
    container_name: cloudflared
    restart: unless-stopped
    command: tunnel --no-autoupdate run
    environment:
      - TUNNEL_TOKEN=${TUNNEL_TOKEN}
    networks:
      - identity-net
      - mcp-edge-net

networks:
  identity-net:
    external: true
  mcp-edge-net:
    name: mcp-edge-net
    driver: bridge
```

Jalankan Stack 2, validasi konfigurasi bila perlu, dan periksa log:

```bash
cd ~/app-service/web-mcp/mcp-edge
podman compose up -d --force-recreate
podman compose logs --tail=30 agentgateway
```

*(Anda juga dapat menguji sintaks `config.yaml` tanpa merestart layanan dengan: `podman exec agentgateway agentgateway --validate-only -f /etc/agentgateway/config.yaml`.)*

---

## Routing Cloudflare Tunnel (3 Subdomain) & WAF Blokir `/admin`

Di **Cloudflare Zero Trust Dashboard -> Networking -> Tunnels -> `<nama-tunnel-anda>` -> Routes**, daftarkan **3 subdomain 1-tingkat** berikut:

| Fungsi | Public Hostname | Service Type & Target Internal |
| :--- | :--- | :--- |
| **Auth (Keycloak)** | `auth.domainanda.com` | `HTTP` → `keycloak:8080` |
| **MCP Strict / Wide (`agentgateway`)** | `serena.domainanda.com` | `HTTP` → `agentgateway:3000` |
| **MCP Unrestricted (`agentgateway`)** | `serena-unrestricted.domainanda.com` | `HTTP` → `agentgateway:3000` |

> [!TIP] Mengapa Harus 2 Subdomain Terpisah & 1-Tingkat untuk Strict vs. Unrestricted?
> Dua perilaku nyata di lapangan menentukan pola ini:
> 1. **Deduplikasi Hostname di Gemini Web:** Gemini Web mengidentifikasi keunikan *custom MCP server* berdasarkan **hostname** (bukan *path*). Jika Anda menambahkan `https://serena.domainanda.com/strict/mcp` lalu mencoba mendaftarkan `https://serena.domainanda.com/unrestricted/mcp`, Gemini Web langsung menolak dengan pesan **`This MCP server is already connected.`**.
> 2. **Batas Wildcard 1-Tingkat Cloudflare Universal SSL:** Sertifikat gratis Cloudflare hanya mencakup `*.domainanda.com`. Subdomain 2-tingkat seperti `unrestricted.serena.domainanda.com` akan gagal handshake TLS kecuali Anda berlangganan *Advanced Certificate Manager*. Memakai `serena-unrestricted.domainanda.com` menjaga biaya tetap **Rp0**.

### Wajib: Blokir Panel `/admin` Keycloak di Cloudflare WAF

Meskipun `KC_HOSTNAME_ADMIN` sudah diarahkan ke `http://127.0.0.1:8010`, tetap pasang lapisan blokir di *edge* agar rute `/admin` Keycloak mustahil dijangkau dari internet publik.

Buka **Cloudflare Dashboard -> Domains -> `domainanda.com` -> Security -> Security rules -> Custom rules -> Create rule**:

- **Kondisi:** `Hostname` *equals* `auth.domainanda.com` **AND** `URI Path` *starts with* `/admin`
- **Action:** `Block`

---

## Verifikasi *End-to-End* Edge Gateway & WAF

Jalankan rangkaian uji `curl` berikut dari terminal Anda sebelum melanjutkan ke Bagian 4:

```bash title="Verifikasi WAF & Endpoint OAuth 2.1 RFC 9728"
# 1. Panel /admin Keycloak dari internet wajib diblokir Cloudflare WAF (403)
curl -sS -o /dev/null -w "WAF /admin: %{http_code}\n" https://auth.domainanda.com/admin/

# 2. Request MCP tanpa token wajib ditolak 401 + header WWW-Authenticate (RFC 9728)
curl -i -X POST https://serena.domainanda.com/strict/mcp
curl -i -X POST https://serena-unrestricted.domainanda.com/unrestricted/mcp

# 3. Metadata OAuth Protected Resource & Authorization Server wajib 200 OK
curl -s https://serena.domainanda.com/.well-known/oauth-protected-resource/strict/mcp
curl -s https://serena.domainanda.com/.well-known/oauth-authorization-server/strict/mcp
```

Pastikan seluruh pemeriksaan memenuhi kriteria berikut:

- `https://auth.domainanda.com/admin/` mengembalikan **`403`** dari Cloudflare WAF.
- `POST /strict/mcp` (pada `serena.`) dan `POST /unrestricted/mcp` (pada `serena-unrestricted.`) tanpa token mengembalikan **`HTTP/2 401`** dengan header `www-authenticate: Bearer resource_metadata="https://<subdomain>/.well-known/oauth-protected-resource/..."`.
- Kedua endpoint `/.well-known/oauth-protected-resource/...` dan `/.well-known/oauth-authorization-server/...` mengembalikan JSON valid dengan status **`200 OK`**.
- **Agentgateway Admin UI** terbuka normal secara lokal di `http://127.0.0.1:15000/`.

---

Lapisan A (Keycloak + `agentgateway`), Lapisan B (Cloudflare Tunnel + WAF), dan jembatan loopback Rootless Podman (`169.254.1.3` → `127.0.0.1`) kini sudah terhubung serta terverifikasi. Lanjutkan ke **[Bagian 4: Sandbox Bubblewrap 3 Mode, Integrasi Gemini Web & Runbook Day-2](/id/blog/sandbox-bwrap-serena-mcp-integrasi-gemini-runbook-day2/)** untuk mengunci proses Serena di host dengan `bwrap`, menghubungkan Gemini Web (beserta multi-akun & klien AI Web lain), dan menyimpan buku pegangan operasional harian Anda.
