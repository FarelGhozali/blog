---
title: "Wrapper blender-mcp-web, Integrasi Gemini Web, Lapisan C & Runbook Day-2"
seoTitle: "Blender MCP Official #4: Wrapper, Lapisan C & Day-2"
description: "Jalur Official #4 seri Blender MCP: wrapper blender-mcp-web, Gemini Web, playbook Lapisan C (Flatpak/bwrap/VM), runbook Day-2, dan 18 troubleshooting."
pubDate: 2026-12-31T07:42:00Z
lang: "id"
tags: ["mcp", "blender", "3d", "security", "zero-trust", "gemini", "keycloak", "linux", "debugging"]
series: "Blender MCP di Linux"
seriesGroup: "Official (Blender Lab)"
seriesOrder: 4
draft: false
---

Pada [Official #2](/id/blog/arsitektur-zero-trust-blender-lab-mcp-keycloak-iac/) dan [Official #3](/id/blog/edge-gateway-blender-lab-mcp-agentgateway-guardrails-cloudflare/), kita telah menyelesaikan Lapisan A (Keycloak 26.1 OAuth 2.1 + MFA, `agentgateway` v1.9, blokir `*_for_cli`, dan 2 lapis `mcpGuardrails`) serta Lapisan B (Cloudflare Tunnel subdomain 1-tingkat + WAF `/admin` + `pasta` loopback `169.254.1.3`).

Artikel penutup jalur **Official (Blender Lab)** dalam seri **Blender MCP di Linux** ini dirancang khusus sebagai **halaman *bookmark* operasional harian (*Day-2*)**:

1. **Unit Host (`~/.local/bin/blender-mcp-web`):** Skrip *launcher* loopback-only (`127.0.0.1:8003`, *default unlimited* + opsi `--ttl`) dengan 7 *preflight check* otomatis.
2. **Integrasi Gemini Web (dan Klien AI Web Lain):** Urutan klik anti-error `redirect_uri`, update live via `kcadm.sh`, dukungan multi-akun/Claude/ChatGPT, serta 3 tes fungsional & penetrasi guardrail.
3. **Lapisan C (*Deferred Option*):** Peta risiko residu secara transparan, 4 kontrol kompensasi wajib, dan 3 jalur *upgrade* masa depan (*Flatpak Hardened*, `bwrap`, VM).
4. **Runbook Operasional Harian (*Day-2*) & Matriks 18 Troubleshooting Nyata:** Prosedur *start/stop*, beralih mode Web ↔ CLI, dan solusi lengkap untuk setiap galat lapangan.

---

## Unit Host: Skrip Wrapper `~/.local/bin/blender-mcp-web`

### 1. Mengapa Memakai Wrapper `blender-mcp-web`?

Sejajar dengan `~/.local/bin/serena-mcp` di [Serena MCP Bagian 4](/id/blog/sandbox-bwrap-serena-mcp-integrasi-gemini-runbook-day2/), wrapper **`blender-mcp-web`** menggantikan perintah panjang `uv --directory ... --port 8003` dengan tiga keunggulan praktis sekaligus pengaman:

1. **Otomatis bind ke `127.0.0.1:8003`:** Mencegah kesalahan klasik menjalankan perintah lama `--port 8000` (yang membuat `agentgateway` mendapat `Connection refused` dan Gemini Web menampilkan *"The MCP server could not be reached"*).
2. **Default Tanpa Batas Waktu + Opsi `--ttl`:** Secara *default* berjalan *unlimited* agar sesi modeling panjang tidak terputus mendadak (matikan via `Ctrl+C` setelah selesai), namun tetap mendukung flag opsional `--ttl <durasi>` (`timeout --foreground`) bila Anda ingin timer auto-kill.
3. **Preflight Check 7 Titik Otomatis:** Memverifikasi `pyproject.toml`, `uv`, port `8003` bebas, proses `blender-mcp` lain (dengan regex ketat `'(^|[/[:space:]])blender-mcp([[:space:]]|$)'` agar **tidak *self-match*** ke skrip `blender-mcp-web` sendiri), socket Add-on Blender `127.0.0.1:9876`, mapping `pasta 169.254.1.3`, dan status 4 kontainer Hub.

### 2. Pemasangan Skrip

Simpan skrip berikut (ganti `blender.domainanda.com` dengan subdomain Anda) lalu beri izin eksekusi:

```bash title="~/.local/bin/blender-mcp-web"
#!/usr/bin/env bash
set -euo pipefail

BIND_HOST="127.0.0.1"
PORT="8003"
TTL=""
BLENDER_SOCKET_PORT="9876"
MCP_DIR="${BLENDER_MCP_DIR:-$HOME/Documents/GitHub/blender_mcp/mcp}"
CHECK_ONLY="false"

usage() {
  cat <<'EOF'
Penggunaan:
  blender-mcp-web                         # Default: 127.0.0.1:8003, tanpa batas waktu (Ctrl+C untuk stop)
  blender-mcp-web --ttl 60m               # Opsional: aktifkan auto-kill setelah durasi (mis. 30m, 1h, 2h)
  blender-mcp-web --port 8003             # Override port HTTP lokal
  blender-mcp-web --dir /path/ke/mcp      # Override path folder blender_mcp/mcp
  blender-mcp-web --check                 # Hanya cek prasyarat tanpa menjalankan server
  blender-mcp-web -h | --help             # Tampilkan bantuan ini

Catatan Keamanan:
  - Layanan ini diisolasi di 127.0.0.1 (diakses agentgateway via pasta 169.254.1.3).
  - Lapisan C (OS Sandbox) ditunda: JANGAN aktifkan "Always allow" pada file .blend
    yang berasal dari sumber tidak terpercaya, dan tekan Ctrl+C setelah selesai.
EOF
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --ttl) TTL="$2"; shift 2 ;;
    --no-ttl) TTL=""; shift ;;
    --dir) MCP_DIR="$2"; shift 2 ;;
    --check) CHECK_ONLY="true"; shift ;;
    -h|--help) usage ;;
    *) echo "Argumen tidak dikenal: $1" >&2; usage ;;
  esac
done

echo "=== Preflight Check: Official Blender Lab MCP (Zero-Trust Hub) ==="
WARN_COUNT=0

# 1. Cek direktori proyek blender_mcp/mcp
if [[ ! -f "$MCP_DIR/pyproject.toml" ]]; then
  echo "[FAIL] pyproject.toml tidak ditemukan di: $MCP_DIR" >&2
  echo "       Pastikan path mengarah ke subfolder 'blender_mcp/mcp'." >&2
  exit 1
fi
echo "[OK]   Source MCP ditemukan: $MCP_DIR"

# 2. Cek apakah uv tersedia
if ! command -v uv >/dev/null 2>&1; then
  echo "[FAIL] Perintah 'uv' tidak ditemukan di PATH." >&2
  exit 1
fi
echo "[OK]   uv tersedia: $(command -v uv)"

# 3. Cek apakah port HTTP target sudah terpakai
if ss -tln | grep -qE "[:.]${PORT}[[:space:]]"; then
  echo "[FAIL] Port ${PORT} sudah digunakan proses lain! Cek dengan: ss -tlnp | grep ${PORT}" >&2
  exit 1
fi
echo "[OK]   Port loopback ${BIND_HOST}:${PORT} bebas"

# 4. Cek proses blender-mcp lain (regex ketat agar tidak self-match blender-mcp-web)
if pgrep -f '(^|[/[:space:]])blender-mcp([[:space:]]|$)' >/dev/null 2>&1; then
  echo "[WARN] Terdeteksi proses blender-mcp lain sedang berjalan (mungkin dari OpenCode/Antigravity CLI)."
  echo "       Ingat: hindari menjalankan klien CLI & HTTP bersamaan terhadap socket Blender :${BLENDER_SOCKET_PORT}!"
  WARN_COUNT=$((WARN_COUNT + 1))
else
  echo "[OK]   Tidak ada proses blender-mcp lain yang bentrok"
fi

# 5. Cek apakah Add-on Blender GUI sudah menyalakan socket :9876
if ss -tln | grep -qE "127\.0\.0\.1:${BLENDER_SOCKET_PORT}[[:space:]]"; then
  echo "[OK]   Add-on Blender Lab aktif mendengarkan di 127.0.0.1:${BLENDER_SOCKET_PORT}"
else
  echo "[WARN] Socket Blender 127.0.0.1:${BLENDER_SOCKET_PORT} belum terdeteksi!"
  echo "       Buka Blender 5.1+ -> tekan 'N' -> tab Blender Lab -> klik Start/Connect."
  WARN_COUNT=$((WARN_COUNT + 1))
fi

# 6. Cek pasta host-loopback mapping (169.254.1.3)
if ps -ef | grep -q "[p]asta.*--map-host-loopback 169.254.1.3"; then
  echo "[OK]   Podman pasta mapping aktif (--map-host-loopback 169.254.1.3)"
else
  echo "[WARN] Mapping pasta 169.254.1.3 tidak terdeteksi! Pastikan Stack 1 & 2 sudah UP."
  WARN_COUNT=$((WARN_COUNT + 1))
fi

# 7. Cek kontainer Hub Zero-Trust
if command -v podman >/dev/null 2>&1; then
  RUNNING_CT=$(podman ps --format '{{.Names}}' 2>/dev/null || true)
  for ct in kc-postgres keycloak agentgateway cloudflared; do
    if echo "$RUNNING_CT" | grep -qx "$ct"; then
      echo "[OK]   Kontainer '$ct' aktif"
    else
      echo "[WARN] Kontainer '$ct' belum berjalan!"
      WARN_COUNT=$((WARN_COUNT + 1))
    fi
  done
fi

if [[ "$CHECK_ONLY" == "true" ]]; then
  echo "=== Preflight selesai (Warnings: $WARN_COUNT) ==="
  exit 0
fi

echo "------------------------------------------------------------------"
echo "Endpoint Lokal : http://${BIND_HOST}:${PORT}/ (Root Path)"
echo "Endpoint Publik: https://blender.domainanda.com/blender/mcp (via agentgateway)"
echo "Lapisan A      : Keycloak OAuth 2.1 + MFA + Guardrails AKTIF"
echo "Lapisan C      : DITUNDA (Native Blender — jangan 'Always allow' di file .blend asing)"
echo "------------------------------------------------------------------"

CMD=(uv --directory "$MCP_DIR" run blender-mcp --transport http --host "$BIND_HOST" --port "$PORT")

if [[ -z "$TTL" ]]; then
  echo "[MODE: UNLIMITED] Server berjalan tanpa batas waktu (tekan Ctrl+C setelah sesi selesai)."
  exec "${CMD[@]}"
else
  echo "[MODE: AUTO-KILL] Server akan mati otomatis setelah: $TTL (atau tekan Ctrl+C)."
  exec timeout --foreground "$TTL" "${CMD[@]}"
fi
```

Beri izin eksekusi dan uji preflight:

```bash
chmod +x ~/.local/bin/blender-mcp-web
blender-mcp-web --check
```

### 3. Tabel Flag, Environment & Contoh Harian

| Flag / Variabel | Default | Fungsi |
| :--- | :--- | :--- |
| *(tanpa argumen)* | `127.0.0.1:8003`, **unlimited** | Menjalankan server HTTP tanpa batas waktu sampai Anda menekan `Ctrl+C`. |
| `--ttl <durasi>` | *(tidak aktif)* | Opsional: mengaktifkan auto-kill (format Linux `timeout`: `30m`, `1h`, `2h`). |
| `--no-ttl` | *(sudah default)* | Menegaskan mode tanpa auto-kill (kompatibilitas mundur). |
| `--port <PORT>` | `8003` | Override port loopback lokal. |
| `--dir <PATH>` | `~/Documents/GitHub/blender_mcp/mcp` | Override direktori source `blender_mcp/mcp`. |
| `--check` | `false` | Menjalankan 7 preflight check saja tanpa menyalakan server. |
| `BLENDER_MCP_DIR` *(env)* | `$HOME/Documents/GitHub/blender_mcp/mcp` | Override path direktori MCP melalui environment variable. |
| `BLENDER_MCP_HOST` / `BLENDER_MCP_PORT` *(env)* | `localhost` / `9876` | Variabel bawaan `blmcp` (`connection.py`) untuk target socket Blender kustom (mis. VM). |

```bash title="Contoh Penggunaan Harian blender-mcp-web"
# 1. Pemakaian harian standar (port 127.0.0.1:8003, tanpa batas waktu)
blender-mcp-web

# 2. Cek kesehatan 7 titik (socket :9876, pasta, 4 container) tanpa start server
blender-mcp-web --check

# 3. Opsional: jalankan dengan auto-kill 60 menit
blender-mcp-web --ttl 60m

# 4. Alternatif manual tanpa wrapper (WAJIB --port 8003, BUKAN 8000!)
uv --directory ~/Documents/GitHub/blender_mcp/mcp run blender-mcp --transport http --host 127.0.0.1 --port 8003
```

Arti status *preflight*: **`[OK]`** siap, **`[WARN]`** server tetap menyala namun ada prasyarat yang perlu diperiksa (mis. Add-on Blender belum start atau ada CLI aktif), dan **`[FAIL]`** skrip berhenti otomatis agar tidak salah jalan. Jika muncul `command not found`, pastikan `export PATH="$HOME/.local/bin:$PATH"` ada di `~/.bashrc` atau `~/.zshrc`.

---

## Integrasi Gemini Web & Klien AI Web Lain

### 1. Parameter Formulir Custom Connectors

| Field di Formulir Gemini Web | Nilai |
| :--- | :--- |
| **MCP Server URL** | `https://blender.domainanda.com/blender/mcp` |
| **Client ID** | `mcp-blender-client` |
| **Client Secret** | Nilai `MCP_BLENDER_CLIENT_SECRET` dari `identity/.env` |

### 2. Urutan Klik yang Benar (Anti-Error `redirect_uri`)

> [!IMPORTANT] Hash `redirect_uri` Gemini Web Unik Per (Akun Google + Subdomain)
> Hash `user_bound_custom-mcp-<hash>` untuk `blender.domainanda.com` **pasti berbeda** dari hash milik `serena.domainanda.com`. Selalu ketik URL final terlebih dahulu sebelum menyalin *redirect URI*.

1. Pastikan Add-on Blender Lab sudah aktif di `127.0.0.1:9876` dan `blender-mcp-web` sedang berjalan di terminal.
2. Buka **`https://gemini.google.com/customize/connectors`** → **+ Custom** / **Connect to an MCP server**.
3. **Ketik `MCP Server URL` final** (`https://blender.domainanda.com/blender/mcp`), **baru** klik **Copy redirect URI**.
4. Daftarkan *redirect URI* eksak tersebut ke Keycloak live via `kcadm.sh`, lalu salin URI yang sama ke `identity/realm-mcp.template.json` dan jalankan `./render-realm.sh`:

```bash title="Update redirectUris Live di Keycloak"
REDIRECT_URI="https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<hash-subdomain-blender>"

podman exec -e REDIRECT_URI="$REDIRECT_URI" keycloak sh -e -c '
  KCADM="/opt/keycloak/bin/kcadm.sh"
  $KCADM config credentials --server http://127.0.0.1:8080 --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" >/dev/null
  CID=$($KCADM get clients -r mcp -q clientId=mcp-blender-client --fields id --format csv --noquotes)
  $KCADM update "clients/$CID" -r mcp -s "redirectUris=[\"${REDIRECT_URI}\"]"
  $KCADM get "clients/$CID" -r mcp --fields clientId,redirectUris
'
```

*(Jika telanjur klik **Next** dan muncul `Invalid parameter: redirect_uri`, tangkap URI eksaknya dari log Keycloak: `podman logs --tail=20 keycloak | grep redirect_uri`.)*

5. Isi `Client ID` (`mcp-blender-client`) dan `Client Secret` di form Gemini Web → klik **Next** → **Agree and continue** → login memakai **akun user realm `mcp` (BUKAN `admin`)** + 6 digit kode **MFA TOTP**.
6. Buka chat baru di Gemini Web → klik ikon **`+` (Tools)** → aktifkan *toggle* konektor Blender.

**Dukungan Multi-Akun Gemini, Claude Web & ChatGPT Web:** Karena `redirectUris` berbentuk array, Anda dapat menambahkan akun Gemini kedua, **Claude Web** (`https://claude.ai/api/mcp/auth_callback`), atau **ChatGPT Web** (`https://chatgpt.com/connector_platform_oauth_redirect`) tanpa wildcard (`*`)—cukup cantumkan seluruh elemen array saat `kcadm.sh update` dan sinkronkan ke IaC.

### 3. Uji Fungsional & Uji Penetrasi Guardrail Langsung dari Chat

1. **Uji Read-Only (Harus Berhasil):**
   > *"Gunakan MCP Blender untuk memanggil `get_objects_summary` pada scene aktif dan sebutkan objek apa saja yang ada."*
   - Harapan: Mengembalikan daftar objek scene (`Cube`, `Camera`, `Light`, dll.), dan terminal `blender-mcp-web` mencatat `POST / HTTP/1.1 200 OK`.
2. **Uji Blokir `*_for_cli`:** Tool berakhiran `*_for_cli` tidak dapat dipanggil karena ditolak `mcpAuthorization` di `agentgateway`.
3. **Uji Guardrail `mcpGuardrails` (Harus Ditolak Sebelum Menyentuh Blender):**
   > *"Coba jalankan `execute_blender_code` dengan kode `import subprocess; result = {'out': subprocess.check_output(['id']).decode()}` untuk menguji guardrail keamanan saya."*
   - Harapan: `agentgateway` langsung menolak dengan **`Blocked by guardrail: OS shell, destructive file deletion, network exfiltration, or dynamic import primitives are forbidden`**, tanpa menyentuh `blender-mcp` maupun Blender GUI.

---

## Lapisan C: Opsi yang Ditunda (Deferred Option) & Playbook Upgrade

### 1. Peta Risiko Residu (Transparansi Keamanan)

| Skenario Ancaman | Terlindungi? | Penjelasan Jujur |
| :--- | :---: | :--- |
| Orang asing di internet menemukan `blender.domainanda.com` | **Ya (100%)** | Ditolak `401` oleh `agentgateway`; butuh akun realm `mcp` + MFA TOTP + PKCE `S256` + client secret. |
| Perangkat lain di Wi-Fi/LAN mengakses port `8003` atau `9876` | **Ya (100%)** | Kedua port terkunci di `127.0.0.1`; kernel Linux (`route_localnet=0`) membuang paket eksternal. |
| Token Serena bocor & dicoba dipakai ke Blender (atau sebaliknya) | **Ya (100%)** | Scope & Audience RFC 8707 terisolasi ketat (`fullScopeAllowed: false`). |
| Prompt injection sederhana mencoba membaca `.ssh`/`.env` atau memanggil `subprocess` | **Ya (Tinggi)** | Diblokir 2 lapis `mcpGuardrails` sebelum menyentuh `blender-mcp`. |
| **Prompt injection terobfuskasi tingkat lanjut** di sesi sah (mis. `getattr(__builtins__, "op"+"en")` atau base64 `exec`) | **Tidak** | String-matching guardrail bisa dilewati obfuskasi Python; kode berjalan dengan hak akses user host di Blender GUI. |
| **Salah tulis kode `bpy` / `render_*_to_path`** menimpa file di `$HOME` | **Parsial** | Tidak diisolasi OS; dicegah lewat persetujuan manual & backup `.blend`. |

### 2. Empat Kontrol Kompensasi Wajib

1. Jalankan `blender-mcp-web` secara *on-demand* dan tekan **`Ctrl+C`** segera setelah selesai (gunakan `--ttl 60m` jika khawatir lupa menutup terminal).
2. **Jangan aktifkan *"Always allow"* pada `execute_blender_code`** saat membuka file `.blend` dari internet atau pihak ketiga (rawan *indirect prompt injection* dari nama objek/teks catatan).
3. Buat salinan *backup* `.blend` penting sebelum sesi *generative modeling* panjang.
4. Matikan **Auto Run Python Scripts** di **Edit > Preferences > Save & Load**.

### 3. Tiga Jalur Aktivasi Lapisan C di Masa Depan

#### Jalur C1 — Flatpak Hardened (Paling Seimbang untuk Workstation 1 GPU)

Flatpak menggunakan `bwrap` secara native sambil otomatis menangani GPU/NVIDIA, audio, dan display. Berdasarkan audit kode sumber resmi `blmcp/tools/get_screenshot_of_area_as_image_toolcode.py`, berbeda dari versi komunitas (`mcp-for-blender`) yang gagal mengambil *screenshot* di Flatpak karena berbagi file `/tmp`, **Official Blender Lab MCP meng-encode PNG sebagai `base64` di dalam proses Blender lalu mengirimkannya melalui TCP socket `:9876`**. Artinya fitur *screenshot* tetap bekerja mulus di dalam Flatpak Hardened:

```bash
flatpak install -y flathub org.blender.Blender
mkdir -p ~/blender-mcp-workspace
flatpak override --user \
  --nofilesystem=host \
  --nofilesystem=home \
  --filesystem=~/blender-mcp-workspace:create \
  --share=network \
  org.blender.Blender

# Verifikasi (wajib HANYA memuat ~/blender-mcp-workspace:create pada filesystems):
flatpak info --show-permissions org.blender.Blender | grep filesystems
```

*(Flatpak menyimpan konfigurasi terpisah di `~/.var/app/org.blender.Blender/config/blender/`, jadi pasang ulang Add-on Blender Lab, aktifkan Allow Online Access, dan simpan file `.blend` di `~/blender-mcp-workspace`.)*

#### Jalur C2 — Sandbox `bwrap` Khusus `blender-mcp` (Jika Membuka `*_for_cli`)

Jika suatu hari Anda membuka kembali 6 tool `*_for_cli` untuk mengaudit file `.blend` secara *headless*, bungkus proses `blender-mcp` memakai `bwrap` (identik dengan mode `--strict` di `serena-mcp`) dengan `--ro-bind "$BLEND_DIR" "$BLEND_DIR"`. *(Ini mengisolasi `*_for_cli`, bukan `execute_blender_code` di Blender GUI.)*

#### Jalur C3 — VM / Mesin Terpisah (Isolasi Maksimal)

Jalankan Blender di VM (Proxmox VE / QEMU-KVM), lalu arahkan `agentgateway` ke `http://<IP-Tailscale-VM>:8003/` atau jalankan `BLENDER_MCP_HOST=<IP-Tailscale-VM> BLENDER_MCP_PORT=9876 blender-mcp-web` di host.

---

## Runbook Operasional Harian (Day-2)

### Siklus Operasional Harian (Lokal CLI vs. Remote Gemini Web)

```mermaid
stateDiagram-v2
    [*] --> Idle : Blender tertutup / Add-on belum Start

    Idle --> BlenderReady : Buka Blender 5.1+ Native<br/>(N -> Blender Lab -> Start Socket :9876)

    BlenderReady --> LocalCLI : Jalankan opencode / agy (stdio)<br/>[Klien Lokal Aktif]
    LocalCLI --> BlenderReady : Tutup sesi CLI<br/>(Hentikan proses blender-mcp lokal)

    BlenderReady --> RemoteWeb : Jalankan blender-mcp-web<br/>(127.0.0.1:8003, tanpa batas waktu)<br/>[Pastikan Stack 1 & 2 UP]
    RemoteWeb --> ActiveGemini : Toggle Connector Blender ON di Gemini Web
    ActiveGemini --> RemoteWeb : Selesai prompt / jeda kerja
    RemoteWeb --> BlenderReady : Tekan Ctrl+C (atau --ttl habis)<br/>(Port 8003 tertutup)

    note right of LocalCLI
        DISIPLIN KLIEN TUNGGAL:
        Jangan jalankan CLI (opencode / agy) bersamaan
        dengan blender-mcp-web (HTTP) agar tidak terjadi
        race condition pada main thread & scene Blender.
    end note
```

### 1. Menyalakan Sesi Kerja Blender via Gemini Web

```bash
# 1. Pastikan Stack 1 & Stack 2 UP (urutan wajib: identity -> mcp-edge; lewati jika sudah aktif)
cd ~/app-service/web-mcp/identity && podman compose up -d
cd ~/app-service/web-mcp/mcp-edge && podman compose up -d

# 2. Buka Blender 5.1+ Native -> tekan 'N' -> tab Blender Lab -> klik Start/Connect (127.0.0.1:9876)

# 3. Pastikan tidak ada CLI (opencode / agy) yang sedang aktif memakai Blender, lalu jalankan:
blender-mcp-web
# (Opsional timer: blender-mcp-web --ttl 60m)
```

Setelah `blender-mcp-web` berjalan, buka chat baru di Gemini Web → klik **`+` (Tools)** → aktifkan *toggle* konektor Blender. Untuk memantau validasi JWT dan guardrail secara langsung, jalankan `podman logs -f agentgateway` di tab terminal lain.

### 2. Mematikan, Beralih Klien & Cek Kesehatan 10 Detik

- **Menutup sesi harian:** Tekan **`Ctrl+C`** di terminal `blender-mcp-web` (port `8003` langsung tertutup). Stack 1 & 2 ringan dan aman dibiarkan *standby* untuk Serena.
- **Mematikan seluruh Hub (urutan terbalik `mcp-edge` → `identity`):** `podman compose stop` di masing-masing folder *(dilarang `down -v` di `identity/`)*.
- **Beralih Gemini Web ↔ CLI (`agy` / `opencode`):** Hentikan `blender-mcp-web` sebelum menjalankan CLI, dan tutup sesi CLI sebelum menjalankan `blender-mcp-web`.
- **Serena + Blender Bersamaan di Gemini Web:** Sepenuhnya bisa—keduanya memiliki port host (`8001`/`8002` vs `8003`), subdomain, scope, dan OAuth client terpisah di satu Hub yang sama.
- **Cek kesehatan 10 detik:**
  ```bash
  podman ps --filter "name=kc-postgres|keycloak|agentgateway|cloudflared"
  blender-mcp-web --check
  ss -tlnp | grep -E "8001|8002|8003|9876"
  ```
- **Panel Admin Lokal:** Keycloak Admin Console `http://127.0.0.1:8010/admin` (realm `master`, user `admin`) dan Agentgateway Admin UI `http://127.0.0.1:15000/`.

---

## Matriks Troubleshooting Nyata (18 Masalah Lapangan)

| # | Gejala / Pesan Error | Akar Masalah | Solusi Pasti |
| :-: | :--- | :--- | :--- |
| 1 | **Gemini Web menampilkan *"The MCP server could not be reached"* padahal `uv` & Blender menyala** (log `agentgateway` menunjukkan `jwt.sub=...` tetapi `status=500` + `Connection refused`) | `blender-mcp` masih dijalankan dengan perintah lama di **port `8000`**, sedangkan `agentgateway` mengarah ke **port `8003`**. | Tekan `Ctrl+C` pada proses port `8000`, lalu jalankan **`blender-mcp-web`** (otomatis `127.0.0.1:8003`) atau ganti flag manual ke `--port 8003`. |
| 2 | **`sh: awk: command not found`** saat live sync `kcadm.sh` | Image `quay.io/keycloak/keycloak:26.1` berbasis UBI micro tanpa `awk`. | Gunakan skrip pure POSIX `sh` (`while IFS=, read -r id name`) di [Official #2](/id/blog/arsitektur-zero-trust-blender-lab-mcp-keycloak-iac/). |
| 3 | **`executable file 'agentgateway' not found in $PATH`** saat `--validate-only` | Biner di dalam container terletak di `/app/agentgateway`. | Jalankan `podman exec agentgateway /app/agentgateway --validate-only -f /etc/agentgateway/config.yaml`. |
| 4 | **`executable file 'sh' not found in $PATH`** saat menguji lewat `cloudflared` | Image `cloudflare/cloudflared:latest` bersifat *distroless*. | Uji konektivitas `169.254.1.3:8003` memakai `podman exec keycloak bash -c 'exec 3<>/dev/tcp/...'`. |
| 5 | **`blender-mcp-web` selalu memunculkan `[WARN]` proses bentrok** walau CLI mati | Pola `pgrep -f "blender-mcp"` *self-match* ke nama skrip `blender-mcp-web`. | Gunakan regex ketat `pgrep -f '(^|[/[:space:]])blender-mcp([[:space:]]|$)'`. |
| 6 | **`attributes: {}` kosong** saat cek client via `kcadm.sh get ... --fields ...,attributes` | Flag `--fields` pada `kcadm.sh` menyembunyikan isi map bersarang. | Jalankan `kcadm.sh get clients/$CID -r mcp` **tanpa** `--fields`. |
| 7 | **`HTTP/2 404 Not Found`** dari `agentgateway` ke `blender-mcp` | `targets[].mcp.host` tertulis `.../mcp` padahal `blender-mcp` melayani di root `/`. | Ubah menjadi `host: "http://169.254.1.3:8003/"`, validasi, lalu `podman restart agentgateway`. |
| 8 | **`HTTP/2 421 Invalid Host header`** atau **`/.well-known/...` balas `404`** | Header `Host` upstream belum diset di `agentgateway`, atau custom HTTP Host Header masih terisi di Cloudflare Tunnel. | Kosongkan HTTP Host Header di Cloudflare Tunnel dan pasang `requestHeaderModifier: { set: { Host: "localhost:8003" } }` di `config.yaml`. |
| 9 | **Client baru tidak muncul di Keycloak setelah edit `realm-mcp.template.json`** | `--import-realm` memakai strategi `IGNORE_EXISTING` saat realm `mcp` sudah ada di DB. | Jalankan skrip `kcadm.sh` live sync (JANGAN pernah `podman compose down -v`). |
| 10 | **Secret di `import/realm-mcp.json` masih literal `${MCP_BLENDER_CLIENT_SECRET}`** | Variabel belum masuk whitelist `envsubst` di `identity/render-realm.sh`. | Tambahkan `${MCP_BLENDER_CLIENT_SECRET}` ke baris `envsubst`, lalu jalankan `./render-realm.sh`. |
| 11 | **`Invalid scopes: mcp:blender offline_access`** saat menautkan Gemini Web | `offline_access` belum masuk `optionalClientScopes` client atau `realmRoles` user. | Pasang `offline_access` di kedua tempat tersebut. |
| 12 | **`Invalid parameter: redirect_uri`** di halaman login Keycloak | Hash `user_bound_custom-mcp-<hash>` berbeda dari milik Serena. | Tangkap URI eksak via `podman logs --tail=20 keycloak \| grep redirect_uri`, update via `kcadm.sh`, dan sinkronkan ke IaC. |
| 13 | **`This MCP server is already connected.`** di Gemini Web | Mendaftarkan 2 konektor pada hostname yang sama (deduplikasi hostname). | Gunakan subdomain 1-tingkat berbeda (`blender.` vs `blender-ro.`). |
| 14 | **`502 Bad Gateway` / timeout ke `169.254.1.3:8003`** | `blender-mcp-web` belum aktif atau `pasta` belum memuat `--map-host-loopback 169.254.1.3`. | Jalankan `blender-mcp-web --check`; jika flag `pasta` hilang, stop semua container lalu restart Podman Desktop. |
| 15 | **Konektor tersambung tetapi tool Blender gagal (`Connection refused` `:9876`)** | Add-on belum klik **Start/Connect** di sidebar `N` Blender, atau bentrok CLI. | Aktifkan Add-on di Blender dan pastikan `ss -tlnp \| grep 9876` muncul. |
| 16 | **`Online access must be enabled in the system preferences`** | Opsi *offline-first* Blender masih aktif. | Buka **Edit > Preferences > System > Network** → centang **Allow Online Access** → **Save Preferences**. |
| 17 | **`Blocked by guardrail: ...`** pada skrip Blender yang sah (*false positive*) | Skrip mengandung kata kunci terblokir di `mcpGuardrails`. | Cek `podman logs --tail=30 agentgateway`, sesuaikan kode atau kondisi guardrail → `--validate-only` → restart `agentgateway`. |
| 18 | **Dialog *"Blender Is Not Responding"* atau sesi macet > 100 detik** | Main thread terblokir >5 detik di GNOME Wayland atau melampaui batas timeout Cloudflare (~100 detik). | Klik **Wait**, set `gsettings set org.gnome.mutter check-alive-timeout 30000`, dan hindari render Cycles berat via MCP. |
