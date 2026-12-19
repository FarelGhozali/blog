---
title: "Memperbaiki Serena MCP Rusak Setelah Upgrade Fedora 44 ke 45 (Python 3.14 → 3.15)"
seoTitle: "Perbaiki Serena MCP Pasca Upgrade Fedora 44→45"
description: "Post-mortem teknis kerusakan Serena MCP setelah upgrade Fedora 44 ke 45: analisis PEP 405 pyvenv.cfg, mismatch site-packages Python 3.14 vs 3.15, dan solusi pin uv."
pubDate: 2026-12-13
updatedDate: 2026-12-19
lang: "id"
tags: ["mcp", "serena", "fedora", "linux", "python", "uv", "pipx", "debugging"]
draft: false
---

Setelah menjalankan [Serena MCP Server di Fedora Linux untuk menghubungkan AI Web ke codebase lokal](/id/blog/menghubungkan-gemini-web-ke-codebase-lokal-serena-mcp/), seluruh alur kerja *agentic coding* berjalan mulus—hingga tiba saatnya melakukan pembaruan besar sistem operasi (*major distro upgrade*) dari **Fedora 44 ke Fedora 45**. Begitu mesin selesai *reboot* dan perintah `serena start-mcp-server` kembali dijalankan, server gagal total dengan `ModuleNotFoundError: No module named 'serena'`, sementara `uv tool list` melaporkan metadata lingkungan *tool* rusak.

Masalah ini bukan *bug* pada kode Serena maupun kerusakan paket `uv`, melainkan konsekuensi arsitektural dari bagaimana **PEP 405 virtual environment** (`pyvenv.cfg`) berinteraksi dengan *symlink* interpreter sistem Linux ketika rilis distribusi baru menaikkan versi *minor* Python dari **3.14 ke 3.15**. Artikel ini membedah kronologi forensik insiden secara lengkap, membongkar akar masalah dari level sistem berkas dan inisialisasi CPython, menyajikan langkah pemulihan terverifikasi, serta merumuskan prosedur audit otomatis agar infrastruktur lokal tidak berubah menjadi *snowflake system* yang rapuh.

---

## Ringkasan Eksekutif & Konteks Insiden

Serena (`serena-agent`) dipasang sebagai **uv tool**, yakni sebuah *virtual environment* (`venv`) terisolasi di direktori `~/.local/share/uv/tools/serena-agent/` dengan *entry point* yang ditautkan ke `~/.local/bin/serena`. Saat pertama kali dipasang di Fedora 44, `uv` membangun *venv* tersebut menggunakan interpreter sistem **Python 3.14**, tetapi biner `bin/python` di dalam *venv* tidak disalin—melainkan dibuat sebagai *symbolic link* menuju `/usr/bin/python3`.

Ketika Fedora 44 diperbarui ke Fedora 45:

1. Paket Python sistem ditingkatkan dari **3.14 ke 3.15** (`python3-3.15.2-1.fc45`).
2. *Symlink* sistem `/usr/bin/python3` otomatis dialihkan ke `python3.15`, dan biner `/usr/bin/python3.14` dihapus dari sistem.
3. Tanpa mengubah satu pun berkas di dalam `~/.local/share/uv/tools/serena-agent/`, interpreter *venv* Serena diam-diam ikut berpindah ke **CPython 3.15.2**, sementara seluruh pustaka Serena tetap tersimpan di `lib/python3.14/site-packages/`—direktori yang tidak pernah dibaca oleh Python 3.15.

> [!IMPORTANT] Mengapa Solusinya Bukan Reinstall di Python 3.15?
> Paket `serena-agent` (baik rilis stabil PyPI maupun cabang `main` *upstream*) menetapkan batas versi `Requires-Python: <3.15,>=3.11`. Memaksa instalasi di atas Python 3.15 akan ditolak oleh *dependency resolver* `uv` atau memicu kegagalan kompilasi/ABI pada ekstensi native. Perbaikan yang tepat adalah menyediakan **Python 3.14 paralel** di Fedora 45 dan membangun ulang *venv* Serena dengan versi tersebut dipin secara eksplisit.

---

## Kronologi Forensik Insiden (2026-12-13)

Seluruh waktu di bawah dicatat pada **2026-12-13** dalam zona waktu **WIB (UTC+7)** dan ditelusuri langsung dari log sistem (`/var/log/dnf.log`, `/var/log/dnf5.log`, basis data `rpm`, `~/.zsh_history`, serta metadata `stat` berkas).

### 1. Garis Waktu Kejadian

