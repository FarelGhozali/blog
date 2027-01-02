---
title: "Sandbox Bubblewrap 3 Mode untuk Serena MCP, Integrasi Gemini Web & Runbook Day-2"
seoTitle: "Serena MCP Bagian 4: bwrap 3 Mode, Gemini & Day-2"
description: "Bagian 4 seri Serena MCP: skrip wrapper bwrap 3 mode, panduan ganti mode, integrasi Gemini Web multi-akun, runbook harian Day-2, dan 16 troubleshooting nyata."
pubDate: 2026-12-31
lang: "id"
tags: ["mcp", "serena", "security", "zero-trust", "gemini", "keycloak", "linux", "fedora", "debugging"]
series: "Serena MCP: Dari Lokal ke Zero-Trust"
seriesOrder: 4
draft: false
---

Pada [Bagian 2](/id/blog/arsitektur-zero-trust-serena-mcp-keycloak-iac/) dan [Bagian 3](/id/blog/edge-gateway-serena-mcp-agentgateway-cloudflare-podman-loopback/), kita telah mendirikan Lapisan A (Keycloak 26.1 IaC + Solo.io `agentgateway`), Lapisan B (Cloudflare Tunnel 3 subdomain + WAF blokir `/admin`), serta pemetaan *host-loopback* Rootless Podman (`169.254.1.3` → `127.0.0.1`).

Artikel penutup dalam seri **Serena MCP: Dari Lokal ke Zero-Trust** ini melengkapi **Lapisan C** sekaligus dirancang sebagai **halaman *bookmark* operasional harian (*Day-2*)**:

1. **Unit 3 (`~/.local/bin/serena-mcp`):** Membungkus proses Serena *native* dengan **Bubblewrap (`bwrap`)** dalam 3 profil (`--strict`, `--wide`, `--unrestricted`) beserta panduan lengkap berganti mode.
2. **Integrasi Gemini Web & Klien AI Web Lain:** Pemetaan *Client ID/Secret*, cara kerja hash `redirect_uri` per subdomain, alur login/MFA perdana di Keycloak, dan dukungan multi-akun (termasuk Claude Web & ChatGPT Web).
3. **Runbook Operasional Harian & Matriks 16 Troubleshooting Nyata:** Prosedur *start/stop*, cek kesehatan cepat, dan solusi lengkap untuk setiap galat lapangan yang terverifikasi.

---

## Unit 3: Sandbox Bubblewrap (`bwrap`) 3 Mode

Lapisan A menyaring siapa yang boleh masuk, sementara **Lapisan C** membatasi daya rusak apabila sesi sah terkena *prompt injection*. Karena Serena tetap dijalankan *native* di host agar dapat memanggil *binary* LSP lokal (`gopls`, `pyright`, `typescript-language-server`, `@astrojs/language-server`), kita mengisolasinya dengan **Bubblewrap (`bwrap`)**—mekanisme *user namespace* ringan yang juga digunakan oleh Flatpak.

> [!NOTE] Catatan Teknis `bwrap` agar Serena & LSP Lokal Berjalan Mulus
> - **Mount Writable Wajib:** Serena menulis log, `memories/`, dan `serena_config.yml` ke **`$HOME/.serena`** serta *cache* `uv`/LSP ke **`$HOME/.cache`**. Tanpa `--bind` *writable* pada keduanya, Serena langsung *crash* dengan `OSError: [Errno 30] Read-only file system`.
> - **Portabilitas Toolchain LSP:** Direktori *toolchain* opsional (`~/go`, `~/.npm-global`, `~/.nvm`, `~/.cargo`, `/run/user/$UID/fnm_multishells`) serta `/run/systemd/resolve` (agar *symlink* DNS `/etc/resolv.conf` di Fedora berfungsi) di-mount *read-only* memakai **`--ro-bind-try`** sehingga otomatis dilewati jika tidak tersedia di mesin lain.
> - **Proyek di Luar `$HOME` pada Mode `--wide`:** Jika folder proyek berada di luar `$HOME` (misalnya `/tmp` atau `/mnt`), skrip otomatis menambahkan `--bind "$PROJECT_DIR" "$PROJECT_DIR"` agar tidak tertutup oleh `--tmpfs /tmp`.

### 1. Opsi 1: Jalur Cepat Tanpa `bwrap`

Jika sewaktu-waktu Anda ingin menjalankan Serena langsung tanpa isolasi *filesystem* `bwrap` (Lapisan A, WAF, dan isolasi kernel `127.0.0.1` tetap aktif penuh):

```bash
# Jalur harian (Strict -> 127.0.0.1:8001)
serena start-mcp-server --agent-interface tools --transport streamable-http --host 127.0.0.1 --port 8001 --project /path/ke/proyek

# Jalur break-glass (Unrestricted -> 127.0.0.1:8002, mati otomatis dalam 30 menit)
timeout --foreground 30m serena start-mcp-server --agent-interface tools --transport streamable-http --host 127.0.0.1 --port 8002 --project /path/ke/proyek
```

