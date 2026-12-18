---
title: "Mengatasi Error Astro LSP Saat Menjalankan Serena MCP Server"
seoTitle: "Mengatasi Error Astro LSP di Serena MCP Server"
description: "Analisis akar masalah IsADirectoryError pada Astro Language Server di Serena MCP (rglob *.astro) serta cara patch, otomasi skrip, dan pencegahannya."
pubDate: 2026-12-06
lang: "id"
tags: ["mcp", "serena", "astro", "lsp", "typescript", "debugging", "python", "linux"]
draft: false
---

Saat mengikuti panduan [menghubungkan AI Web (Gemini, ChatGPT, Claude) ke codebase lokal via Serena MCP](/id/blog/menghubungkan-gemini-web-ke-codebase-lokal-serena-mcp/) pada proyek yang memiliki kode **Astro** (baik proyek Astro mandiri maupun *monorepo* dengan sub-direktori *frontend* Astro), Anda mungkin menemui kondisi yang membingungkan: proses HTTP `uvicorn` berhasil menyala, tetapi beberapa detik kemudian inisialisasi *language server* gagal total.

Masalah ini bukan berasal dari kesalahan konfigurasi *tunnel* maupun sistem operasi, melainkan *bug* pada cara internal Serena memindai file `.astro` ketika direktori *cache* `.astro/` sudah terbentuk di dalam proyek.

---

## Gejala & Rantai Kegagalan

Ketika menjalankan perintah *server* MCP Serena dalam mode Streamable HTTP:

```bash
serena start-mcp-server \
  --transport streamable-http \
  --host 127.0.0.1 \
  --port 8001 \
  --project /path/absolut/ke/proyek
```

Terminal awalnya menampilkan `Application startup complete` dan `Uvicorn running on http://127.0.0.1:8001`, namun sekitar tiga detik kemudian muncul galat berikut:

```text
ERROR ... serena.ls_manager:_start_language_server:140 - Error starting language server astro:
  Failed to open 1 Astro file(s) on companion TypeScript server: frontend-astro/.astro

ERROR ... serena.lsp.lsp_backend:__exit__:342 - Language server initialization failed after 3.078 seconds
ERROR ... serena.task_executor:run_task:70 - Error during execution of Task-1:init_project_services:
  Failed to start 1 language server(s):
  astro: Failed to open 1 Astro file(s) on companion TypeScript server: frontend-astro/.astro

serena.ls_manager.LanguageServerManagerInitialisationError: Failed to start 1 language server(s):
astro: Failed to open 1 Astro file(s) on companion TypeScript server: frontend-astro/.astro
```

Jika ditelusuri melalui log Serena di `~/.serena/logs/<tanggal>/mcp_*.txt`, *traceback* Python menunjukkan pengecualian inti `IsADirectoryError`:

```python
Traceback (most recent call last):
  File ".../solidlsp/language_servers/astro_language_server.py", line 355, in _ensure_astro_files_indexed_on_ts_server
    with self._ts_server.open_file(astro_file) as file_buffer:
  File ".../solidlsp/ls.py", line 1441, in open_file
    fb = LSPFileBuffer(abs_path=absolute_file_path, ...)
  ...
  File ".../solidlsp/ls_utils.py", line 505, in read_file
    with open(file_path, encoding=encoding) as inp_file:
IsADirectoryError: [Errno 21] Is a directory: '/path/absolut/ke/proyek/frontend-astro/.astro'
```

Alur kegagalannya bergerak secara berantai hingga mematikan seluruh *backend* LSP:

```mermaid
flowchart TD
    A["_find_all_astro_files()<br/>Memanggil repo.rglob('*.astro')"] --> B["Ikut menangkap direktori<br/>frontend-astro/.astro/"]
    B --> C["_ensure_astro_files_indexed_on_ts_server()<br/>Membuka path sebagai file teks"]
    C --> D["FileUtils.read_file()<br/>Menghasilkan IsADirectoryError"]
    D --> E["AstroCompanionPreparationError &<br/>LanguageServerManagerInitialisationError"]
    E --> F["Task init_project_services gagal<br/>Seluruh backend LSP dimatikan"]
```