| Waktu (WIB) | Peristiwa Teknis | Sumber Bukti Forensik |
| :--- | :--- | :--- |
| **11:16:33** | `dnf-3 system-upgrade upgrade` dieksekusi, memulai migrasi sistem Fedora 44 ke 45. | `/var/log/dnf.log` |
| **11:17:12** | Paket identitas rilis `fedora-release-identity-workstation-45` terpasang. | `rpm` `INSTALLTIME` |
| **11:21:33** | Paket `python3-3.15.2-1.fc45` terpasang; `/usr/bin/python3` berpindah ke `python3.15`. | `rpm` `INSTALLTIME` |
| **Setelah 11:21** | `/usr/bin/python3.14` dihapus. *Venv* Serena kini mengeksekusi CPython 3.15.2, namun seluruh paketnya tertinggal di `lib/python3.14/site-packages/`. | Analisis struktur *venv* |
| **18:12:39** | Eksekusi `serena start-mcp-server --transport streamable-http --host 127.0.0.1 --port 8001 --project .../palimpsest` gagal saat *startup*. | `~/.zsh_history` |
| **18:13:30** | Sesi CLI `opencode` dibuka untuk mengisolasi dan mendiagnosis penyebab kegagalan. | `~/.zsh_history` |
| **18:14:00** | Diagnosa awal: `command -v serena` berhasil menemukan biner, tetapi `serena --help` langsung melempar `ModuleNotFoundError`. | Transkrip sesi diagnostik |
| **18:15 – 18:26** | Audit `pyvenv.cfg`, inspeksi `sysconfig.get_paths()['purelib']`, verifikasi `uv tool list`, pengecekan batas `Requires-Python` (lokal, PyPI, *upstream*), dan cek ketersediaan paket `python3.14` di repo DNF. | Transkrip sesi diagnostik |
| **18:26:37 – 18:26:39** | `sudo dnf install python3.14` memasang `python3.14-libs`, `python3.14` (`3.14.10-2.fc45`), dan `python3.14-tkinter`. | `/var/log/dnf5.log`, `rpm` |
| **18:27:09** | *Venv* Serena dibangun ulang dengan `--python 3.14`; `pyvenv.cfg` terkonfirmasi pada `version_info = 3.14.10`. | `stat` `pyvenv.cfg` |
| **18:27:10** | *Entry point* `~/.local/bin/serena`, `serena-agent`, dan `serena-hooks` dibuat ulang. | `stat` *symlink* |
| **18:27:20** | Perintah `serena start-mcp-server ...` kembali dijalankan dan berhasil menginisialisasi server MCP. | `~/.zsh_history` |
| **19:42:38** | Sesi penggunaan `serena start-mcp-server` berikutnya berjalan normal tanpa kendala. | `~/.zsh_history` |

### 2. Urutan Investigasi Sistematis

Proses *debugging* dilakukan dengan mengeliminasi hipotesis dari lapisan terluar (shell `PATH`) hingga ke lapisan resolusi modul Python:

1. **Verifikasi `PATH` Shell:** Menjalankan `command -v serena` mengembalikan `/home/username/.local/bin/serena`. Hipotesis *binary* hilang atau `PATH` rusak gugur untuk konteks shell interaktif.
2. **Isolasi Error Eksekusi:** Menjalankan `serena --help` memunculkan `ModuleNotFoundError: No module named 'serena'`. Titik investigasi bergeser dari pencarian biner ke lingkungan interpreter Python.
3. **Inspeksi Struktur Venv:** Pemeriksaan direktori `~/.local/share/uv/tools/serena-agent/` memperlihatkan `bin/python` adalah *symlink* menuju `/usr/bin/python3`, berkas `pyvenv.cfg` mencatat `version_info = 3.14.10`, dan pustaka terpasang berada di `lib/python3.14/`.
4. **Konfirmasi Path Pencarian Interpreter:** Mengeksekusi `~/.local/share/uv/tools/serena-agent/bin/python --version` menghasilkan `Python 3.15.2`, dan modul `sysconfig` melaporkan `purelib` berada di `lib/python3.15/site-packages`. Ketidakcocokan (*mismatch*) terkonfirmasi.
5. **Audit Metadata `uv`:** Menjalankan `uv tool list` gagal dengan pesan `Failed find package 'serena-agent' in tool environment`, menandakan manajemen metadata internal `uv` ikut terputus akibat perubahan *path* `site-packages`.
6. **Verifikasi Kompatibilitas Versi Python:** Metadata `Requires-Python` di `dist-info` lokal, rilis terbaru PyPI (`2.1.0`), dan repositori *upstream* (`pyproject.toml`) semuanya membatasi versi di `<3.15,>=3.11`.
7. **Pengecekan Repositori DNF & Keputusan Arsitektural:** Repositori Fedora 45 menyediakan paket paralel `python3.14` (`3.14.10-2.fc45`), sehingga keputusan final adalah melakukan *pinning* eksplisit ke Python 3.14 alih-alih memaksakan Python 3.15.