### 2. Opsi 2: Skrip Wrapper Lengkap (`~/.local/bin/serena-mcp`) — Direkomendasikan

Simpan skrip berikut lalu beri izin eksekusi (`chmod +x ~/.local/bin/serena-mcp`):

```bash title="~/.local/bin/serena-mcp"
#!/usr/bin/env bash
set -euo pipefail

MODE="strict"
PROJECT_DIR="$(pwd)"
TTL="30m"
BIND_HOST="127.0.0.1"
CUSTOM_PORT=""

usage() {
  echo "Penggunaan:"
  echo "  serena-mcp [path_proyek]                             # Mode 1: strict (Default, 127.0.0.1:8001)"
  echo "  serena-mcp --wide [path_proyek]                      # Mode 2: wide + secret masking (127.0.0.1:8001)"
  echo "  serena-mcp --unrestricted [--ttl 30m] [path_proyek]  # Mode 3: break-glass tanpa bwrap (127.0.0.1:8002)"
  echo "Opsi tambahan:"
  echo "  --port <PORT>                                        # Override port default (8001/8002)"
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --strict) MODE="strict"; shift ;;
    --wide) MODE="wide"; shift ;;
    --unrestricted) MODE="unrestricted"; shift ;;
    --ttl) TTL="$2"; shift 2 ;;
    --port) CUSTOM_PORT="$2"; shift 2 ;;
    -h|--help) usage ;;
    *) PROJECT_DIR="$(realpath "$1")"; shift ;;
  esac
done

if [[ ! -d "$PROJECT_DIR" ]]; then
  echo "Error: direktori proyek tidak ditemukan: $PROJECT_DIR" >&2
  exit 1
fi

PORT="${CUSTOM_PORT:-8001}"
if [[ "$MODE" == "unrestricted" && -z "$CUSTOM_PORT" ]]; then
  PORT="8002"
fi

SERENA_CMD=(serena start-mcp-server --agent-interface tools --transport streamable-http --host "$BIND_HOST" --port "$PORT" --project "$PROJECT_DIR")
USER_RUN_DIR="/run/user/$(id -u)"

if [[ "$MODE" == "strict" ]]; then
  mkdir -p "$HOME/.serena" "$HOME/.cache"
  echo "[STRICT MODE] ${BIND_HOST}:${PORT} | Folder terkunci di: $PROJECT_DIR"
  exec bwrap \
    --ro-bind /usr /usr \
    --ro-bind-try /bin /bin \
    --ro-bind-try /lib /lib \
    --ro-bind-try /lib64 /lib64 \
    --ro-bind /etc /etc \
    --ro-bind-try /run/systemd/resolve /run/systemd/resolve \
    --ro-bind "$HOME/.local" "$HOME/.local" \
    --bind "$HOME/.serena" "$HOME/.serena" \
    --bind "$HOME/.cache" "$HOME/.cache" \
    --ro-bind-try "$HOME/go" "$HOME/go" \
    --ro-bind-try "$HOME/.npm-global" "$HOME/.npm-global" \
    --ro-bind-try "$HOME/.nvm" "$HOME/.nvm" \
    --ro-bind-try "$HOME/.cargo" "$HOME/.cargo" \
    --ro-bind-try "$USER_RUN_DIR/fnm_multishells" "$USER_RUN_DIR/fnm_multishells" \
    --proc /proc \
    --dev /dev \
    --tmpfs /tmp \
    --bind "$PROJECT_DIR" "$PROJECT_DIR" \
    --chdir "$PROJECT_DIR" \
    --unshare-pid \
    --die-with-parent \
    "${SERENA_CMD[@]}"

elif [[ "$MODE" == "wide" ]]; then
  mkdir -p "$HOME/.serena" "$HOME/.cache"
  MASK_ARGS=()
  # Tambahkan folder infrastruktur/rahasia Anda di daftar ini agar tertutup tmpfs kosong
  for secret_dir in \
    "$HOME/.ssh" \
    "$HOME/.gnupg" \
    "$HOME/.aws" \
    "$HOME/.config/containers" \
    "$HOME/app-service"; do
    if [[ -d "$secret_dir" ]]; then
      MASK_ARGS+=(--tmpfs "$secret_dir")
    fi
  done
  EXTRA_PROJECT_BIND=()
  case "$PROJECT_DIR" in
    "$HOME"|"$HOME"/*) ;;
    *) EXTRA_PROJECT_BIND=(--bind "$PROJECT_DIR" "$PROJECT_DIR") ;;
  esac
  echo "[WIDE MODE] ${BIND_HOST}:${PORT} | Akses HOME dengan Secret Masking aktif"
  exec bwrap \
    --ro-bind /usr /usr \
    --ro-bind-try /bin /bin \
    --ro-bind-try /lib /lib \
    --ro-bind-try /lib64 /lib64 \
    --ro-bind /etc /etc \
    --ro-bind-try /run/systemd/resolve /run/systemd/resolve \
    --ro-bind-try "$USER_RUN_DIR/fnm_multishells" "$USER_RUN_DIR/fnm_multishells" \
    --proc /proc \
    --dev /dev \
    --tmpfs /tmp \
    --bind "$HOME" "$HOME" \
    "${MASK_ARGS[@]}" \
    "${EXTRA_PROJECT_BIND[@]}" \
    --chdir "$PROJECT_DIR" \
    --unshare-pid \
    --die-with-parent \
    "${SERENA_CMD[@]}"

elif [[ "$MODE" == "unrestricted" ]]; then
  echo "[UNRESTRICTED BREAK-GLASS] ${BIND_HOST}:${PORT} | Auto-kill dalam: $TTL"
  echo "PERINGATAN: Jangan gunakan 'Always allow' di Web AI pada mode ini!"
  exec timeout --foreground "$TTL" "${SERENA_CMD[@]}"
fi
```

