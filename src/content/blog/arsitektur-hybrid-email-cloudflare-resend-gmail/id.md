---
title: "Arsitektur Hybrid Email $0/Bulan: Cloudflare, Resend & Gmail"
seoTitle: "Arsitektur Hybrid Email Gratis: Cloudflare & Resend"
description: "Panduan membangun email custom domain gratis dengan Cloudflare Email Routing, Resend SMTP, dan Gmail tanpa label via gmail.com serta DMARC alignment penuh."
pubDate: 2026-12-20
lang: "id"
tags: ["architecture", "cloudflare", "dns", "email", "gmail", "linux", "networking", "resend", "security"]
series: "Arsitektur Hybrid Email"
seriesOrder: 1
draft: false
---

Menjalankan alamat email pada domain kustom (seperti `contact@farelghozali.dev`) sering kali menghadapkan pengembang pada dua pilihan yang sama-sama tidak efisien: membayar biaya langganan *mail hosting* per pengguna setiap bulan, atau mengelola *mail server* mandiri (Postfix + Dovecot) yang rentan masalah reputasi IP dan beban pemeliharaan tinggi. Padahal, untuk kebutuhan personal, portofolio, maupun proyek *open-source* skala kecil, seluruh fungsionalitas kirim-terima email dengan reputasi pengiriman kelas produksi dapat dirakit dengan biaya operasional **USD 0/bulan**.

Kabar baiknya, pada pengumuman Google tanggal 16 Desember 2026, Gmail mengonfirmasi tetap mempertahankan fitur **"Send mail as"** melalui server SMTP eksternal. Artinya, pola **arsitektur hybrid email** yang memadukan **Cloudflare Email Routing**, **Resend SMTP Relay**, dan **Gmail Personal** tetap valid dan layak digunakan untuk jangka panjang.

Artikel pertama dalam seri **Arsitektur Hybrid Email** ini berfokus pada fase *Day 0–1* (desain *first principles*, spesifikasi DNS, dan *runbook* implementasi langkah demi langkah hingga verifikasi *end-to-end*). Untuk fase operasional *Day 2*—meliputi audit protokol via Linux CLI (`dig`, `openssl`, `swaks`, `curl`), strategi alias anti-spam, *threat modeling*, DNSSEC, matriks 15 skenario *troubleshooting*, hingga *exit strategy*—dibahas secara mendalam pada [Bagian 2](/id/blog/audit-cli-hardening-operasional-hybrid-email/).

---

## Arsitektur & Prinsip Dasar (*First Principles*)

Arsitektur email sering disalahpahami sebagai satu sistem monolitik. Jika dibongkar hingga ke akar, infrastruktur email modern sebenarnya terdiri atas empat fungsi independen yang dapat dipisahkan ke penyedia layanan berbeda:

1. **Alamat Email (*Email Address*):** Pengenal logis berbasis standar **RFC 5322** (`local-part@domain`). Alamat `contact@farelghozali.dev` hanyalah identitas publik dan *routing pointer*, bukan kotak penyimpanan fisik di sebuah server.
2. **Kotak Surat (*Mailbox / Storage*):** Lapisan persistensi fisik penyimpanan pesan (IMAP/POP3/MIME *blobs*) sekaligus antarmuka pengguna (*Mail User Agent* / MUA). Arsitektur ini **tidak mengoperasikan server mailbox mandiri**—Gmail personal (`<email-pribadi>@gmail.com`) berperan sebagai *storage layer* dan antarmuka tunggal.
3. **Alias / Forwarder (*Inbound MTA*):** *Mail Transfer Agent* perantara yang menerima email masuk, memvalidasi autentikasi pengirim asli, menulis ulang amplop transmisi, lalu meneruskannya ke kotak surat tujuan tanpa menyimpan pesan di disk (*stateless*). Peran ini dipegang oleh **Cloudflare Email Routing**.
4. **SMTP Relay (*Outbound MTA*):** Server pengirim terautentikasi yang menerima email keluar dari MUA (Gmail), membubuhkan tanda tangan kriptografis DKIM, menetapkan *Return-Path* yang valid, dan mengirimkannya ke MTA penerima di internet. Peran ini dijalankan oleh **Resend**.

### Alur Transmisi Inbound & Outbound