### 3. Konteks Historis Pola Upgrade

Pemeriksaan lebih lanjut pada `/var/log/dnf.log` menunjukkan bahwa mesin ini juga menjalankan `system-upgrade` pada **2026-08-13** dan **2026-08-22**. Pola pembaruan distribusi secara berkala ini membuktikan bahwa setiap *virtual environment* Python yang tertaut langsung ke `/usr/bin/python3` memiliki titik kegagalan struktural yang pasti berulang setiap kali Fedora menaikkan versi *minor* Python bawaannya.

---

## Profil Lingkungan & Artefak Diagnostik

Tabel berikut merangkum kondisi perangkat lunak pada saat insiden berlangsung:

| Komponen Sistem | Nilai / Versi Terverifikasi |
| :--- | :--- |
| **Distribusi OS** | Fedora Linux 45 (Workstation Edition) |
| **Python Default Sistem** | `3.15.2` (`/usr/bin/python3 -> python3.15`) |
| **Python 3.14 Paralel (DNF)** | `python3.14 3.14.10-2.fc45` (tersedia di repositori resmi Fedora 45) |
| **Manajer Paket / Tool** | `uv 0.13.13`, `pipx 1.19.3` |
| **Paket Serena Terpasang** | `serena-agent 2.1.1.dev0` (komit Git `ea2578f`) |
| **Direktori Venv Tool** | `~/.local/share/uv/tools/serena-agent/` |
| **Rantai Symlink Interpreter** | `bin/python -> /usr/bin/python3`, `bin/python3 -> python`, `bin/python3.14 -> python` |

### Perbandingan `pyvenv.cfg` Sebelum dan Sesudah Pemulihan

Menariknya, isi berkas `~/.local/share/uv/tools/serena-agent/pyvenv.cfg` **sebelum** pemulihan:

```ini
home = /usr/bin
implementation = CPython
uv = 0.13.13
version_info = 3.14.10
include-system-site-packages = false
```

Terlihat **identik byte-per-byte** dengan isi `pyvenv.cfg` **sesudah** pemulihan:

```ini
home = /usr/bin
implementation = CPython
uv = 0.13.13
version_info = 3.14.10
include-system-site-packages = false
```

Fakta bahwa berkas konfigurasi `pyvenv.cfg` tampak tidak berubah sementara perilaku runtime rusak total merupakan kunci untuk memahami mekanisme internal PEP 405 di CPython.

---

## Gejala di Lapangan & Mengapa Muncul Dua Manifestasi Error

### 1. Manifestasi di Shell Interaktif (`ModuleNotFoundError`)

Pada sesi terminal interaktif di mana `~/.local/bin` sudah terdaftar di `$PATH`, perintah `serena` ditemukan tetapi langsung gagal pada baris keempat skrip *entry point* saat mengimpor paket inti:

```text
$ command -v serena
/home/username/.local/bin/serena

$ serena --help
Traceback (most recent call last):
  File "/home/username/.local/bin/serena", line 4, in <module>
    from serena.cli import top_level
ModuleNotFoundError: No module named 'serena'
```

### 2. Kegagalan Manajemen Tool pada `uv`

Ketika diperiksa melalui manajer *tool* `uv`, metadata paket dianggap hilang dari lingkungan terisolasi:

```text
$ uv tool list
Failed find package `serena-agent` in tool environment
```

### 3. Mengapa Klien MCP / Editor Terkadang Melaporkan `command not found`?

Dalam skenario nyata, gejala yang muncul tidak selalu seragam. Bergantung pada cara proses dipanggil, kerusakan yang sama dapat bermanifestasi dalam dua bentuk berbeda:

1. **`ModuleNotFoundError` (Konteks Shell Interaktif):** *Symlink* `~/.local/bin/serena` berhasil ditemukan dan dieksekusi oleh kernel melalui *shebang* `#!/home/username/.local/share/uv/tools/serena-agent/bin/python`, lalu gagal saat CPython 3.15 mencoba mengeksekusi pernyataan `import serena`.
2. **`command not found` / `ENOENT` (Konteks Klien MCP, GUI Editor, atau Daemon):** Banyak klien MCP desktop maupun layanan latar belakang dijalankan dengan variabel lingkungan `$PATH` minimal (sering kali hanya `/usr/local/bin:/usr/bin:/bin` tanpa `~/.local/bin`), atau mewarisi *cache* proses lama sebelum upgrade. Jika `~/.local/bin` tidak berada di `$PATH` proses pemanggil, sistem operasi menolak eksekusi dengan `command not found` bahkan sebelum menyentuh interpreter Python.