> [!WARNING] Penting untuk Pengguna Serena v2: Wajib Flag `--agent-interface tools`
> Mulai **Serena v2**, konfigurasi global `~/.serena/serena_config.yml` dapat mengaktifkan mode modern `agent_interface: REPL`, yang hanya mengekspos **3 *tool*** (`activate_project`, `initial_instructions`, `serena_repl`) dan membungkus seluruh aksi baca file, edit kode, **hingga eksekusi terminal (`shell` *facade*)** ke dalam 1 *tool* tunggal `serena_repl`.
>
> Jika mode `REPL` digunakan lewat Web AI + `agentgateway`, muncul dua dampak kritis:
> 1. **Kontrol izin di Gemini Web tidak granular:** Bagian *Available actions* hanya menampilkan 3 baris—Anda tidak bisa mengatur `read_file` = *Allow* dan `replace_symbol_body` = *Ask* secara terpisah.
> 2. **Aturan blokir shell di jalur Strict (`/strict/mcp`) bisa ter-bypass:** `agentgateway` memblokir nama *tool* `execute_shell_command`, tetapi di mode `REPL` AI memanggil `serena_repl` lalu tetap bisa mengeksekusi shell lewat kode Python di dalamnya.
>
> Dengan memasang `--agent-interface tools` langsung di wrapper `~/.local/bin/serena-mcp`, seluruh ~29 *tool* granular kembali diekspos satu per satu khusus untuk jalur Web AI (28 *tool* tampil di `/strict/mcp` dengan `execute_shell_command` terblokir keras, 29 *tool* di `/unrestricted/mcp`) tanpa perlu mengubah konfigurasi `REPL` lokal Anda.

### 3. Perbandingan 3 Mode & Daftar Flag

| Mode | Perintah | Port Host (`127.0.0.1`) | Endpoint & Client OAuth | Akses Filesystem OS | Kebijakan `agentgateway` | Kapan Dipakai? |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`--strict`** *(default)* | `serena-mcp [dir]` | `8001` | `/strict/mcp` (`mcp-strict-client`) | **Hanya 1 folder proyek** (+ `~/.serena`, `~/.cache`, dan *binary* LSP *read-only*). Direktori lain di `$HOME` tidak ada sama sekali. | `execute_shell_command` **diblokir**; argumen `.ssh`/`.env` **ditolak** `mcpGuardrails`. | **Pemakaian harian (95% waktu)** saat mengerjakan 1 repositori. |
| **`--wide`** | `serena-mcp --wide [dir]` | `8001` | `/strict/mcp` (`mcp-strict-client`) | Seluruh `$HOME`, **kecuali** `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config/containers`, dan `~/app-service` (*secret masking* via `--tmpfs` kosong). | Tetap lewat `/strict/mcp` (shell **diblokir** + `.ssh`/`.env` **ditolak**). | Saat perlu membaca referensi lintas proyek di `$HOME` tanpa membuka akses shell atau folder rahasia. |
| **`--unrestricted`** *(break-glass)* | `serena-mcp --unrestricted [dir]` | `8002` | `/unrestricted/mcp` (`mcp-unrestricted-client`) | **Penuh tanpa `bwrap`** (akses semua file non-root yang tidak membutuhkan `sudo`), **mati otomatis** setelah `--ttl` (default `30m`). | Semua *tool* **diizinkan** (termasuk shell, tanpa `mcpGuardrails`). | Hanya saat benar-benar butuh eksekusi shell atau akses lintas sistem non-root sementara. |

Daftar lengkap seluruh flag dan argumen:

| Flag / Argumen | Default | Fungsi |
| :--- | :--- | :--- |
| `[path_proyek]` | `$(pwd)` *(folder terminal aktif)* | Path folder proyek target. Jika kosong, otomatis memakai direktori tempat perintah dijalankan. |
| `--strict` | *(aktif default)* | Mode Strict (`bwrap` terkunci ke 1 folder proyek, port `8001`). |
| `--wide` | — | Mode Wide (`bwrap` seluruh `$HOME` + *secret masking*, port `8001`). |
| `--unrestricted` | — | Mode Unrestricted (tanpa `bwrap`, port `8002`, *auto-kill* via `timeout`). |
| `--ttl <durasi>` | `30m` | Durasi *auto-stop* khusus `--unrestricted` (format Linux `timeout`: `10m`, `1h`, `90s`). |
| `--port <PORT>` | `8001` *(strict/wide)* / `8002` *(unrestricted)* | Mengganti port lokal bila perlu pengujian paralel tanpa bentrok. |
| `-h` / `--help` | — | Menampilkan ringkasan bantuan di terminal. |

Contoh perintah harian:

```bash
# 1. Mode strict di direktori kerja saat ini (pwd)
cd ~/projects/my-app && serena-mcp

# 2. Mode strict langsung menyebut path proyek dari mana saja
serena-mcp ~/projects/my-app

# 3. Mode wide (akses lintas folder di $HOME, folder rahasia tetap tersembunyi)
serena-mcp --wide ~/projects/my-app

# 4. Mode unrestricted break-glass dengan durasi khusus (15 menit atau 1 jam)
serena-mcp --unrestricted --ttl 15m ~/projects/my-app
serena-mcp --unrestricted --ttl 1h ~/projects/my-app
```

### 4. Cara Berganti Mode, Pindah Proyek & Kustomisasi

1. **Berganti Restricted (`--strict`) ↔ Unrestricted (`--unrestricted`):**
   Karena keduanya memakai **port berbeda (`8001` vs `8002`)** serta **subdomain, endpoint, dan OAuth Client berbeda**, perpindahan dilakukan di dua sisi:
   - **Prasyarat sekali saja di Gemini Web:** Daftarkan konektor kedua untuk `https://serena-unrestricted.domainanda.com/unrestricted/mcp` memakai `mcp-unrestricted-client` sehingga Anda punya 2 konektor terpisah.
   - **Masuk ke Mode Unrestricted:** Hentikan sesi strict (`Ctrl+C`) jika perlu, jalankan `serena-mcp --unrestricted --ttl 30m /path/ke/proyek`, lalu di Gemini Web aktifkan *toggle* konektor `/unrestricted/mcp` dan matikan sementara `/strict/mcp` agar AI tidak bingung melihat *tool* ganda.
   - **Kembali ke Mode Strict:** Biarkan `--unrestricted` mati otomatis sesuai `--ttl` (atau tekan `Ctrl+C`), jalankan ulang `serena-mcp /path/ke/proyek`, lalu kembalikan *toggle* ke `/strict/mcp`.
   > [!WARNING] Jangan Klik "Always Allow" pada Konektor `/unrestricted/mcp`
   > Pada jalur *break-glass*, selalu setujui pemanggilan *tool* secara manual satu per satu agar tidak terjadi eksekusi shell tanpa pengawasan.
2. **Berganti Strict (`--strict`) ↔ Wide (`--wide`):**
   Keduanya berbagi **port `8001`** dan konektor `/strict/mcp` yang sama. Anda **tidak perlu mengubah apa pun di Gemini Web**—cukup tekan `Ctrl+C` di terminal lalu jalankan ulang dengan atau tanpa flag `--wide`. *(Karena berbagi port `8001`, `--strict` dan `--wide` tidak bisa berjalan bersamaan.)*
3. **Pindah Proyek di Mode yang Sama:**
   Tekan `Ctrl+C`, jalankan `serena-mcp /path/ke/proyek-baru`, lalu buka chat baru di AI Web agar gateway dan Serena membentuk `Mcp-Session-Id` baru.
4. **Pastikan `$PATH` & Kustomisasi:**
   - Jika muncul `command not found`, pastikan `export PATH="$HOME/.local/bin:$PATH"` ada di `~/.bashrc` atau `~/.zshrc`.
   - Untuk menambah lokasi *binary* LSP baru di `--strict`, tambahkan baris `--ro-bind-try "$HOME/<folder-lsp>" "$HOME/<folder-lsp>"`.
   - Untuk menyembunyikan folder rahasia tambahan di `--wide`, tambahkan path ke loop `for secret_dir in ...` (misalnya `"$HOME/Documents/app-service"` jika konfigurasi proyek disimpan di sana).

---

## Integrasi Gemini Web & Klien AI Web Lain

### 1. Tabel Parameter & Cara Melihat `Client ID` / `Client Secret`