> [!WARNING] Dampak pada Proyek Multi-Bahasa (Polyglot / Monorepo)
> Meskipun proses `uvicorn` tetap berjalan di *port* `8001` dan *language server* lain (seperti PHP Intelephense atau TypeScript) sempat aktif, kegagalan pada satu *language server* membuat Serena membatalkan seluruh tugas `init_project_services`. Akibatnya, seluruh *tool* simbolik seperti `find_symbol` dan `replace_symbol_body` tidak dapat digunakan.

---

## Analisis Akar Masalah (*Root Cause*)

### 1. Perilaku `Path.rglob("*.astro")` pada Kode Serena

Pada paket `solidlsp` bawaan `serena-agent` (teramati pada rilis *development* `2.1.1.dev0` yang dipasang langsung dari cabang `main` GitHub `oraios/serena`), metode `_find_all_astro_files()` di dalam `solidlsp/language_servers/astro_language_server.py` ditulis sebagai berikut:

```python
def _find_all_astro_files(self) -> list[str]:
    astro_files = []
    repo = pathlib.Path(self.repo_path)
    for astro_file in repo.rglob("*.astro"):
        try:
            relative = str(astro_file.relative_to(repo))
            if "node_modules" not in relative and not relative.startswith("."):
                astro_files.append(relative)
        except Exception as exc:
            log.debug("Error processing astro file %s: %s", astro_file, exc)
    return astro_files
```

Ada tiga penyebab mengapa fungsi ini gagal:

1. **`rglob` tidak membedakan file dan direktori:** Di Python, `pathlib.Path.rglob("*.astro")` mengembalikan semua entri sistem file yang namanya berakhiran `.astro`, termasuk direktori.
2. **Direktori *cache* `.astro/` milik Astro:** Setiap kali Anda menjalankan `astro dev` atau `astro build`, Astro membuat direktori `.astro/` berisi *type definitions* dan metadata konten (`types.d.ts`, `content.d.ts`, `settings.json`).
3. **Filter pengecualian hanya memeriksa titik di *root*:** Kondisi `not relative.startswith(".")` hanya mengecualikan `.astro/` jika berada tepat di direktori *root* proyek. Ketika Astro berada di dalam sub-direktori (misalnya `frontend-astro/.astro` atau `apps/web/.astro`), path relatifnya tidak diawali tanda titik sehingga lolos filter dan dianggap sebagai *source file* `.astro`.

### 2. Inkonsistensi Internal di Kelas `AstroLanguageServer`

Menariknya, kelas `AstroLanguageServer` sebenarnya sudah mendefinisikan metode `is_ignored_dirname()` yang secara eksplisit menyertakan `".astro"` sebagai direktori yang harus diabaikan:

```python
@override
def is_ignored_dirname(self, dirname: str) -> bool:
    return super().is_ignored_dirname(dirname) or dirname in [
        "dist",
        "build",
        "coverage",
        ".astro",
    ]
```

Namun, `_find_all_astro_files()` melakukan *traversal* manual menggunakan `rglob()` tanpa memanggil `is_ignored_dirname()` maupun mengecek apakah entri tersebut benar-benar sebuah file.

### 3. Mengapa Tidak Selalu Muncul di Mesin Lain?

*Bug* ini bergantung pada **kondisi struktur direktori proyek** dan **versi paket**:

- Jika proyek Astro di mesin lain belum pernah menjalankan `astro dev` atau `astro build`, folder *cache* `.astro/` belum terbentuk sehingga *startup* berjalan mulus.
- Jika proyek Astro diletakkan langsung di *root* repositori (bukan di sub-folder *monorepo*), `.astro` berada di level *root* sehingga tertangkap oleh `relative.startswith(".")`.
- Perilaku antara rilis *development* (`2.1.1.dev0` dari `git+https://github.com/oraios/serena`) dan rilis stabil tertentu dapat berbeda tergantung implementasi pemindaian filenya.

---

## Evaluasi Alternatif Solusi

Sebelum menerapkan perbaikan, berikut perbandingan beberapa pendekatan yang dapat diambil:

| Pendekatan | Kelebihan | Kekurangan | Rekomendasi |
| :--- | :--- | :--- | :--- |
| **Menambahkan cek `is_file()` di `_find_all_astro_files()`** | Tepat sasaran, mengabaikan semua direktori `*.astro`, tanpa mengubah alur lain. | Perlu diterapkan ulang setelah `uv tool upgrade serena-agent`. | **Ya (Utama)** |
| **Menghapus atau me-rename folder `.astro/`** | Tidak mengubah kode paket Serena. | Folder `.astro/` otomatis dibuat ulang setiap kali `astro dev` / `astro build` dijalankan. | Tidak |
| **Menambahkan `ignored_paths` di `.serena/project.yml`** | Menggunakan konfigurasi resmi proyek. | `_find_all_astro_files()` memakai `rglob` mentah yang tidak membaca `ignored_paths`. | Tidak |
| **Menghapus `astro` dari `language_servers` di `.serena/project.yml`** | Server langsung menyala tanpa *patch* kode. | Kehilangan seluruh fitur LSP dan navigasi simbolik untuk file `.astro`. | Hanya *workaround* darurat |
| **Melaporkan *bug* ke repositori *upstream* `oraios/serena`** | Perbaikan permanen di rilis mendatang. | Membutuhkan waktu hingga PR digabungkan dan dirilis. | **Ya (Pelengkap)** |

---

## Langkah Perbaikan & Verifikasi

### 1. Terapkan Patch `is_file()` pada `astro_language_server.py`

Cari lokasi file `astro_language_server.py` di dalam *environment* `uv` Anda menggunakan interpreter Python milik biner `serena`:

```bash
SERENA_PY="$(head -n 1 "$(which serena)" | sed 's/^#!//')"
"$SERENA_PY" -c "import solidlsp.language_servers.astro_language_server as m; print(m.__file__)"
```

Buka file yang ditampilkan tersebut, lalu tambahkan pemeriksaan `if not astro_file.is_file(): continue` di dalam metode `_find_all_astro_files()`:

```diff
     def _find_all_astro_files(self) -> list[str]:
         astro_files = []
         repo = pathlib.Path(self.repo_path)
         for astro_file in repo.rglob("*.astro"):
             try:
+                if not astro_file.is_file():
+                    continue
                 relative = str(astro_file.relative_to(repo))
                 if "node_modules" not in relative and not relative.startswith("."):
                     astro_files.append(relative)
             except Exception as exc:
                 log.debug("Error processing astro file %s: %s", astro_file, exc)
         return astro_files
```

### 2. Verifikasi Startup Server & Endpoint MCP

Jalankan ulang perintah *server* MCP Serena:

```bash
serena start-mcp-server \
  --transport streamable-http \
  --host 127.0.0.1 \
  --port 8001 \
  --project /path/absolut/ke/proyek
```

Pastikan log terminal menampilkan bahwa inisialisasi *language server* selesai tanpa galat:

```text
INFO ... serena.lsp.lsp_backend:stop:336 - Language server initialization completed in 6.062 seconds
INFO ... uvicorn.error:_log_started_message:234 - Uvicorn running on http://127.0.0.1:8001
```

Selanjutnya, verifikasi *endpoint* HTTP lokal dari terminal lain:

```bash
curl -i http://127.0.0.1:8001/mcp
```

Respons **`HTTP/1.1 406 Not Acceptable`** dengan pesan JSON-RPC `"Not Acceptable: Client must accept text/event-stream"` menandakan *endpoint* Streamable HTTP aktif dan seluruh *language server* (termasuk Astro LSP dan *companion* TypeScript server) berjalan normal.

---

## Menjaga Persistensi Patch Setelah `uv tool upgrade`

> [!WARNING] Patch Hilang Saat Pembaruan Paket
> Karena perubahan ini memodifikasi berkas di dalam direktori `site-packages` milik `uv`, menjalankan `uv tool upgrade serena-agent` atau `uv tool install --force` akan menimpa ulang paket dan menghapus *patch*.

Untuk memudahkan penerapan ulang (*re-apply*) secara otomatis setiap kali Anda memperbarui Serena, simpan skrip berikut (misalnya sebagai `~/bin/patch-serena-astro.sh` atau `scripts/patch-serena-astro.sh`):