Oleh karena itu, jangan pernah berhenti pada pesan permukaan `command not found`; selalu verifikasi jalur biner dengan `command -v`, *shebang* baris pertama skrip, serta target aktual dari *symlink* `bin/python`.

### 4. Artefak Bukti Ketidakcocokan Direktori

Tiga perintah inspeksi berikut membuktikan secara langsung mengapa CPython gagal menemukan modul yang sebenarnya masih ada di disk:

```text
$ ls -d ~/.local/share/uv/tools/serena-agent/lib/python*/
/home/username/.local/share/uv/tools/serena-agent/lib/python3.14/

$ ~/.local/share/uv/tools/serena-agent/bin/python --version
Python 3.15.2

$ ~/.local/share/uv/tools/serena-agent/bin/python -c "import sysconfig; print(sysconfig.get_paths()['purelib'])"
/home/username/.local/share/uv/tools/serena-agent/lib/python3.15/site-packages
```

---

## Analisis First Principles: Mekanisme PEP 405, Symlink, dan `sysconfig`

Jika dibongkar hingga ke cara kerja CPython saat proses *startup* (sebagaimana didefinisikan dalam **PEP 405 — Python Virtual Environments**), kegagalan ini terjadi karena interaksi tiga mekanisme berikut:

```mermaid
flowchart TD
    A["1. Instalasi Awal di Fedora 44<br/>uv tool install serena-agent"] --> B["Venv Dibangun dengan CPython 3.14<br/>- pyvenv.cfg: home = /usr/bin, version_info = 3.14.10<br/>- Paket & wheel cp314 di lib/python3.14/site-packages/<br/>- bin/python adalah symlink -> /usr/bin/python3"]
    B --> C["2. Upgrade Distro Fedora 44 -> 45<br/>dnf-3 system-upgrade upgrade"]
    C --> D["Pergantian Interpreter Sistem<br/>- Paket python3-3.15.2-1.fc45 terpasang<br/>- /usr/bin/python3 diarahkan ke /usr/bin/python3.15<br/>- /usr/bin/python3.14 dihapus dari sistem"]
    D --> E["3. Eksekusi serena Pasca-Upgrade<br/>Shebang memanggil venv/bin/python"]
    E --> F["CPython 3.15.2 Membaca pyvenv.cfg<br/>- Menetapkan sys.prefix ke direktori venv<br/>- Mengabaikan nilai version_info di pyvenv.cfg<br/>- Menghitung purelib dari sys.version_info (3.15)"]
    F --> G["Path Mismatch & Kegagalan Total<br/>- Mencari di lib/python3.15/site-packages/ (tidak ada)<br/>- Melempar ModuleNotFoundError: No module named 'serena'<br/>- uv tool list gagal membaca dist-info"]
```

1. **Symlink Indirection (`home = /usr/bin`):** Secara default, `uv tool` (serta `python -m venv` dan `pipx`) tidak menyalin biner CPython maupun pustaka bersama `libpython3.14.so` ke dalam direktori *venv*. Sebaliknya, `bin/python` hanyalah *symbolic link* menuju `/usr/bin/python3`. Ketika `dnf` memperbarui paket `python3`, *symlink* di dalam *venv* secara transitif ikut menunjuk ke biner CPython versi baru.
2. **Peran Sebenarnya `pyvenv.cfg` Saat Startup CPython:** Saat biner CPython dijalankan melalui *symlink* `.../serena-agent/bin/python`, fungsi inisialisasi path CPython (`Modules/getpath.py`) mendeteksi keberadaan `pyvenv.cfg` satu tingkat di atas direktori `bin/`, lalu menetapkan `sys.prefix` dan `sys.exec_prefix` ke direktori akar *venv*. Namun, nilai `version_info = 3.14.10` di dalam `pyvenv.cfg` **hanya bersifat metadata informatif untuk perkakas eksternal**—CPython tidak pernah memakainya untuk menentukan lokasi pustaka.
3. **Konstruksi `sys.path` Berbasis Nomor Minor Terkompilasi:** Modul `site` dan `sysconfig` menyusun jalur `purelib` dan `platlib` menggunakan konstanta `sys.version_info.major` dan `sys.version_info.minor` yang tertanam di dalam biner interpreter yang sedang berjalan (`lib/python3.15/site-packages`). Karena *virtual environment* Python mengandung nomor versi *minor* di dalam struktur direktorinya, *venv* **tidak pernah portabel lintas versi minor**—terlebih lagi untuk pustaka yang memuat ekstensi C terkompilasi dengan *tag* ABI spesifik seperti `cpython-314-x86_64-linux-gnu.so`.
4. **Dampak Berantai pada `uv tool list`:** Saat `uv` memindai direktori `~/.local/share/uv/tools/serena-agent/`, `uv` menanyakan jalur `site-packages` ke interpreter aktif (`bin/python`, yang kini menjawab `3.15`), tidak menemukan direktori metadata `serena_agent-*.dist-info` di sana, dan melaporkan lingkungan *tool* dalam kondisi korup.