Ringkasan nilai untuk diisi pada **`https://gemini.google.com/customize/connectors`** (klik **Connect to an MCP server**):

| Jalur | MCP Server URL | Client ID | Client Secret | Perintah Terminal Host |
| :--- | :--- | :--- | :--- | :--- |
| **Strict / Wide (Harian)** | `https://serena.domainanda.com/strict/mcp` | `mcp-strict-client` | `MCP_STRICT_CLIENT_SECRET` di `identity/.env` | `serena-mcp /path/ke/proyek` *(atau `--wide`)* |
| **Unrestricted (Break-Glass)** | `https://serena-unrestricted.domainanda.com/unrestricted/mcp` | `mcp-unrestricted-client` | `MCP_UNRESTRICTED_CLIENT_SECRET` di `identity/.env` | `serena-mcp --unrestricted /path/ke/proyek` |

Jika suatu saat lupa nilai *Client ID* atau *Client Secret*, Anda bisa mengeceknya dari 3 sumber:
1. **File lokal (tercepat):** `Client ID` di `identity/realm-mcp.template.json` (`"clientId"`), `Client Secret` di `identity/.env`.
2. **Keycloak Admin Console UI:** `http://127.0.0.1:8010/admin` (login realm `master` sebagai `admin`) → ganti realm ke **`mcp`** → **Clients** → pilih client → tab **Credentials**.
3. **CLI `kcadm.sh`:**
   ```bash
   podman exec keycloak sh -c '
     /opt/keycloak/bin/kcadm.sh config credentials --server http://127.0.0.1:8080 --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" >/dev/null
     CID=$(/opt/keycloak/bin/kcadm.sh get realms/mcp/clients -q clientId=mcp-unrestricted-client --fields id --format csv --noquotes)
     /opt/keycloak/bin/kcadm.sh get "realms/mcp/clients/$CID/client-secret"
   '
   ```

### 2. Cara Kerja Hash `redirect_uri` Gemini Web & Langkah Menghubungkan

> [!IMPORTANT] Hash `redirect_uri` Berubah Per Kombinasi (Akun Google + Subdomain MCP)
> Redirect URI Gemini Web berbentuk `https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<hash>`. Nilai `<hash>` berubah setiap kali **akun Google** atau **hostname/subdomain MCP** berubah—artinya `serena.` dan `serena-unrestricted.` memiliki hash yang **berbeda**.
>
> - **Selalu ketik URL subdomain final** di kolom *MCP Server URL* **terlebih dahulu**, baru klik **Copy redirect URI**.
> - Jika telanjur klik **Next** dan layar Keycloak menampilkan **`We are sorry... Invalid parameter: redirect_uri`**, Anda bisa langsung menangkap URI eksak dari log Keycloak:
>   ```bash
>   podman logs --tail=20 keycloak | grep redirect_uri
>   ```
> - Pastikan domainnya resmi `https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-...`, lalu masukkan ke `redirectUris` pada `identity/realm-mcp.template.json`, jalankan `./render-realm.sh`, dan perbarui client live via Admin UI atau `kcadm.sh`.

Langkah menghubungkan jalur harian (`/strict/mcp`) maupun break-glass (`/unrestricted/mcp`):

1. Pastikan proses Serena aktif di terminal host (`serena-mcp /path/ke/proyek` untuk port `8001`, atau `serena-mcp --unrestricted /path/ke/proyek` untuk port `8002`).
2. Di **`https://gemini.google.com/customize/connectors`**, masukkan *MCP Server URL*, *Client ID*, dan *Client secret* dari tabel di atas lalu klik **Next**.
3. Muncul popup Google Account Linking bertajuk **`Link your Google Account and [Custom] Domainanda account`** (Google mengambil label nama secara otomatis dari domain utama Anda).
4. Gulir ke bawah lalu klik **Agree and continue** — browser akan mengalihkan Anda ke halaman login Keycloak (`auth.domainanda.com/realms/mcp/...`).

### 3. Alur Login Pertama Kali di Keycloak (Catatan Anti-Bingung)

Bagi yang baru pertama kali memakai Keycloak, tiga perilaku bawaan berikut sepenuhnya normal:

1. **Pemisahan Akun per Realm (WAJIB pakai user `mcp`, BUKAN `admin`):** Akun `admin` (`KC_BOOTSTRAP_ADMIN_USERNAME`) hanya berada di realm **`master`** untuk membuka panel lokal `http://127.0.0.1:8010/admin`. Memasukkan `admin` di halaman login publik `/realms/mcp` akan selalu ditolak (*Invalid username or password*)—ini disengaja demi Zero-Trust. Selalu login menggunakan `MCP_USERNAME` dan `MCP_USER_PASSWORD`.
2. **Pendaftaran MFA / OTP (`CONFIGURE_TOTP`) Hanya Sekali:** Karena `"requiredActions": ["CONFIGURE_TOTP"]` diset di template, login pertama akan menampilkan QR code untuk ditautkan ke aplikasi Authenticator (Aegis / Bitwarden / Google Authenticator). Pada sesi berikutnya QR tidak tampil lagi; cukup masukkan 6 digit kode OTP bila perlu login ulang.
3. **Layar *Update Account Information* & Persistensi State Volume:** Fitur *User Profile* Keycloak 26 mewajibkan `email`, `firstName`, dan `lastName` terisi. Karena sudah diisi di `identity/.env`, layar ini otomatis terlewati (jika dikosongkan, Keycloak menanyakannya satu kali tepat setelah setup MFA). Secret TOTP dan data profil tersimpan di volume PostgreSQL **`identity_kc_pg_data`**, bukan ditulis balik ke JSON—selama volume tersebut ada, Anda tidak akan diminta scan OTP lagi (dan berkat `offline_access`, sesi diperpanjang otomatis). Jika volume dihapus atau dibangun ulang di mesin baru dari file IaC, alur 1–3 terulang bersih satu kali.

### 4. Multi-Akun Gemini & AI Web Lain (Claude / ChatGPT Web)

Field `"redirectUris"` di Keycloak berbentuk **array (`[...]`)**, sehingga satu client bisa melayani banyak akun Gemini maupun klien AI Web lain yang mendukung MCP OAuth 2.1—seperti Claude Web (`https://claude.ai/api/mcp/auth_callback`) atau ChatGPT Web (`https://chatgpt.com/connector_platform_oauth_redirect`).

Tambahkan URI baru ke `identity/realm-mcp.template.json` + `./render-realm.sh`, lalu terapkan ke Keycloak live lewat Admin UI (`Valid redirect URIs` → *Add valid redirect URIs*) atau CLI `kcadm.sh` *(cantumkan seluruh elemen array agar URI lama tidak tertimpa)*:

```bash
podman exec keycloak sh -c '
  /opt/keycloak/bin/kcadm.sh config credentials --server http://127.0.0.1:8080 --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD"
  CID=$(/opt/keycloak/bin/kcadm.sh get realms/mcp/clients -q clientId=mcp-strict-client --fields id --format csv --noquotes)
  /opt/keycloak/bin/kcadm.sh update "realms/mcp/clients/$CID" -s '\''redirectUris=["https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<hash-akun-1>","https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<hash-akun-2>","https://claude.ai/api/mcp/auth_callback"]'\''
'
```

> [!WARNING] Jangan Pernah Memakai Wildcard (`*`) pada `redirectUris`
> Selalu daftarkan URI eksak satu per satu di dalam array—jangan menggunakan `"https://oauth-redirect.googleusercontent.com/*"` atau `"*"` agar *OAuth authorization code* hanya bisa dikirim ke akun dan klien yang Anda izinkan secara eksplisit.

---

## Runbook Operasional Harian (Day-2)

### 1. Menyalakan Sistem (Urutan Wajib: `identity` → `mcp-edge` → `serena-mcp`)

Stack 2 bergantung pada *network* `identity-net` dan JWKS dari `keycloak:8080`, sehingga Stack 1 selalu dinyalakan terlebih dahulu:

```bash
# 1. Jalankan Stack 1 (PostgreSQL + Keycloak)
cd ~/app-service/web-mcp/identity && podman compose up -d

# Tunggu ~10-15 detik sampai Keycloak siap (opsional: cek sampai muncul 200)
curl -s -o /dev/null -w "Keycloak OIDC: %{http_code}\n" http://127.0.0.1:8010/realms/mcp/.well-known/openid-configuration

# 2. Jalankan Stack 2 (agentgateway + cloudflared)
cd ~/app-service/web-mcp/mcp-edge && podman compose up -d

# 3. Jalankan Serena di terminal host untuk proyek yang sedang dikerjakan (pakai bwrap strict)
serena-mcp /path/ke/proyek
```

> [!TIP] Catatan Praktis Saat Start / Reboot
> - Jika `agentgateway` sempat menyala duluan sebelum Keycloak siap, cukup jalankan `podman restart agentgateway`.
> - Anda **tidak perlu** mengulang `./render-realm.sh` (kecuali mengubah `identity/.env` / template) dan **tidak perlu** menyentuh `containers.conf` lagi.

### 2. Mematikan Sistem

- **Hanya menutup akses proyek (paling praktis):** Tekan **`Ctrl+C`** di terminal `serena-mcp`. Port `127.0.0.1:8001` langsung tertutup; Stack 1 & Stack 2 ringan dan aman dibiarkan *standby*.
- **Mematikan seluruh kontainer (urutan terbalik: `mcp-edge` → `identity`):**
  ```bash
  cd ~/app-service/web-mcp/mcp-edge && podman compose stop
  cd ~/app-service/web-mcp/identity && podman compose stop
  ```

