---
title: "Edge Gateway Blender Lab MCP: Solo.io agentgateway, Guardrails & Cloudflare"
seoTitle: "Blender MCP Official #3: agentgateway & Guardrails"
description: "Jalur Official #3 seri Blender MCP: Solo.io agentgateway v1.9, 2 lapis mcpGuardrails, rute Cloudflare Tunnel, ekspansi Read-Only, dan verifikasi edge."
pubDate: 2026-12-31T07:41:00Z
lang: "id"
tags: ["mcp", "blender", "3d", "security", "zero-trust", "cloudflare-tunnel", "podman", "networking", "linux"]
series: "Blender MCP di Linux"
seriesGroup: "Official (Blender Lab)"
seriesOrder: 3
draft: false
---

Pada [Official #2: Arsitektur Zero-Trust Blender Lab MCP & Keycloak](/id/blog/arsitektur-zero-trust-blender-lab-mcp-keycloak-iac/), kita telah mengaudit 26 tool resmi `blender_mcp`, menetapkan port loopback `127.0.0.1:8003`, serta menyiapkan scope `mcp:blender`, Audience Mapper RFC 8707, dan client `mcp-blender-client` di Keycloak 26.1 tanpa mereset MFA.

Artikel ketiga pada jalur **Official (Blender Lab)** dalam seri **Blender MCP di Linux** ini membangun perbatasan keamanan di *edge*—menghubungkan Cloudflare Tunnel ke **Solo.io `agentgateway` v1.9**, menegakkan otorisasi *fail-closed* dan 2 lapis `mcpGuardrails`, memensiunkan setup lama yang tidak aman, menyiapkan opsi jalur *Read-Only*, serta memverifikasi seluruh jalur jaringan dari host hingga internet:

1. **Lapisan A (Bagian 2): Solo.io `agentgateway` v1.9 (`mcp-edge/config.yaml`)** — *upstream root* `/`, rewrite `Host: localhost:8003`, blokir 6 tool `*_for_cli`, 2 lapis `mcpGuardrails`, dan validasi offline `/app/agentgateway`.
2. **Lapisan B: Cloudflare Tunnel & Pensiun Setup Lama** — menghapus pintu belakang `network_mode: host` + rute *naked* `blender-mcp.`, lalu mendaftarkan subdomain 1-tingkat `blender.domainanda.com`.
3. **Opsi Ekspansi 2 Jalur (`Read-Only` vs `Build/Write`):** Memisahkan sesi inspeksi murni (`/blender-ro/mcp`) dari sesi modeling (`/blender/mcp`).
4. **Checklist Verifikasi Jaringan & Edge (8 Titik):** Memastikan isolasi loopback, jembatan `pasta`, metadata RFC 9728, dan WAF `/admin` semuanya lulus sebelum menautkan Gemini Web di [Official #4](/id/blog/wrapper-blender-mcp-web-integrasi-gemini-lapisan-c-runbook-day2/).

---

## Lapisan A (Bagian 2): Solo.io `agentgateway` v1.9 (`mcp-edge/config.yaml`)

Setiap permintaan MCP yang datang untuk Blender melewati tiga gerbang evaluasi berurutan di dalam `agentgateway` sebelum paket satu byte pun diteruskan ke host lokal melalui `pasta 169.254.1.3:8003`:

```mermaid
flowchart LR
    REQ["POST /blender/mcp<br/>(Bearer JWT + tools/call)"] --> G1["1. mcpAuthentication<br/>(JWKS internal, iss, aud eksak)"]
    G1 -->|"Gagal"| R1["HTTP 401 + WWW-Authenticate"]
    G1 -->|"Valid"| G2["2. mcpAuthorization (require: AND)<br/>Scope mcp:blender & !endsWith('_for_cli')"]
    G2 -->|"Ditolak"| R2["HTTP 403 / Tool Denied"]
    G2 -->|"Lolos"| G3["3. mcpGuardrails (2 Lapis)<br/>Path Sensitif & Primitif OS/Shell/Net"]
    G3 -->|"Terdeteksi"| R3["JSON-RPC Reject<br/>('Blocked by guardrail: ...')"]
    G3 -->|"Bersih"| UP["Forward -> 169.254.1.3:8003/<br/>(Host: localhost:8003)"]
```

### 4 Detail Teknis Kritis Khusus Official Blender Lab MCP

1. **Perbedaan Path Upstream (`/` vs `/mcp`):**
   - Server Serena melayani di `/mcp` → `host: "http://169.254.1.3:8001/mcp"`.
   - Kode sumber resmi Blender Lab (`blmcp/__init__.py`) menyetel `streamable_http_path = "/"` (dan `stateless_http = True`) → `host: "http://169.254.1.3:8003/"`.
   - Sementara itu, *public endpoint* di `agentgateway` tetap memakai path terdedikasi **`/blender/mcp`** agar tidak bentrok dengan Serena (`/strict/mcp` & `/unrestricted/mcp`) sekaligus otomatis mendaftarkan metadata RFC 9728 pada `/.well-known/oauth-protected-resource/blender/mcp` dan `/.well-known/oauth-authorization-server/blender/mcp`.
2. **Target-Level `Host` Rewrite (`localhost:8003`):**
   Tetap dipasang di `targets[].policies.requestHeaderModifier` sebagai *defense-in-depth* dan kompatibilitas mundur terhadap proteksi *DNS rebinding* pada MCP Python SDK (`HTTP 421 Invalid Host header`).
3. **Fail-Closed `mcpAuthorization` (`require:` = Logika AND):**
   Memastikan token membawa scope `mcp:blender` **sekaligus** memblokir seluruh 6 tool `*_for_cli` (`!has(mcp.tool) || !mcp.tool.name.endsWith("_for_cli")`). *(Aturan opsional untuk memblokir `render_viewport_to_path` dan `render_thumbnail_to_path` juga disediakan dalam bentuk baris komentar siap pakai.)*
4. **2-Layer `mcpGuardrails` (`toJson(mcp.params)`):**
   - **Processor 1 (Path Sensitif Host):** Menolak argumen apa pun yang menyentuh `.ssh`, `.env`, `.gnupg`, `.aws`, `app-service`, `realm-mcp.json`, `containers.conf`, `/etc/shadow`, atau `/etc/passwd`.
   - **Processor 2 (Primitif Shell/OS/Jaringan/Dynamic Import):** Menolak `subprocess`, `os.system`, `os.popen`, `os.exec`, `os.spawn`, `os.remove`, `os.unlink`, `os.rmdir`, `pty.spawn`, `shutil.rmtree`, `socket.connect`, `urllib.request`, `http.client`, `requests.`, `__import__`, dan `importlib`.
   - **Desain Anti-*False-Positive*:** Sengaja **tidak** memblokir `"os."` secara global agar skrip Blender yang sah (misalnya `os.path.join` atau `os.path.exists`) tetap berjalan mulus.

### Konfigurasi `JALUR 3` pada `mcp-edge/config.yaml`

Tambahkan blok berikut di bawah `mcp: endpoints:` pada `~/app-service/web-mcp/mcp-edge/config.yaml` (sejajar dengan `/strict/mcp` dan `/unrestricted/mcp` dari [Serena MCP Bagian 3](/id/blog/edge-gateway-serena-mcp-agentgateway-cloudflare-podman-loopback/)):

```yaml title="Tambahan JALUR 3 pada ~/app-service/web-mcp/mcp-edge/config.yaml"
    # ==========================================
    # JALUR 3: OFFICIAL BLENDER LAB MCP (Interaktif -> Port 8003, Root /)
    # ==========================================
    - path: /blender/mcp
      targets:
        - name: blender-lab-host
          mcp:
            # PENTING: Official Blender Lab MCP melayani Streamable HTTP di root "/", BUKAN "/mcp"
            host: "http://169.254.1.3:8003/"
          policies:
            requestHeaderModifier:
              set:
                # Defense-in-depth agar tidak terkena HTTP 421 Invalid Host header
                Host: "localhost:8003"
      policies:
        mcpAuthentication:
          issuer: "https://auth.domainanda.com/realms/mcp"
          audiences:
            - "https://blender.domainanda.com/blender/mcp"
          jwks:
            url: "http://keycloak:8080/realms/mcp/protocol/openid-connect/certs"
          provider:
            keycloak: {}
          resourceMetadata:
            resource: "https://blender.domainanda.com/blender/mcp"
            scopesSupported: ["mcp:blender"]
        mcpAuthorization:
          rules:
            # 1. Wajib memiliki scope mcp:blender (require = AND, fail-closed)
            - require: '"mcp:blender" in jwt.scope.split(" ")'
            # 2. Blokir seluruh 6 tool *_for_cli (mencegah spawn blender --background pada .blend arbitrer)
            - require: '!has(mcp.tool) || !mcp.tool.name.endsWith("_for_cli")'
            # 3. [OPSIONAL - Buka komentar jika ingin memblokir render ke path disk arbitrer]:
            # - require: '!has(mcp.tool) || (mcp.tool.name != "render_viewport_to_path" && mcp.tool.name != "render_thumbnail_to_path")'
        mcpGuardrails:
          processors:
            # Guardrail 1: Tolak argumen/skrip yang mencoba membaca direktori atau file rahasia host
            - kind: expression
              methods:
                "tools/call": request
              condition: >-
                toJson(mcp.params).contains(".ssh") ||
                toJson(mcp.params).contains(".env") ||
                toJson(mcp.params).contains(".gnupg") ||
                toJson(mcp.params).contains(".aws") ||
                toJson(mcp.params).contains("app-service") ||
                toJson(mcp.params).contains("realm-mcp.json") ||
                toJson(mcp.params).contains("containers.conf") ||
                toJson(mcp.params).contains("/etc/shadow") ||
                toJson(mcp.params).contains("/etc/passwd")
              reject: "Blocked by guardrail: access to sensitive host paths or secrets is forbidden"
            # Guardrail 2: Defense-in-depth — tolak primitif shell/OS destruktif, jaringan, & dynamic import
            - kind: expression
              methods:
                "tools/call": request
              condition: >-
                toJson(mcp.params).contains("subprocess") ||
                toJson(mcp.params).contains("os.system") ||
                toJson(mcp.params).contains("os.popen") ||
                toJson(mcp.params).contains("os.exec") ||
                toJson(mcp.params).contains("os.spawn") ||
                toJson(mcp.params).contains("os.remove") ||
                toJson(mcp.params).contains("os.unlink") ||
                toJson(mcp.params).contains("os.rmdir") ||
                toJson(mcp.params).contains("pty.spawn") ||
                toJson(mcp.params).contains("shutil.rmtree") ||
                toJson(mcp.params).contains("socket.connect") ||
                toJson(mcp.params).contains("urllib.request") ||
                toJson(mcp.params).contains("http.client") ||
                toJson(mcp.params).contains("requests.") ||
                toJson(mcp.params).contains("__import__") ||
                toJson(mcp.params).contains("importlib")
              reject: "Blocked by guardrail: OS shell, destructive file deletion, network exfiltration, or dynamic import primitives are forbidden"
```

### Validasi Offline & Reload `agentgateway`

> [!IMPORTANT] Path Biner di Dalam Container `agentgateway` adalah `/app/agentgateway`
> Pada image `ghcr.io/agentgateway/agentgateway` (`1.9.0-alpha.2`), biner tidak berada di `$PATH` bawaan container. Memanggil `podman exec agentgateway agentgateway ...` akan gagal dengan `executable file not found in $PATH`. Selalu panggil path absolut **`/app/agentgateway`**.

Selalu validasi YAML dan ekspresi CEL sebelum me-restart agar jalur Serena tidak ikut terganggu jika ada typo:

```bash title="Validasi Offline & Reload agentgateway"
cd ~/app-service/web-mcp/mcp-edge

# 1. Validasi offline skema & CEL (wajib output: Configuration is valid!)
podman exec agentgateway /app/agentgateway --validate-only -f /etc/agentgateway/config.yaml

# 2. Jika valid (exit code 0), restart agentgateway
podman restart agentgateway

# 3. Cek log startup (pastikan muncul "marking server ready" & "started bind bind/3000")
podman logs --tail=25 agentgateway
```

---

## Lapisan B: Penyesuaian Cloudflare Tunnel & Pensiun Setup Lama

### 1. Pensiunkan Setup Lama yang Tidak Aman (`network_mode: host`)

Pada [Bagian 1](/id/blog/integrasi-blender-mcp-resmi-linux/), `cloudflared` dijalankan terpisah dengan `network_mode: host` dan rute *naked* langsung ke `localhost:8000`. **Wajib dibersihkan** agar tidak menyisakan pintu belakang tanpa autentikasi:

1. **Periksa kontainer `cloudflared`** — hanya boleh ada **1 kontainer** milik stack `mcp-edge` (berjalan di bridge network, tanpa `network_mode: host`):
   ```bash
   podman ps -a --filter "name=cloudflared"
   ```
   Jika masih ada kontainer `cloudflared` lama di luar `mcp-edge`, hentikan dan hapus dari direktorinya (`podman compose down`).
2. **Hapus rute lama di Cloudflare Zero Trust Dashboard:**
   Buka **Networks → Tunnels → `<nama-tunnel-anda>` → Routes** dan **Delete** rute lama `blender-mcp.domainanda.com` → `HTTP localhost:8000` (beserta custom HTTP Host Header `localhost:8000` jika dulu pernah dibuat).

### 2. Tambah Rute Zero-Trust Baru di Cloudflare Tunnel

Di **Cloudflare Zero Trust Dashboard → Networks → Tunnels → `<nama-tunnel-anda>` → Routes**, klik **Add a published application route**:

| Parameter | Nilai | Catatan Penting |
| :--- | :--- | :--- |
| **Subdomain** | `blender` *(1-tingkat)* | Menghasilkan `blender.domainanda.com` (tercakup Universal SSL gratis `*.domainanda.com`) |
| **Domain** | `domainanda.com` | Domain utama Anda |
| **Path** | *(Kosongkan)* | Agar `/blender/mcp` dan seluruh `/.well-known/oauth-*` lolos ke `agentgateway` |
| **Service Type** | `HTTP` | Komunikasi internal via bridge `mcp-edge-net` |
| **URL** | `agentgateway:3000` | **Bukan** `localhost:8003` |
| **Additional → HTTP Host Header** | **BIARKAN KOSONG** | **Kritis!** Jangan isi `localhost:8003` di Cloudflare. `agentgateway` butuh hostname publik untuk RFC 9728, lalu `agentgateway` sendiri yang menulis ulang `Host: localhost:8003` ke upstream. |

### 3. Verifikasi Kebijakan Edge Pendukung

- **Cloudflare WAF blokir `/admin`:** Pastikan aturan `Hostname == auth.domainanda.com AND URI Path starts with /admin → Block` masih aktif (`HTTP 403`).
- **Bot Fight Mode:** Pastikan **Security → Bots → Bot Fight Mode = OFF** agar server Google Gemini tidak terblokir *challenge*.
- **Batas Timeout Cloudflare (~100 Detik):** Hindari meminta AI merender frame Cycles beresolusi tinggi via MCP; fokuskan MCP untuk modeling, setup shader/lighting, inspeksi, dan *viewport screenshot*.

---

## Opsi Ekspansi: Pemisahan 2 Jalur (`Read-Only` vs `Build/Write`)

Secara default, arsitektur ini memakai **1 jalur (`blender.domainanda.com/blender/mcp`)** agar ringkas. Namun jika Anda menginginkan konektor khusus **Audit/Inspeksi murni (0% risiko edit/eksekusi kode)** terpisah dari konektor **Modeling/Build**, tambahkan 3 komponen berikut:

1. **Keycloak (`identity/`):**
   - Generate `MCP_BLENDER_RO_CLIENT_SECRET` di `identity/.env` dan masukkan `${MCP_BLENDER_RO_CLIENT_SECRET}` ke whitelist `envsubst` di `render-realm.sh`.
   - Tambahkan scope `mcp:blender-ro` (audience `https://blender-ro.domainanda.com/blender-ro/mcp`) dan client `mcp-blender-ro-client` (`fullScopeAllowed: false`, PKCE `S256`, `optionalClientScopes: ["offline_access"]`), lalu sinkronkan live via `kcadm.sh`.
2. **Cloudflare Tunnel:**
   - Tambahkan rute subdomain 1-tingkat terpisah **`blender-ro.domainanda.com`** → `HTTP agentgateway:3000` (HTTP Host Header kosong). Subdomain terpisah wajib dipakai karena Gemini Web men-deduplikasi konektor berdasarkan *hostname*.
3. **`agentgateway` (`mcp-edge/config.yaml`):**
   Tambahkan endpoint berikut (sama-sama mengarah ke `http://169.254.1.3:8003/` sehingga tidak butuh proses `blender-mcp` kedua):

```yaml title="Opsi JALUR 4 (Read-Only Allowlist) pada mcp-edge/config.yaml"
    # ==========================================
    # JALUR 4 (OPSIONAL): BLENDER LAB READ-ONLY (Audit/Inspeksi -> Port 8003)
    # ==========================================
    - path: /blender-ro/mcp
      targets:
        - name: blender-lab-ro-host
          mcp:
            host: "http://169.254.1.3:8003/"
          policies:
            requestHeaderModifier:
              set:
                Host: "localhost:8003"
      policies:
        mcpAuthentication:
          issuer: "https://auth.domainanda.com/realms/mcp"
          audiences:
            - "https://blender-ro.domainanda.com/blender-ro/mcp"
          jwks:
            url: "http://keycloak:8080/realms/mcp/protocol/openid-connect/certs"
          provider:
            keycloak: {}
          resourceMetadata:
            resource: "https://blender-ro.domainanda.com/blender-ro/mcp"
            scopesSupported: ["mcp:blender-ro"]
        mcpAuthorization:
          rules:
            - require: '"mcp:blender-ro" in jwt.scope.split(" ")'
            # Fail-closed allowlist: HANYA 13 tool pure read-only & docs
            - require: >-
                !has(mcp.tool) || mcp.tool.name in [
                  "get_objects_summary",
                  "get_object_detail_summary",
                  "get_blendfile_summary_datablocks",
                  "get_blendfile_summary_missing_files",
                  "get_blendfile_summary_of_linked_libraries",
                  "get_blendfile_summary_path_info",
                  "get_blendfile_summary_usage_guess",
                  "get_screenshot_of_area_as_image",
                  "get_screenshot_of_window_as_image",
                  "get_screenshot_of_window_as_json",
                  "get_python_api_docs",
                  "search_api_docs",
                  "search_manual_docs"
                ]
```

---

## Verifikasi Jaringan & Edge Gateway (8 Titik)

Sebelum masuk ke pemasangan wrapper dan koneksi Gemini Web di Official #4, jalankan uji sementara server HTTP di Terminal 1 (`uv --directory "$HOME/Documents/GitHub/blender_mcp/mcp" run blender-mcp --transport http --host 127.0.0.1 --port 8003`), lalu jalankan 8 verifikasi berikut di Terminal 2.

> [!NOTE] Kenapa Uji `pasta` Memakai Container `keycloak` dan Bukan `cloudflared`?
> Image `cloudflare/cloudflared:latest` bersifat *distroless* (tidak memiliki `sh` maupun `wget`). Container `keycloak` berada di `identity-net` (berbagi `rootless-netns` `pasta` yang sama) dan menyediakan `bash` dengan `/dev/tcp`, sehingga konektivitas `169.254.1.3:8003` bisa diuji langsung tanpa menarik image tambahan.

```bash title="Checklist Verifikasi Edge & Jaringan (Terminal 2)"
DOMAIN="domainanda.com"

# 1. Pastikan blender-mcp HANYA listen di 127.0.0.1:8003 (BUKAN 0.0.0.0) & Blender di 127.0.0.1:9876
ss -tlnp | grep -E "8003|9876"

# 2. Pastikan root "/" lokal membalas HTTP 406 Not Acceptable (bukti Streamable HTTP hidup)
curl -i -s http://127.0.0.1:8003/ | head -n 10

# 3. Uji MCP JSON-RPC initialize lokal (wajib HTTP 200 OK text/event-stream)
curl -i -s -X POST http://127.0.0.1:8003/ \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"verify","version":"1.0"}}}' | head -n 12

# 4. Uji jembatan pasta 169.254.1.3:8003 dari dalam kontainer (wajib HTTP 406)
podman exec keycloak bash -c '
  exec 3<>/dev/tcp/169.254.1.3/8003
  printf "GET / HTTP/1.1\r\nHost: localhost:8003\r\nConnection: close\r\n\r\n" >&3
  cat <&3
' | head -n 12

# 5. Pastikan WAF Cloudflare tetap memblokir /admin Keycloak (wajib 403)
curl -sS -o /dev/null -w "WAF /admin: %{http_code}\n" "https://auth.${DOMAIN}/admin/"

# 6. Request publik TANPA token wajib ditolak HTTP 401 + WWW-Authenticate (RFC 9728)
curl -i -s -X POST "https://blender.${DOMAIN}/blender/mcp" | head -n 12

# 7. Metadata OAuth Protected Resource & Authorization Server wajib 200 OK
curl -s "https://blender.${DOMAIN}/.well-known/oauth-protected-resource/blender/mcp" | python3 -m json.tool
curl -s "https://blender.${DOMAIN}/.well-known/oauth-authorization-server/blender/mcp" | python3 -m json.tool | head -n 15

# 8. Pastikan rute lama blender-mcp.<domain> sudah tidak aktif
curl -sS -o /dev/null -w "Old naked route: %{http_code}\n" "https://blender-mcp.${DOMAIN}/" || echo "OK: rute lama bersih"
```

**Kriteria Wajib Lulus:**
- Uji #1: `Local Address` wajib `127.0.0.1:8003` (dan `127.0.0.1:9876` saat Add-on menyala).
- Uji #2 & #4: `HTTP/1.1 406 Not Acceptable` dengan pesan `"Not Acceptable: Client must accept text/event-stream"`.
- Uji #3: `HTTP/1.1 200 OK`, `content-type: text/event-stream`.
- Uji #5: `WAF /admin: 403`.
- Uji #6: `HTTP/2 401` + `www-authenticate: Bearer resource_metadata="https://blender.domainanda.com/.well-known/oauth-protected-resource/blender/mcp"`.
- Uji #7: `200 OK` JSON valid dengan `scopes_supported: ["mcp:blender"]` dan `authorization_endpoint` menuju `https://auth.domainanda.com/realms/mcp/...`.
- Uji #8: Tidak merespons atau `Could not resolve host`.

---

## Langkah Selanjutnya

Seluruh Lapisan A (Keycloak + `agentgateway` + 2 lapis guardrails) dan Lapisan B (Cloudflare Tunnel + WAF + `pasta` loopback) kini aktif dan terverifikasi penuh.

Pada bagian penutup jalur Official, **[Official #4: Wrapper `blender-mcp-web`, Integrasi Gemini Web, Lapisan C & Runbook Day-2](/id/blog/wrapper-blender-mcp-web-integrasi-gemini-lapisan-c-runbook-day2/)**, kita akan memasang wrapper host `~/.local/bin/blender-mcp-web`, menghubungkan Gemini Web + menguji penetrasi guardrail langsung dari chat, mendokumentasikan playbook Lapisan C (*Flatpak Hardened* / `bwrap` / VM), serta menyediakan runbook harian dan matriks 18 *troubleshooting* nyata.