---

## Mengapa Tidak Bisa Reinstall di Python 3.15?

Langkah pertama yang sering dicoba pengguna saat menghadapi *venv* rusak setelah *upgrade* OS adalah menghapus dan memasang ulang paket di atas Python sistem terbaru. Untuk `serena-agent`, pendekatan ini **secara eksplisit dilarang oleh spesifikasi paketnya**.

Hasil verifikasi lintas sumber pada saat insiden menunjukkan batas atas versi Python yang ketat:

| Sumber Verifikasi | Versi Paket | Spesifikasi `Requires-Python` |
| :--- | :--- | :--- |
| **Metadata Lokal (`dist-info`)** | `2.1.1.dev0` (komit `ea2578f`) | `<3.15,>=3.11` |
| **Rilis Stabil PyPI** | `2.1.0` | `<3.15,>=3.11` |
| **Upstream `main` (`pyproject.toml`)** | `HEAD 1d7a44126997` (2026-12-11) | `>=3.11, <3.15` |

Metadata `dist-info` lokal juga hanya mencantumkan *trove classifiers* hingga Python 3.14:

```text
Name: serena-agent
Version: 2.1.1.dev0
Requires-Python: <3.15,>=3.11
Classifier: Programming Language :: Python :: 3.11
Classifier: Programming Language :: Python :: 3.12
Classifier: Programming Language :: Python :: 3.13
Classifier: Programming Language :: Python :: 3.14
```

Menjalankan `uv tool install --python 3.15 serena-agent` akan langsung ditolak oleh *dependency resolver* `uv`. Sementara itu, memaksanya menggunakan flag `--ignore-requires-python` sangat berisiko memicu kegagalan kompilasi maupun *segmentation fault* pada ketergantungan native (seperti `pydantic-core`, `tree-sitter`, atau *binding* ekstensi C lainnya) yang belum menyediakan *prebuilt wheel* `cp315` atau belum diuji terhadap perubahan C-API pada CPython 3.15.

---

## Langkah Pemulihan Terverifikasi

Strategi pemulihan yang bersih dan deterministik adalah menyediakan biner **Python 3.14 paralel** melalui manajer paket resmi Fedora 45, lalu membangun ulang *venv* `serena-agent` dengan melakukan *pinning* eksplisit ke versi Python tersebut.

### Langkah 1 — Pasang Paket Paralel Python 3.14 di Fedora 45

Fedora menyediakan paket *interpreter* Python versi sebelumnya secara paralel tanpa mengganggu `/usr/bin/python3` milik sistem:

```bash
sudo dnf install python3.14
```

Pada Fedora 45, perintah ini memasang paket `python3.14.x86_64` (`3.14.10-2.fc45` dari repositori `updates`) beserta `python3.14-libs` dan `python3.14-tkinter`, sehingga biner `/usr/bin/python3.14` kembali tersedia di sistem sementara `/usr/bin/python3` tetap menunjuk ke `3.15.2`.

### Langkah 2 — Bangun Ulang Venv Serena dengan `--python 3.14`

Gunakan flag `--force` untuk menimpa *venv* yang rusak secara bersih dan `--python 3.14` untuk mengunci interpreter target:

**Opsi A — Mempertahankan komit Git pengembangan spesifik (digunakan pada mesin ini):**

```bash
uv tool install --force --python 3.14 \
  "git+https://github.com/oraios/serena@ea2578fd3a9e4c6e4ecd6ecabca5b303a5621950"
```

**Opsi B — Memasang rilis stabil terbaru dari PyPI:**

```bash
uv tool install --force --python 3.14 serena-agent
```

> [!WARNING] Aturan Penting Instalasi Tool `uv`
> - **Selalu sertakan `--python 3.14` secara eksplisit:** Tanpa argumen ini, `uv` dapat memilih Python default sistem (`3.15.2`) dan menggagalkan resolusi dependensi.
> - **Jangan gunakan `uvx serena-agent` untuk instalasi permanen:** `uvx` menjalankan paket di dalam direktori *cache* sementara (*ephemeral*) dan tidak membuat *entry point* permanen di `~/.local/bin/serena`. Untuk server MCP yang dipanggil berulang kali oleh CLI atau *tunnel*, instalasi permanen via `uv tool install` jauh lebih cepat dan dapat diprediksi.