```bash
#!/usr/bin/env bash
set -euo pipefail

SERENA_BIN="$(command -v serena || true)"
if [[ -z "$SERENA_BIN" ]]; then
  echo "Binary 'serena' tidak ditemukan di PATH." >&2
  exit 1
fi

SERENA_PY="$(head -n 1 "$SERENA_BIN" | sed 's/^#!//')"
TARGET="$("$SERENA_PY" -c 'import solidlsp.language_servers.astro_language_server as m; print(m.__file__)')"

if [[ ! -f "$TARGET" ]]; then
  echo "File target tidak ditemukan: $TARGET" >&2
  exit 1
fi

"$SERENA_PY" - "$TARGET" <<'PY'
import pathlib
import sys

target = pathlib.Path(sys.argv[1])
content = target.read_text(encoding="utf-8")

old = '''        for astro_file in repo.rglob("*.astro"):
            try:
                relative = str(astro_file.relative_to(repo))'''

new = '''        for astro_file in repo.rglob("*.astro"):
            try:
                if not astro_file.is_file():
                    continue
                relative = str(astro_file.relative_to(repo))'''

if new in content:
    print("Patch sudah diterapkan sebelumnya.")
elif old in content:
    target.write_text(content.replace(old, new, 1), encoding="utf-8")
    print(f"Patch berhasil diterapkan ke: {target}")
else:
    print("Pola kode tidak cocok; versi Serena mungkin sudah berubah. Periksa file secara manual.", file=sys.stderr)
    sys.exit(2)
PY
```

Beri izin eksekusi pada skrip tersebut:

```bash
chmod +x scripts/patch-serena-astro.sh
./scripts/patch-serena-astro.sh
```

---

## Workaround Cepat & Template Laporan Upstream

### Workaround Tanpa Mengubah Kode (Jika Tidak Butuh LSP Astro)

Apabila Anda bekerja pada *monorepo* (misalnya *backend* Go/Laravel + *frontend* Astro) dan hanya membutuhkan analisis simbolik pada sisi *backend* tanpa menyentuh file `.astro`, Anda dapat menonaktifkan Astro LSP sementara di `.serena/project.yml`:

```yaml
language_servers:
  - php
  - typescript
  # Hapus atau beri komentar pada baris 'astro' sementara waktu
```

### Template Laporan Bug untuk Upstream (`oraios/serena`)

Jika Anda ingin melaporkan masalah ini ke repositori resmi [oraios/serena](https://github.com/oraios/serena/issues) agar diperbaiki secara permanen di sisi *upstream*, Anda dapat menggunakan templat berikut:

````markdown
### Summary
Serena's Astro language server fails to start when the project contains a directory whose name ends with `.astro` (such as Astro's generated `.astro/` cache directory inside a subdirectory). `_find_all_astro_files()` uses `Path.rglob("*.astro")`, which matches both files and directories, and then attempts to open the directory as a text file, raising `IsADirectoryError` and aborting Astro LSP initialization.

### Environment
- Serena: 2.1.1.dev0 (installed via `uv tool install --from git+https://github.com/oraios/serena serena-agent`)
- Language servers: `astro`, `typescript`

### Steps to Reproduce
1. Create an Astro project inside a subdirectory (e.g., `frontend-astro/`) and run `astro dev` or `astro build` so `frontend-astro/.astro/` is generated.
2. Configure `language_servers` in `.serena/project.yml` to include `astro`.
3. Run `serena start-mcp-server --transport streamable-http --project /absolute/path/to/project`.

### Expected Behavior
Astro LSP initializes cleanly while skipping directories such as `.astro/`.

### Actual Behavior
Startup fails with:
`AstroCompanionPreparationError: Failed to open 1 Astro file(s) on companion TypeScript server: frontend-astro/.astro`
followed by `LanguageServerManagerInitialisationError`.

### Root Cause & Suggested Fix
In `solidlsp/language_servers/astro_language_server.py`, `_find_all_astro_files()` iterates over `repo.rglob("*.astro")` without checking `astro_file.is_file()` or consulting `is_ignored_dirname()` (which already lists `".astro"`).

Adding an `is_file()` guard resolves the issue:
```python
for astro_file in repo.rglob("*.astro"):
    try:
        if not astro_file.is_file():
            continue
        relative = str(astro_file.relative_to(repo))
        if "node_modules" not in relative and not relative.startswith("."):
            astro_files.append(relative)
    except Exception as exc:
        log.debug("Error processing astro file %s: %s", astro_file, exc)
```
````

Dengan *patch* `is_file()` ini, Serena MCP Server kembali dapat mengindeks komponen `.astro` maupun *companion* TypeScript server secara penuh, sehingga alur [menghubungkan AI Web ke codebase lokal via Serena MCP](/id/blog/menghubungkan-gemini-web-ke-codebase-lokal-serena-mcp/) maupun agen CLI seperti OpenCode berjalan lancar tanpa hambatan saat *startup*.