Pemisahan jalur masuk (*inbound*) dan keluar (*outbound*) membuat masing-masing komponen bekerja pada spesialisasinya tanpa saling membebani:

```mermaid
flowchart TD
    subgraph Inbound["Jalur Inbound (Email Masuk)"]
        EXT["Pengirim Eksternal"]
        CFMX["MX: farelghozali.dev<br/>Cloudflare Email Routing"]
        CFPROC["Validasi SPF/DMARC Asli<br/>SRS Envelope Rewrite + Header ARC"]
        GMX["Google MX<br/>aspmx.l.google.com (Port 25 TLS)"]
        GMAIL_IN["Gmail Mailbox<br/>email-pribadi@gmail.com"]
        LABEL["Filter & Label Otomatis<br/>Domain/Contact -> Inbox"]

        EXT -->|"SMTP Handshake (Port 25)"| CFMX
        CFMX --> CFPROC
        CFPROC -->|"Forward via TLS"| GMX
        GMX --> GMAIL_IN
        GMAIL_IN --> LABEL
    end

    subgraph Outbound["Jalur Outbound (Email Keluar)"]
        GMAIL_UI["Gmail Web / Mobile UI<br/>From: contact@farelghozali.dev"]
        GMAIL_SMTP["Gmail SMTP Client<br/>Auth: resend + API Key"]
        RESEND["Resend SMTP Relay<br/>smtp.resend.com"]
        SIGN["Validasi API Key<br/>Injeksi DKIM d=farelghozali.dev<br/>Envelope: bounces@rsend.farelghozali.dev"]
        DEST["MTA Penerima<br/>Outlook / Google Workspace / iCloud"]
        INBOX_CLEAN["Inbox Penerima Bersih<br/>DMARC PASS, Tanpa 'via gmail.com'"]

        GMAIL_UI -->|"Compose / Reply"| GMAIL_SMTP
        GMAIL_SMTP -->|"Port 465 SSL / 587 STARTTLS"| RESEND
        RESEND --> SIGN
        SIGN -->|"Evaluasi SPF + DKIM + DMARC"| DEST
        DEST --> INBOX_CLEAN
    end
```

### Matriks Komponen & Kuota Operasional

Sebelum menerapkan konfigurasi, pahami batas kuota gratis (*Free Tier*) dan batas kepercayaan (*trust boundary*) dari setiap komponen per Desember 2026:

| Komponen | Peran Fungsional | Batasan Kuota (Per Des 2026) | Kredensial / Trust Boundary |
| :--- | :--- | :--- | :--- |
| **Registrar** | Registrasi TLD `.dev`, otoritas *nameserver*, dan *DNSSEC DS record*. | Berbayar tahunan standar TLD domain. | Autentikasi Registrar, Passkey/TOTP. |
| **Cloudflare** | DNS Autoritatif L4/L7 dan *Inbound Email Routing MTA*. | Gratis, *inbound* tak terbatas, maks 200 *destination addresses*, 25 MiB/pesan. | API Tokens, Zero Trust, 2FA Cloudflare. |
| **Resend** | *Outbound Authenticated SMTP Relay* & Transactional API. | Free Tier: 3.000 email/bulan, maks 100 email/hari, 3 domain, log 30 hari. | Resend Restricted Sending API Key. |
| **Gmail** | *Storage Mailbox*, Web UI, *Spam Filter*, IMAP/SMTP Gateway. | Free Consumer: 15 GB (berbagi dengan Drive & Photos). | Akun Google, App Passwords / UI Session. |

### Mekanisme Protokol & Standar Internet

Empat detail protokol berikut menjelaskan mengapa arsitektur ini bisa menembus *inbox* secara bersih tanpa terdeteksi sebagai *spoofing*:

* **Envelope vs. Header (RFC 5321 vs. RFC 5322):** Standar **RFC 5321 (SMTP)** mendefinisikan amplop transmisi (`MAIL FROM` dan `RCPT TO`) yang dipakai antar-MTA untuk *routing* dan penanganan *bounce*. Sementara itu, **RFC 5322 (IMF)** mendefinisikan *header* pesan (`From:`, `To:`, `Subject:`) yang terlihat oleh pengguna di antarmuka Gmail.
* **Sender Rewriting Scheme (SRS) & ARC (RFC 8617):** Saat Cloudflare meneruskan email masuk ke Gmail, pengecekan **SPF (RFC 7208)** terhadap pengirim asli akan gagal apabila `MAIL FROM` dibiarkan apa adanya—karena IP server Cloudflare tidak terdaftar pada SPF pengirim asli. Cloudflare menyelesaikan ini dengan menulis ulang amplop menjadi format SRS (`SRS0=xxxx=yy=pengirim.com=user@email.cloudflare.net`) agar SPF lolos terhadap server Cloudflare, sekaligus menambahkan rantai tanda tangan kriptografis **ARC (*Authenticated Received Chain*, RFC 8617)** agar Google MX tahu pesan asli telah lolos autentikasi sebelum diteruskan.
* **Mengapa Label `"via gmail.com"` Hilang:** Label peringatan `"via gmail.com"` muncul ketika Gmail mengirim email atas nama domain kustom menggunakan server SMTP internal Google (`smtp.gmail.com`), yang menyebabkan ketidakcocokan antara domain amplop (`gmail.com`) dan *header* `From:` (`farelghozali.dev`). Dengan merutekan jalur *outbound* melalui `smtp.resend.com`, tanda tangan **DKIM (RFC 6376)** diterbitkan langsung atas nama `farelghozali.dev` dan `Return-Path` berada di `rsend.farelghozali.dev`, menghasilkan **DMARC Alignment (RFC 7489)** yang valid.
* **DNS Only (Awan Abu-abu) vs. Proxied (Awan Oranye):** Proxy Cloudflare bekerja secara eksklusif pada protokol HTTP/HTTPS (Port 80/443). Lalu lintas SMTP berjalan di Port 25, 465 (*Implicit TLS*), dan 587 (*STARTTLS*). Mengaktifkan *proxy* oranye pada *record* MX atau *host* email akan memutus koneksi soket SMTP secara total.

> [!IMPORTANT] Wajib DNS Only (Grey Cloud)
> Seluruh *record* DNS yang berkaitan dengan email (`MX`, `TXT`, maupun delegasi `CNAME` untuk Resend) **wajib berstatus DNS Only (Grey Cloud)** di dashboard Cloudflare.

---

## Prasyarat & Audit DNS Awal

### Pencegahan Ketergantungan Melingkar (*Circular Dependency*)

Kesalahan desain paling fatal pada *custom domain email* adalah mengunci akses infrastruktur pada domain yang sedang dikelola. Jika DNS atau *routing* bermasalah, email pemulihan (*password reset* atau kode OTP) tidak akan pernah sampai.

> [!WARNING] Aturan Akun Inti Anti-Lockout
> Akun **Registrar Domain**, **Cloudflare**, **Resend**, serta layanan finansial/perbankan **wajib didaftarkan menggunakan alamat Gmail personal *native*** (`<email-pribadi>@gmail.com`), bukan `@farelghozali.dev`. Aktifkan Passkey atau TOTP berbasis aplikasi *authenticator* terisolasi dan jangan bergantung pada pemulihan email ke domain sendiri.

### Persiapan Perkakas CLI & Script Audit DNS

Sebelum menyentuh tabel DNS, siapkan perkakas diagnostik jaringan di terminal Linux. Pada Fedora Workstation/Silverblue:

```bash
sudo dnf install -y bind-utils openssl curl swaks
```

*(Pengguna Debian/Ubuntu dapat memasang paket ekuivalen `dnsutils openssl curl swaks` via `apt`.)*

Selanjutnya, jalankan skrip Bash berikut untuk memetakan seluruh *record* DNS yang sudah terpasang sebelum melakukan migrasi:

```bash
#!/usr/bin/env bash
set -euo pipefail

TARGET_DOMAIN="farelghozali.dev"
RESOLVER="1.1.1.1"

echo "=== AUDIT DNS RECORD: ${TARGET_DOMAIN} ==="
echo -e "\n[1] NS Records:"
dig @"${RESOLVER}" "${TARGET_DOMAIN}" NS +short

echo -e "\n[2] Root MX Records:"
dig @"${RESOLVER}" "${TARGET_DOMAIN}" MX +short

echo -e "\n[3] Root TXT Records (SPF, Verifikasi):"
dig @"${RESOLVER}" "${TARGET_DOMAIN}" TXT +short

echo -e "\n[4] DMARC Record (_dmarc.${TARGET_DOMAIN}):"
dig @"${RESOLVER}" "_dmarc.${TARGET_DOMAIN}" TXT +short

echo -e "\n[5] Resend Subdomain CNAME Delegation (rsend & send):"
dig @"${RESOLVER}" "rsend.${TARGET_DOMAIN}" CNAME +short
dig @"${RESOLVER}" "send.${TARGET_DOMAIN}" CNAME +short

echo -e "\n[6] Resend Subdomain Resolved SPF & MX (rsend.${TARGET_DOMAIN}):"
dig @"${RESOLVER}" "rsend.${TARGET_DOMAIN}" TXT +short
dig @"${RESOLVER}" "rsend.${TARGET_DOMAIN}" MX +short

echo -e "\n[7] Audit DKIM Selector Umum:"
for selector in zmail zoho resend default google k1; do
    res=$(dig @"${RESOLVER}" "${selector}._domainkey.${TARGET_DOMAIN}" TXT +short)
    if [[ -n "${res}" ]]; then
        echo "FOUND [${selector}]: ${res}"
    else
        echo "NOT FOUND [${selector}]"
    fi
done
echo -e "\n=== AUDIT SELESAI ==="
```

### Pembersihan Record Warisan Penyedia Email Lama

Jika domain Anda sebelumnya pernah terhubung ke layanan email pihak ketiga (sebagai studi kasus, migrasi dari **Zoho Mail**), bersihkan seluruh *record* email lama tanpa menyentuh *record* web hosting:

| Tipe Record | Nama Host / Subdomain | Target / Nilai Warisan | Status Aksi |
| :--- | :--- | :--- | :--- |
| **MX** | `@` (root) | `mx.zoho.com`, `mx2.zoho.com`, `mx3.zoho.com` (atau MX lama lainnya) | **Hapus Total** |
| **TXT** | `@` (root) | *Record* berisi `v=spf1 include:zoho.com ~all` | **Hapus Total** |
| **TXT** | `@` (root) | Token verifikasi domain lama (mis. `zoho-verification=...`) | **Hapus Total** |
| **TXT** | `zmail._domainkey` | Kunci publik DKIM lama (`v=DKIM1; k=rsa; p=...`) | **Hapus Total** |
| **CNAME** | `email`, `mail` | *Subdomain* webmail penyedia lama (mis. `css.zoho.com`) | **Hapus Total** |
| **CNAME / A** | `@`, `www` | *Record* situs web (mis. GitHub Pages / Cloudflare Pages) | **JANGAN DIUBAH** |

> [!CAUTION] Dampak Teknis Dual MX & Dual SPF
> Membiarkan *record* MX lama berdampingan dengan Cloudflare akan memicu ***split-brain delivery***—email masuk terlempar secara acak antar penyedia berdasarkan prioritas dan latensi. Sementara itu, keberadaan lebih dari satu *record* `v=spf1` pada *root* `@` melanggar **RFC 7208 Bagian 3.2**, memaksa MTA penerima menghasilkan status **`PermError`** yang langsung menggugurkan legitimasi email Anda.

---

## Matriks & Spesifikasi DNS Lengkap

Tabel berikut berfungsi sebagai **cetak biru target akhir** (*cross-check reference*) untuk seluruh *record* DNS email di Cloudflare—bukan daftar yang semuanya harus diketik manual sejak awal. Setiap baris dilengkapi sumber pemasangannya sesuai urutan fase di bagian *runbook*:

| Tipe | Nama | Target / Nilai | Prioritas | TTL | Cara Pemasangan |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **MX** | `@` | `route1.mx.cloudflare.net` | 63 | Auto | Otomatis (Fase A — Cloudflare) |
| **MX** | `@` | `route2.mx.cloudflare.net` | 91 | Auto | Otomatis (Fase A — Cloudflare) |
| **MX** | `@` | `route3.mx.cloudflare.net` | 38 | Auto | Otomatis (Fase A — Cloudflare) |
| **TXT** | `@` | `v=spf1 include:_spf.mx.cloudflare.net ~all` | - | Auto | Otomatis (Fase A — Cloudflare) |
| **CNAME** | `rsend` | `rsend-apne1.forge.rmta.net` *(delegasi Return-Path & SPF region ap-northeast-1)* | - | Auto | Auto configure Resend / Manual (Fase B) |
| **CNAME** | `send` | `send.forge.rmta.net` *(delegasi SPF tambahan Resend)* | - | Auto | Auto configure Resend / Manual (Fase B) |
| **TXT** | `resend._domainkey` | `p=<nilai-kunci-publik-rsa-dari-dashboard-resend>` | - | Auto | Auto configure Resend / Manual (Fase B) |
| **TXT** | `_dmarc` | `v=DMARC1; p=none; adkim=r; aspf=r; rua=mailto:dmarc@farelghozali.dev; fo=1;` | - | Auto | Manual (Fase C) |