> [!NOTE] Pengingat untuk Pengguna Proyek Astro (`IsADirectoryError`)
> Karena `uv tool install --force` membangun ulang direktori `site-packages` dari nol, setiap *patch* lokal di dalam paket `solidlsp`—seperti perbaikan `astro_file.is_file()` untuk [mengatasi error Astro LSP saat menjalankan Serena MCP Server](/id/blog/mengatasi-error-astro-lsp-serena-mcp/)—akan ikut tertimpa. Jalankan kembali skrip `patch-serena-astro.sh` setelah langkah ini apabila Anda menggunakan Serena pada repositori Astro.

### Langkah 3 — Verifikasi Binary, Symlink, dan Metadata Tool

Pastikan seluruh lapisan *entry point*, metadata `uv`, dan versi interpreter telah kembali sinkron:

```bash
serena --version
uv tool list
~/.local/share/uv/tools/serena-agent/bin/python --version
readlink -f ~/.local/share/uv/tools/serena-agent/bin/python
```

Keluaran yang valid pada mesin setelah pemulihan:

```text
$ serena --version
Serena 2.1.1.dev0

$ uv tool list
serena-agent v2.1.1.dev0
- serena
- serena-agent
- serena-hooks

$ ~/.local/share/uv/tools/serena-agent/bin/python --version
Python 3.14.10

$ readlink -f ~/.local/share/uv/tools/serena-agent/bin/python
/usr/bin/python3.14
```

Perhatikan perbedaan krusial pada rantai *symlink* akhir: sebelumnya `bin/python` mengarah ke `/usr/bin/python3` (yang ikut bergeser saat *upgrade* OS), sedangkan setelah *pinning* eksplisit dengan `--python 3.14`, rantai *symlink* mengarah langsung ke `/usr/bin/python3.14`.

---

## Prosedur Pencegahan & Eliminasi "Snowflake System"

Agar pembaruan Fedora berikutnya (misalnya Fedora 45 ke 46) tidak kembali melumpuhkan perkakas CLI Python secara diam-diam, terapkan audit pasca-*upgrade* dan disiplin inventaris berikut.

### 1. Skrip Audit Venv Pasca-`dnf system-upgrade`

Jalankan skrip audit berikut setiap kali selesai melakukan pembaruan besar sistem operasi untuk mendeteksi *venv* yang terputus sebelum Anda mulai bekerja:

```bash
#!/usr/bin/env bash
set -euo pipefail

echo "=== 1. Versi Python Default Sistem ==="
python3 --version

echo ""
echo "=== 2. Audit Integritas Venv uv tool (pyvenv.cfg vs bin/python) ==="
for cfg in ~/.local/share/uv/tools/*/pyvenv.cfg; do
  [ -e "$cfg" ] || continue
  tool_dir="$(dirname "$cfg")"
  tool_name="$(basename "$tool_dir")"
  recorded_ver="$(grep -E '^version_info' "$cfg" | cut -d' ' -f3)"
  actual_ver="$("${tool_dir}/bin/python" --version 2>&1 || echo 'BROKEN_INTERPRETER')"
  target_bin="$(readlink -f "${tool_dir}/bin/python" 2>/dev/null || echo 'DANGLING_SYMLINK')"
  printf "%-20s | cfg: %-10s | actual: %-16s | target: %s\n" \
    "$tool_name" "$recorded_ver" "$actual_ver" "$target_bin"
done

echo ""
echo "=== 3. Kesehatan Daftar Tool uv & pipx ==="
uv tool list || true
pipx list || true
```

Apabila nilai `cfg` (`version_info` di `pyvenv.cfg`) tidak cocok dengan `actual` (`bin/python --version`), atau kolom `target` menunjuk ke `/usr/bin/python3` alih-alih biner versi spesifik (`/usr/bin/python3.14` atau biner terkelola `uv`), bangun ulang *tool* tersebut segera dengan `--force --python <versi>`.

### 2. Lima Prinsip Arsitektural Mencegah Snowflake System