> [!CAUTION] Jangan Pakai `podman compose down -v` pada Stack `identity/`
> Flag `-v` akan **menghapus volume PostgreSQL `identity_kc_pg_data`**, sehingga seluruh database Keycloak, secret MFA OTP, dan profil akun di realm `mcp` akan terhapus permanen.

### 3. Cek Kesehatan Cepat & Panel Admin Lokal

```bash
# 1. Pastikan 4 kontainer aktif (kc-postgres harus healthy)
podman ps --filter "name=kc-postgres|keycloak|agentgateway|cloudflared"

# 2. Pastikan mapping host-loopback pasta aktif
ps -ef | grep "[p]asta"
# Wajib memuat: --map-host-loopback 169.254.1.3

# 3. Pastikan Serena listen hanya di 127.0.0.1 (bukan 0.0.0.0)
ss -tlnp | grep -E "8001|8002"
```

Panel administrasi lokal (tidak dapat dijangkau dari jaringan eksternal):

- **Keycloak Admin Console:** `http://127.0.0.1:8010/admin` (login realm `master` dengan user `admin`)
- **Agentgateway Admin UI:** `http://127.0.0.1:15000/`

---

## Matriks Troubleshooting Lengkap (16 Masalah Nyata)

Seluruh gejala di bawah pernah terjadi secara nyata saat merakit sistem ini beserta akar masalah dan solusi terverifikasinya:

| Gejala / Error | Akar Masalah | Solusi |
| :--- | :--- | :--- |
| **`unknown field 'jwksUrl'`** atau **`unknown variant 'replacePrefixMatch'`** di `agentgateway` | Skema `1.9.0-alpha.2` mengganti `jwksUrl` → `jwks.url` dan menghapus `replacePrefixMatch` demi format native `mcp: endpoints:`. | Gunakan blok `mcp: endpoints:` sesuai `mcp-edge/config.yaml` (Bagian 3) dan uji via `agentgateway --validate-only`. |
| **`SESSION_KEY` kosong / `cloudflared` gagal konek** | `TUNNEL_TOKEN` dan `SESSION_KEY` menempel di 1 baris tanpa *newline* di `mcp-edge/.env`. | Pisahkan menjadi 2 baris terpisah lalu jalankan `podman compose up -d --force-recreate`. |
| **Token Keycloak tidak punya claim `sub` / scope bawaan hilang** | `realm-mcp.json` mendefinisikan `clientScopes` tanpa menyertakan 6 *built-in scopes* (`basic`, `profile`, `email`, `roles`, `acr`, `web-origins`). | Sertakan seluruh *built-in scopes* di `realm-mcp.template.json` (Bagian 2) lalu impor ulang realm `mcp`. |
| **Aturan `mcpAuthorization` bocor atau `mcp.params` error** | String polos pada `mcpAuthorization.rules` dievaluasi sebagai **OR**, dan `mcp.params` tidak eksis di konteks `mcpAuthorization`. | Gunakan **`require:`** (AND, *fail-closed*) di `mcpAuthorization`, dan pindahkan filter `.ssh`/`.env` ke **`mcpGuardrails`** memakai **`toJson(mcp.params)`**. |
| **`/.well-known/oauth-protected-resource/...` membalas `404`** | Route manual berbasis `binds:` hanya mencocokkan `pathPrefix: /strict/mcp`. | Pindah ke format top-level `mcp: endpoints:` yang otomatis memasang rute `/.well-known/oauth-*`. |
| **Timeout ke `169.254.1.3:8001` / `502 Bad Gateway`** | Serena belum berjalan di `127.0.0.1:8001`, atau `pasta` di-spawn oleh `podman system service` lama sebelum `containers.conf` dibuat. | Pastikan Serena menyala di `127.0.0.1:8001` dan `ps -ef \| grep "[p]asta"` memuat `--map-host-loopback 169.254.1.3`; jika belum, stop semua kontainer dan restart Podman Desktop. |
| **`http://127.0.0.1:15000/` tidak bisa dibuka** | Nilai bawaan `adminAddr` di `agentgateway` hanya *bind* `127.0.0.1` di dalam kontainer. | Set `config: { adminAddr: "0.0.0.0:15000" }` di `mcp-edge/config.yaml` sambil tetap mem-publish `127.0.0.1:15000:15000` di `compose.yml`. |
| **`Something went wrong`** di `http://127.0.0.1:8010/admin` | `cloudflared` mati sementara `KC_HOSTNAME` mengarah ke domain publik HTTPS, atau kontainer `keycloak` belum di-recreate setelah mengubah `.env`. | Nyalakan Stack 2 (`mcp-edge`) dan recreate `keycloak` dengan `podman compose up -d --force-recreate`. |
| **Login user `admin` gagal di `auth.domainanda.com/realms/mcp`** | User `admin` hanya ada di realm `master` (panel lokal `127.0.0.1:8010/admin`), bukan di realm `mcp`. | Gunakan `MCP_USERNAME` (realm `mcp`) saat login OAuth dari AI Web. |
| **`Invalid scopes: mcp:strict offline_access`** (form Gemini mental ke *Account linking is required*) | Gemini Web meminta `offline_access` untuk *refresh token*, tetapi client belum punya `offline_access` di `optionalClientScopes` atau user belum punya role `offline_access`. | Tambahkan `offline_access` ke `optionalClientScopes` client dan ke `realmRoles` user di realm `mcp`. |
| **`OSError: Read-only file system: '~/.serena'`** saat memakai `bwrap` | Direktori `~/.serena` (dan `~/.cache`) belum di-mount *writable* (`--bind`) di dalam sandbox. | Gunakan skrip `~/.local/bin/serena-mcp` yang menyertakan `--bind "$HOME/.serena" "$HOME/.serena"` dan `--bind "$HOME/.cache" "$HOME/.cache"`. |
| **`We are sorry... Invalid parameter: redirect_uri`** di Keycloak | Hash `user_bound_custom-mcp-<hash>` Gemini berubah untuk setiap kombinasi **(akun Google + subdomain MCP)** baru. | Tangkap URI eksak dari `podman logs --tail=20 keycloak \| grep redirect_uri` (atau salin *Copy redirect URI* setelah mengetik URL subdomain final), lalu update `redirectUris`. |
| **`This MCP server is already connected.`** di Gemini Web | Gemini Web men-deduplikasi *custom MCP connector* berdasarkan **hostname** (bukan *path*), sehingga 2 *path* di subdomain yang sama dianggap duplikat. | Pisahkan menjadi 2 subdomain 1-tingkat (`serena.` dan `serena-unrestricted.`), lalu sesuaikan `audiences`/`resource` dan Audience Mapper di Keycloak. |
| **`HTTP 421 Invalid Host header`** | Header `Host` menuju Serena masih berupa domain publik sehingga ditolak proteksi *DNS rebinding* MCP SDK. | Pastikan `requestHeaderModifier` (`Host: "localhost:8001"` / `"localhost:8002"`) aktif di level `targets[].policies` pada `mcp-edge/config.yaml`. |
| **Bagian *Available actions* kosong di halaman detail konektor Gemini Web** | Gemini Web memanggil `initialize` dan `tools/list` secara *live* setiap halaman detail dibuka (bukan dari *cache* permanen). Saat server host (`8001`/`8002`) mati, `agentgateway` membalas `HTTP 500 Connection refused` sehingga daftar aksi disembunyikan. | Nyalakan `serena-mcp` (atau `--unrestricted`) terlebih dahulu di terminal host, lalu *refresh* halaman detail konektor di Gemini Web untuk melihat atau mengatur izin *Allow* / *Ask*. |
| **Hanya 3 *tool* (`serena_repl`) muncul di Gemini Web & blokir shell di Strict tembus (Serena v2)** | Konfigurasi global `~/.serena/serena_config.yml` memakai `agent_interface: REPL` yang membungkus operasi baca, edit, dan *facade* `shell` ke dalam 1 *tool* tunggal `serena_repl`. | Tambahkan `--agent-interface tools` pada `serena start-mcp-server` di `~/.local/bin/serena-mcp` agar Serena mengekspos ~29 *tool* granular secara terpisah dan aturan blokir `execute_shell_command` di `/strict/mcp` kembali efektif 100%. |

---

Dengan selesainya Bagian 4 ini, seluruh seri **Serena MCP: Dari Lokal ke Zero-Trust**—mulai dari fondasi lokal & LSP di [Bagian 1](/id/blog/menghubungkan-gemini-web-ke-codebase-lokal-serena-mcp/), identitas OAuth 2.1 + MFA di [Bagian 2](/id/blog/arsitektur-zero-trust-serena-mcp-keycloak-iac/), *edge policy gateway* + *loopback isolation* di [Bagian 3](/id/blog/edge-gateway-serena-mcp-agentgateway-cloudflare-podman-loopback/), hingga sandbox Bubblewrap 3 mode & runbook operasional harian—telah lengkap dan 100% siap direplikasi lintas mesin. Apabila Anda menggunakan konfigurasi ini pada proyek **Astro** atau mengalami kerusakan *venv* pasca-upgrade distro, lengkapi pula dengan referensi [mengatasi error Astro LSP di Serena MCP](/id/blog/mengatasi-error-astro-lsp-serena-mcp/) dan post-mortem [memperbaiki Serena MCP pasca upgrade Fedora 44 ke 45](/id/blog/memperbaiki-serena-mcp-rusak-upgrade-fedora-python/).