> [!NOTE] Mengapa Resend Menggunakan Delegasi CNAME `*.forge.rmta.net`?
> Saat memilih **Auto configure** Cloudflare di dashboard Resend, Resend mendelegasikan subdomain `rsend` dan `send` melalui `CNAME` ke `*.forge.rmta.net` (alih-alih menanamkan `MX`/`TXT` statis langsung ke `amazonses.com`). Pola delegasi ini memungkinkan Resend memperbarui infrastruktur SPF/MX di balik layar secara otomatis tanpa mengharuskan Anda mengedit DNS Cloudflare secara manual. Selalu sesuaikan nilai target `CNAME` dan kunci publik `DKIM` persis dengan yang ditampilkan dashboard Resend Anda.

### Isolasi Subdomain & DMARC Alignment

Desain pemisahan *subdomain* `rsend.farelghozali.dev` menyelesaikan dua batasan protokol sekaligus:

* **Batas Keras 10 DNS Lookup (RFC 7208):** Evaluasi SPF memiliki batas maksimal 10 pencarian DNS rekursif (`include`, `a`, `mx`, `ptr`, `exists`). Menggabungkan SPF *inbound* Cloudflare dan *outbound relay* di *root* `@` berisiko menabrak batas tersebut jika kelak Anda menambahkan layanan pihak ketiga lain. Dengan mengisolasi *Return-Path* di `rsend`, *record* MX dan SPF pada *root* `@` tetap murni milik Cloudflare.
* **Relaxed Alignment (RFC 7489):** Mode perataan rileks (`adkim=r` dan `aspf=r`) mengizinkan domain organisasional *root* (`farelghozali.dev` pada *header* `From:`) cocok secara legal dengan *subdomain* `rsend.farelghozali.dev` pada *Return-Path*, sehingga evaluasi DMARC menghasilkan status akhir **PASS**.

### Strategi Rollout Kebijakan DMARC Bertahap

Jangan langsung memasang `p=reject` pada hari pertama sebelum memverifikasi seluruh jalur pengiriman legal. Terapkan eskalasi kebijakan secara bertahap:

```mermaid
flowchart LR
    S1["Tahap 1: Monitoring<br/>p=none; pct=100;"] -->|"Evaluasi laporan XML rua<br/>selama 14-30 hari"| S2["Tahap 2: Karantina<br/>p=quarantine; pct=100;"]
    S2 -->|"Cek False Positive<br/>di folder Spam"| S3["Tahap 3: Penolakan Penuh<br/>p=reject; pct=100;"]
```

| Parameter | Tahap 1 (Monitoring Awal) | Tahap 2 (Karantina) | Tahap 3 (Penolakan Penuh) |
| :--- | :--- | :--- | :--- |
| **Policy (`p=`)** | `p=none;` | `p=quarantine;` | `p=reject;` |
| **Alignment (`adkim=`, `aspf=`)** | `adkim=r; aspf=r;` | `adkim=r; aspf=r;` | `adkim=r; aspf=r;` |
| **Persentase (`pct=`)** | `pct=100;` | `pct=100;` | `pct=100;` |
| **Pelaporan RUA** | `rua=mailto:dmarc@farelghozali.dev;` | `rua=mailto:dmarc@farelghozali.dev;` | `rua=mailto:dmarc@farelghozali.dev;` |
| **Opsi Forensik** | `fo=1;` | `fo=1;` | `fo=1;` |

> [!WARNING] Jangan Gunakan Strict SPF Alignment (`aspf=s;`)
> Jangan pernah mengubah `aspf=r;` menjadi mode ketat (`aspf=s;`) selama *Return-Path* berada pada *subdomain* `rsend.farelghozali.dev` sementara *header* `From:` menggunakan *root* `farelghozali.dev`. Mode *strict* menuntut kesamaan string FQDN 100% dan akan menyebabkan DMARC SPF *alignment* gagal total.