1. **Gunakan Build Python Terkelola `uv` dan Override `/etc/uv/uv.toml` Fedora:** Paket RPM `uv` bawaan Fedora (`sudo dnf install uv`) menyertakan `/etc/uv/uv.toml` dengan `python-preference = "system"` dan `python-downloads = "manual"`. Konfigurasi itulah yang membuat `uv` menautkan *venv* ke `/usr/bin/python3` dan menolak mengunduh build `python-build-standalone` secara otomatis. Untuk memutus ketergantungan dari siklus DNF secara permanen, buat *override* level pengguna di `~/.config/uv/uv.toml`:

   ```toml
   python-preference = "only-managed"
   python-downloads = "automatic"
   ```

   Setelah itu, migrasikan *venv* Serena dari `/usr/bin/python3.14` ke interpreter mandiri di `~/.local/share/uv/python/`:

   ```bash
   uv python install 3.14
   uv tool install --force --python 3.14 --managed-python \
     "git+https://github.com/oraios/serena@ea2578fd3a9e4c6e4ecd6ecabca5b303a5621950"
   ```

   Pastikan `readlink -f ~/.local/share/uv/tools/serena-agent/bin/python` mengarah ke `~/.local/share/uv/python/cpython-3.14.../bin/python3.14`. Dengan begitu, paket paralel `python3.14` dari DNF tidak lagi dibutuhkan dan upgrade Fedora 45 → 46 tidak akan memengaruhi Serena.
2. **Jangan Pernah Mengandalkan "Latest Python" untuk Tool Produksi:** Setiap perkakas yang memiliki batas atas `Requires-Python` wajib dipin ke versi *minor* yang didukung secara eksplisit saat instalasi.
3. **Dokumentasikan Inventaris Tool & Commit Hash:** Simpan daftar *tool*, URL repositori, *commit hash* persis (`ea2578fd...`), serta versi Python *pin*-nya di dalam repositori konfigurasi/dotfiles. Setup yang terdokumentasi dan dapat direproduksi dari nol tidak akan berubah menjadi *snowflake system*.
4. **Bedakan Kegagalan `PATH` dari Kegagalan `sys.path`:** Saat menghadapi galat eksekusi perintah, pisahkan diagnosa antara resolusi lokasi biner (`command not found`) dan resolusi modul interpreter (`ModuleNotFoundError`).
5. **Pertimbangkan Isolasi Kontainer untuk Layanan Jangka Panjang:** Untuk server MCP yang dijalankan secara rutin di *workstation* maupun *home server*, membungkus Serena di dalam kontainer Podman/Docker berbasis *image* `python:3.14-slim` memutus total ketergantungan terhadap perubahan paket Python di sistem operasi *host*.

### 3. Mengapa Dua Mesin Fedora 44 → 45 Bisa Berperilaku Berbeda?

Menariknya, insiden ini tidak selalu terjadi secara seragam pada dua mesin Fedora yang sama-sama di-upgrade dari 44 ke 45. Perbedaan perilaku tersebut ditentukan oleh **sumber biner `uv`** dan **keberadaan cache interpreter terkelola lokal**:

1. **Pada `uv` versi *standalone* (`curl -LsSf https://astral.sh/uv/install.sh | sh`):** Nilai defaultnya adalah `python-preference = "managed"` (tanpa `/etc/uv/uv.toml`). Saat `uv tool install` dijalankan tanpa flag `--python`, `uv` memprioritaskan interpreter terkelola yang **sudah ada di `~/.local/share/uv/python/`** jika cocok dengan `Requires-Python`. Bila sebelumnya mesin tersebut pernah memasang *tool* lain yang mengunduh Python terkelola (misalnya Python 3.12 untuk *tool* lain), Serena otomatis ikut menaut ke `~/.local/share/uv/python/cpython-3.12...` dan **tetap aman saat upgrade Fedora 44 → 45**.
2. **Pada mesin tanpa cache Python terkelola atau memakai `uv` RPM Fedora:** Jika `~/.local/share/uv/python/` masih kosong (atau `/etc/uv/uv.toml` memaksa `python-preference = "system"`), `uv` jatuh ke `/usr/bin/python3` milik Fedora 44 (`3.14`), sehingga langsung mengalami `ModuleNotFoundError` begitu Fedora 45 menggeser `/usr/bin/python3` ke `3.15`.

Mengandalkan perilaku *fallback* bawaan tersebut menimbulkan *config drift* antar mesin. Menetapkan `python-preference = "only-managed"` di `~/.config/uv/uv.toml` memastikan seluruh *workstation* (laptop maupun desktop) memiliki perilaku deterministik yang identik.

### 4. Matriks Tanda Bahaya (*Red Flags*) Diagnostik

| Gejala / Output Terminal | Diagnosis Akar Masalah | Tindakan Korektif |
| :--- | :--- | :--- |
| `ModuleNotFoundError: No module named 'serena'` | Versi *minor* interpreter aktif tidak cocok dengan direktori `lib/pythonX.Y/site-packages/`. | Verifikasi `bin/python --version` dan bangun ulang *venv* dengan `--force --python 3.14`. |
| `Failed find package 'X' in tool environment` | Metadata `.dist-info` tidak ditemukan pada jalur `purelib` interpreter yang baru. | Pasang ulang *tool* dengan `--force --python <versi_didukung>`. |
| `bin/python --version` ≠ `version_info` di `pyvenv.cfg` | *Symlink* *venv* terikat ke `/usr/bin/python3` yang telah naik versi akibat *upgrade* distro. | Pasang paket Python versi lama yang sesuai, lalu lakukan *reinstall* dengan `--python`. |
| `Requires-Python` mengecualikan versi Python aktif | Paket belum mendukung versi Python terbaru di sistem operasi. | Jangan paksa instalasi; gunakan versi Python paralel yang masuk rentang `Requires-Python`. |

---

## Rollback & Referensi Cepat (*Cheat Sheet*)

Apabila pembaruan komit Serena di masa mendatang menimbulkan regresi dan Anda perlu melakukan *rollback* bersih ke rilis stabil PyPI di atas Python 3.14:

```bash
uv tool uninstall serena-agent
uv tool install --python 3.14 serena-agent
```

### Cheat Sheet Diagnostik & Pemulihan Satu Halaman

```bash
# --- 1. DIAGNOSA CEPAT ---
command -v serena
head -n 1 "$(command -v serena)"
cat ~/.local/share/uv/tools/serena-agent/pyvenv.cfg
~/.local/share/uv/tools/serena-agent/bin/python --version
readlink -f ~/.local/share/uv/tools/serena-agent/bin/python
ls -d ~/.local/share/uv/tools/serena-agent/lib/python*/
uv tool list

# --- 2. PEMULIHAN (FEDORA 45) ---
sudo dnf install -y python3.14
uv tool install --force --python 3.14 \
  "git+https://github.com/oraios/serena@ea2578fd3a9e4c6e4ecd6ecabca5b303a5621950"

# --- 3. VERIFIKASI ---
serena --version
uv tool list
~/.local/share/uv/tools/serena-agent/bin/python --version
```

---

## Pertanyaan yang Sering Diajukan (FAQ)

### Mengapa Serena MCP mengalami `ModuleNotFoundError` setelah upgrade Fedora 44 ke Fedora 45?
Fedora 45 memperbarui interpreter sistem `/usr/bin/python3` dari Python 3.14 ke Python 3.15.2 dan menghapus `/usr/bin/python3.14`. Karena `uv tool` membuat *symlink* `bin/python -> /usr/bin/python3`, *virtual environment* Serena diam-diam berjalan menggunakan CPython 3.15 yang mencari paket di `lib/python3.15/site-packages/`, sementara seluruh berkas Serena terpasang di `lib/python3.14/site-packages/`.

### Mengapa nilai `version_info = 3.14.10` di dalam `pyvenv.cfg` tidak mencegah Python 3.15 dipakai?
Sesuai spesifikasi PEP 405, kunci `version_info` di dalam berkas `pyvenv.cfg` hanyalah catatan metadata untuk perkakas eksternal, bukan instruksi pemilihan biner. Saat biner CPython dieksekusi melalui *symlink* `bin/python`, CPython menentukan lokasi `site-packages` berdasarkan nomor versi *minor* yang terkompilasi di dalam biner itu sendiri (`3.15`).

### Bisakah Serena dipasang ulang langsung menggunakan Python 3.15 di Fedora 45?
Tidak. Metadata paket `serena-agent` (baik di PyPI `2.1.0` maupun cabang `main` *upstream*) menetapkan `Requires-Python: <3.15,>=3.11`. Memasang paket paralel `sudo dnf install python3.14` dan membangun ulang *venv* dengan `uv tool install --force --python 3.14` adalah solusi yang didukung tanpa mengorbankan Python 3.15 sebagai default sistem Fedora 45.

### Apakah masalah ini juga memengaruhi `pipx` atau *virtual environment* Python lainnya?
Ya. Setiap *virtual environment* yang dibuat menggunakan `uv tool`, `pipx`, maupun `python -m venv` tanpa flag `--copies` yang tertaut ke `/usr/bin/python3` akan mengalami pemutusan *site-packages* yang identik setiap kali pembaruan distribusi menaikkan versi *minor* Python sistem.

### Lebih baik memakai `sudo dnf install python3.14` atau `uv python install 3.14`?
Untuk pemulihan cepat pasca-upgrade saat `uv` RPM Fedora masih menggunakan kebijakan default `/etc/uv/uv.toml`, `sudo dnf install python3.14` efektif karena langsung menyediakan `/usr/bin/python3.14`. Namun untuk jangka panjang lintas rilis Fedora, **`uv python install 3.14` dengan `python-preference = "only-managed"` di `~/.config/uv/uv.toml` lebih unggul** karena interpreter terisolasi di `~/.local/share/uv/python/` dan tidak lagi terpengaruh penghapusan atau pembaruan paket Python oleh DNF.