---

## Runbook Implementasi Langkah demi Langkah

Setelah *record* email lama dibersihkan, eksekusi lima fase berikut secara berurutan.

### Fase A: Konfigurasi Cloudflare Email Routing

1. Buka [Cloudflare Dashboard](https://dash.cloudflare.com) -> pilih domain `farelghozali.dev` -> masuk ke menu **Email Service** -> **Email Routing**.
2. Klik tombol **Destination addresses** di pojok kanan atas -> klik **Add destination address**.
3. Masukkan alamat Gmail personal Anda (`<email-pribadi>@gmail.com`), lalu buka *inbox* Gmail dan klik tautan verifikasi dari Cloudflare hingga status di dashboard berubah menjadi **Verified**.
4. Masuk ke tab **Routing rules** -> klik **Enable Email Routing**. Izinkan Cloudflare menyuntikkan 3 *record* MX (`route1`, `route2`, `route3`) dan 1 *record* TXT SPF pada *root* `@` secara otomatis.
5. Klik **+ Create routing rule** lalu isi konfigurasi berikut:
   * **Email pattern:** ketik `contact` di kolom kiri dan pastikan *dropdown* domain terpilih `farelghozali.dev` (membentuk `contact@farelghozali.dev`).
   * **Action:** pilih **Send to an email**. *(Sebagai referensi, Cloudflare menyediakan tiga opsi: **Send to an email** untuk meneruskan ke alamat tujuan terverifikasi, **Send to a Worker** untuk pemrosesan kustom di Cloudflare Worker, dan **Drop** untuk membuang pesan secara langsung di tepi jaringan.)*
   * **Destination:** pilih alamat Gmail personal yang telah terverifikasi.
6. Klik **Save** dan pastikan *toggle* Status menyala. Aturan *Catch-all* dapat dibiarkan **Disabled** apabila Anda hanya ingin menerima alamat yang didefinisikan secara eksplisit.
7. Lakukan uji awal dengan mengirim email dari akun pihak ketiga (bukan dari Gmail tujuan sendiri) ke `contact@farelghozali.dev`, lalu pantau tab **Activity log** di Cloudflare untuk memastikan status tercatat **Forwarded/Delivered**.

### Fase B: Setup Outbound Relay di Resend

1. Masuk ke dashboard [Resend](https://resend.com) -> menu **Domains** -> klik **Add Domain**.
2. Masukkan `farelghozali.dev` dan pilih *region* terdekat—untuk latensi optimal dari Indonesia, gunakan **`ap-northeast-1` (Tokyo)**.
3. Pada panel **DNS Records**, pastikan *toggle* **Enable Sending** dalam posisi **ON**, dan **Enable receiving** tetap **OFF** (karena jalur masuk sudah ditangani Cloudflare Email Routing). Resend akan menghasilkan tiga *record*:
   * **DKIM (`TXT`):** Name `resend._domainkey`, Content `p=<kunci-publik-rsa-resend>`, TTL `Auto`.
   * **SPF (`CNAME`):** Name `rsend`, Content `rsend-apne1.forge.rmta.net`, **DNS Only**, TTL `Auto`.
   * **SPF (`CNAME`):** Name `send`, Content `send.forge.rmta.net`, **DNS Only**, TTL `Auto`.
4. Klik tombol **Auto configure** (ikon Cloudflare) di pojok kanan atas panel DNS Records Resend lalu otorisasi agar ketiga *record* disuntikkan otomatis dengan status **DNS Only (Grey Cloud)**.
   * *Fallback manual:* Jika memasukkan *record* secara manual di Cloudflare DNS, tulis nama singkatnya saja (`rsend`, `send`, dan `resend._domainkey`) tanpa mengulang nama domain penuh agar tidak memicu *double-domain bug* (misalnya `rsend.farelghozali.dev.farelghozali.dev`), serta pastikan statusnya **DNS Only**.
5. Tunggu hingga seluruh indikator verifikasi DKIM dan SPF di Resend berubah hijau (**Verified**).
6. Buka menu **API keys** -> klik **+ Create API key** lalu terapkan prinsip *Least Privilege*:
   * **Name:** `Gmail-SMTP-Relay`
   * **Permission:** pilih **Sending access** (jangan gunakan *Full access*, karena *Full access* memberi hak admin penuh atas domain, *webhook*, dan API key lain jika token bocor).
   * **Domain:** pilih `farelghozali.dev` agar kredensial hanya berlaku untuk domain ini. *(Pastikan domain sudah berstatus Verified agar muncul di dropdown; jika awalnya memakai All domains, ruang lingkup dapat dibatasi kembali lewat menu `...` -> **Edit API key** tanpa mengganti token.)*
7. Klik **Add**, lalu segera simpan token API key (`re_...`) di *password manager* karena nilainya hanya ditampilkan satu kali.

### Fase C: Pemasangan DMARC di Cloudflare

1. Buka Cloudflare DNS -> klik **Add record**.
2. Isi `Type: TXT`, `Name: _dmarc`, `TTL: Auto`, dan `Content`:

```text
v=DMARC1; p=none; adkim=r; aspf=r; rua=mailto:dmarc@farelghozali.dev; fo=1;
```

3. Simpan *record* tersebut dan pastikan hanya ada **satu** *record* TXT pada *host* `_dmarc`.
4. Karena *Catch-all* dinonaktifkan, buat satu *routing rule* tambahan di **Email Routing -> Routing rules** agar laporan agregat XML DMARC (`rua`) tidak memantul (*bounce*):
   * **Email pattern:** `dmarc` (`dmarc@farelghozali.dev`)
   * **Action:** `Send to an email`
   * **Destination:** `<email-pribadi>@gmail.com`

> [!TIP] Menghindari Penumpukan Laporan XML DMARC di Inbox
> Buat filter Gmail untuk `to:dmarc@farelghozali.dev` dengan aksi *Skip the Inbox (Archive it)* dan label `Domain/DMARC` (struktur lengkapnya dibahas di [Bagian 2](/id/blog/audit-cli-hardening-operasional-hybrid-email/)). Alternatif lain tanpa membebani Gmail adalah mengaktifkan fitur gratis **Cloudflare DMARC Management** langsung di dashboard Cloudflare.

### Fase D: Integrasi Gmail "Send Mail As"

1. Buka [Gmail](https://mail.google.com) melalui browser desktop -> klik ikon **Settings (Gerigi)** -> **See all settings** -> tab **Accounts and Import**.
2. Pada bagian **Send mail as**, klik **Add another email address**.
3. Pada jendela *pop-up* yang muncul, isi:
   * **Name:** nama tampilan pengirim (mis. `Farel Ghozali`).
   * **Email address:** `contact@farelghozali.dev`.
   * **Treat as an alias:** **wajib dicentang**. Ini memberi tahu Gmail bahwa identitas tersebut adalah bagian integral dari kotak surat yang sama, bukan akun eksternal terpisah.
   * Klik **Next Step**.
4. Masukkan kredensial SMTP Resend:
   * **SMTP Server:** `smtp.resend.com`
   * **Port:** `465` dengan **Secured connection using SSL** *(alternatif: Port `587` dengan **TLS**)*.
   * **Username:** tulis literal `resend` (bukan alamat email Anda).
   * **Password:** tempel Resend API Key (`re_...`) dari Fase B.
   * Klik **Add Account**.
5. Google akan mengirimkan email verifikasi (*Gmail Confirmation - Send Mail as contact@farelghozali.dev*). Karena Cloudflare Email Routing sudah aktif, pesan tersebut langsung masuk ke Inbox Gmail personal Anda. Buka emailnya, klik tautan verifikasi, lalu tekan tombol **Confirm**. *(Kolom kode numerik pada jendela modal hanya berfungsi sebagai fallback jika tautan konfirmasi gagal dibuka.)*
6. Muat ulang halaman **Settings -> Accounts and Import**, lalu pada bagian **When replying to a message**, wajib pilih:
   * **Reply from the same address the message was sent to** (bukan *Always reply from default address*).

> [!IMPORTANT] Mengapa Opsi "Reply from the same address" Bersifat Krusial?
> Karena satu *mailbox* Gmail menampung dua identitas berbeda (`@gmail.com` dan `contact@farelghozali.dev`), pengaturan ini memerintahkan Gmail membaca *header* `To:` / `Delivered-To:` pada email masuk lalu otomatis mencocokkan *header* `From:` dan rute SMTP saat Anda menekan **Reply**:
> * **Jalur Otomatis:** Balasan atas email ke `contact@farelghozali.dev` otomatis melewati `smtp.resend.com` (DKIM & DMARC valid), sedangkan email ke alamat pribadi tetap melewati server Gmail *native*.
> * **Risiko Mode Default:** Jika dibiarkan pada *Always reply from default address*, satu klik balasan tanpa mengganti *dropdown* secara manual akan langsung membocorkan alamat Gmail pribadi (yang dipakai untuk akun kritis Registrar/Cloudflare) ke pihak eksternal sekaligus mem-*bypass* relay Resend.

### Fase E: Verifikasi End-to-End

1. Kirim email uji dari akun eksternal yang sepenuhnya terpisah (misalnya ProtonMail atau Outlook—jangan mengirim ke diri sendiri dari akun Gmail yang sama karena mekanisme deduplikasi *Message-ID* Gmail akan menyembunyikannya dari Inbox) menuju `contact@farelghozali.dev`.
2. Buka email tersebut di Gmail personal Anda, lalu klik **Reply**.
3. Pastikan baris pengirim (`From:`) otomatis terisi `contact@farelghozali.dev`, tulis pesan singkat, lalu kirim.
4. Periksa *inbox* akun eksternal penerima: pastikan pesan masuk ke **Inbox** (bukan Spam) dan **tidak menampilkan label `"via gmail.com"`**.

---

## Master Checklist Deployment (Day 0–1)

Gunakan daftar periksa berikut sebelum dan sesudah mengeksekusi implementasi:

### Pre-Flight (Sebelum Eksekusi)
- [ ] Domain aktif di Cloudflare DNS dengan *nameserver* autoritatif.
- [ ] Perkakas CLI (`bind-utils`/`dnsutils`, `openssl`, `curl`, `swaks`) terpasang di terminal Linux.
- [ ] Seluruh *record* email warisan (MX, SPF TXT, verifikasi lama, DKIM selector lama) telah dihapus bersih.
- [ ] *Record* DNS untuk situs web (`@`, `www`) dipastikan utuh dan tidak tersentuh.
- [ ] Akun Registrar, Cloudflare, dan Resend dipastikan terdaftar dengan Gmail personal *native*.

### Go-Live Execution
- [ ] *Destination address* Gmail personal terverifikasi hijau di Cloudflare Email Routing.
- [ ] Email Routing diaktifkan; 3 *record* MX Cloudflare dan 1 SPF TXT terpasang otomatis di *root* `@`.
- [ ] *Routing rule* `contact@farelghozali.dev` dan `dmarc@farelghozali.dev` aktif mengarah ke Gmail personal.
- [ ] Domain ditambahkan di Resend (`Enable Sending` ON, `Enable receiving` OFF); *record* `TXT resend._domainkey` serta `CNAME rsend` & `send` berstatus **DNS Only** dan **Verified**.
- [ ] Resend API Key dibuat dengan izin **Sending access** terbatas pada domain target dan disimpan di *password manager*.
- [ ] *Record* DMARC Tahap 1 (`p=none`) terpasang tunggal pada `_dmarc`.
- [ ] Identitas `contact@farelghozali.dev` ditambahkan di Gmail *Send mail as* via `smtp.resend.com` (Port 465 SSL / 587 TLS) dengan **Treat as an alias** tercentang dan tautan konfirmasi disetujui.
- [ ] Pengaturan balasan Gmail diset ke **Reply from the same address the message was sent to**, dan pengujian *end-to-end* dari akun pihak ketiga lolos tanpa label `"via gmail.com"`.

---

Dengan selesainya lima fase di atas, sistem email *custom domain* $0/bulan Anda sudah beroperasi secara fungsional untuk kirim dan terima pesan. Namun, lolos pengujian *antarmuka* belum berarti konfigurasi aman di level protokol dan siap menghadapi skenario produksi jangka panjang. Pada **[Bagian 2](/id/blog/audit-cli-hardening-operasional-hybrid-email/)**, kita membedah inspeksi *socket* TLS dan pengiriman mentah lewat Linux CLI (`dig +trace`, `openssl`, `swaks`, `curl`), arsitektur alias anti-spam + SOP kebocoran data, *threat modeling* & DNSSEC, matriks 15 skenario *troubleshooting*, hingga prosedur *zero-downtime key rotation* dan *exit strategy* migrasi ke *mail hosting* berbayar.
