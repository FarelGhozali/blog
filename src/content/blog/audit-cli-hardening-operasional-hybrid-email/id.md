---
title: "Audit CLI, Hardening & Operasional Hybrid Email"
seoTitle: "Audit CLI, Hardening & Troubleshooting Hybrid Email"
description: "Panduan operasional Day-2 hybrid email: audit DNS/TLS via Linux CLI, strategi alias, threat model, DNSSEC, 15 skenario troubleshooting, dan exit strategy."
pubDate: 2026-12-20
lang: "id"
tags: ["architecture", "cloudflare", "debugging", "dns", "email", "gmail", "linux", "networking", "resend", "security"]
series: "Arsitektur Hybrid Email"
seriesOrder: 2
draft: false
---

Pada [Bagian 1](/id/blog/arsitektur-hybrid-email-cloudflare-resend-gmail/), kita telah merakit arsitektur *hybrid email* $0/bulan menggunakan **Cloudflare Email Routing**, **Resend SMTP Relay**, dan **Gmail Personal** hingga lolos pengiriman dua arah tanpa label `"via gmail.com"`. Namun, keberhasilan uji coba lewat antarmuka web baru menutup fase *Day 0–1*.

Artikel kedua dalam seri **Arsitektur Hybrid Email** ini membahas fase **Day-2 Operations** secara menyeluruh: verifikasi protokol mentah lewat Linux CLI (`dig`, `openssl`, `swaks`, `curl`), arsitektur manajemen alias dan SOP respons insiden kebocoran data, *threat modeling* & DNSSEC, matriks 15 skenario *troubleshooting*, prosedur *zero-downtime key rotation*, *exit strategy* ke *mail hosting* berbayar, hingga pola integrasi *headless contact form* dengan Cloudflare Workers.

---

## Verifikasi Teknis & Inspeksi Protokol (Linux CLI)

Jangan hanya mengandalkan indikator hijau di dashboard web. Inspeksi langsung dari terminal Linux memastikan delegasi DNS global, sertifikat X.509, dan jalur transaksi SMTP bekerja sesuai spesifikasi RFC.

### Query Resolusi DNS Mendalam

Jalankan rangkaian perintah `dig` berikut untuk memverifikasi konsistensi propagasi di *resolver* Cloudflare (`1.1.1.1`) maupun Google (`8.8.8.8`), sekaligus melacak delegasi autoritatif penuh dari *root servers*:

```bash
# Query MX autoritatif ke Cloudflare 1.1.1.1 dan Google 8.8.8.8
dig @1.1.1.1 farelghozali.dev MX +noall +answer
dig @8.8.8.8 farelghozali.dev MX +noall +answer

# Query SPF Record Root
dig @1.1.1.1 farelghozali.dev TXT +noall +answer | grep "v=spf1"

# Query DKIM Selector Resend
dig @1.1.1.1 resend._domainkey.farelghozali.dev TXT +noall +answer

# Query DMARC Policy
dig @1.1.1.1 _dmarc.farelghozali.dev TXT +noall +answer

# Query Delegasi CNAME Subdomain Resend (rsend & send)
dig @1.1.1.1 rsend.farelghozali.dev CNAME +noall +answer
dig @1.1.1.1 send.farelghozali.dev CNAME +noall +answer

# Query Resolved SPF (TXT) & MX melalui CNAME rsend
dig @1.1.1.1 rsend.farelghozali.dev TXT +noall +answer
dig @1.1.1.1 rsend.farelghozali.dev MX +noall +answer

# Tracing delegasi autoritatif penuh dari root servers
dig farelghozali.dev +trace
```

### Handshake Socket & Analisis TLS

Uji konektivitas soket keluar serta validitas rantai sertifikat menuju klaster `smtp.resend.com` pada kedua port standar: **Port 465 (*Implicit TLS*)** yang langsung membungkus koneksi dengan enkripsi sejak *byte* pertama, dan **Port 587 (*STARTTLS*)** yang memulai koneksi teks biasa lalu meningkatkannya ke TLS.

```bash
# Uji Port 465 (Implicit TLS)
openssl s_client -connect smtp.resend.com:465 -crlf -servername smtp.resend.com < /dev/null

# Uji Port 587 (Explicit STARTTLS)
openssl s_client -connect smtp.resend.com:587 -starttls smtp -crlf -servername smtp.resend.com < /dev/null
```

Pastikan keluaran terminal menampilkan validasi rantai sertifikat bersih dan *banner* SMTP 220:

```text
Verify return code: 0 (ok)
220 smtp.resend.com ...
```

### Uji Pengiriman Terisolasi CLI (`swaks` & `curl`)

Untuk menguji lapisan transaksi SMTP maupun HTTPS REST API Resend tanpa meninggalkan kredensial pada `~/.bash_history`, baca API key secara interaktif tanpa *echo* lalu bersihkan variabel sesi segera setelah selesai:

```bash
# Input API Key secara aman tanpa echo
read -rsp "Masukkan Resend API Key: " RESEND_KEY && echo

# 1. Uji Pengiriman Menggunakan SWAKS (SMTP Transaction Layer)
swaks --to check-auth@verifier.port25.com \
      --from contact@farelghozali.dev \
      --server smtp.resend.com \
      --port 587 \
      --auth-user resend \
      --auth-password "${RESEND_KEY}" \
      --tls \
      --header "Subject: SWAKS Diagnostic Test farelghozali.dev" \
      --body "Testing outbound relay compliance."

# 2. Uji Pengiriman Alternatif Menggunakan cURL (HTTPS REST API Layer)
curl -s -X POST "https://api.resend.com/emails" \
     -H "Authorization: Bearer ${RESEND_KEY}" \
     -H "Content-Type: application/json" \
     -d '{
       "from": "contact@farelghozali.dev",
       "to": "test-dmarc@mail-tester.com",
       "subject": "REST API Diagnostic Check",
       "text": "Verifying raw outbound authentication pipeline."
     }' | jq .

# Hapus variabel kunci dari session environment memory
unset RESEND_KEY
```

### Bedah Header Email Mentah (Gmail "Show Original")

Buka hasil pengujian email di Gmail -> klik menu titik tiga di kanan atas pesan -> pilih **Show original** (**Tampilkan yang asli**). Cocokkan *header* autentikasi dengan tabel ekspektasi berikut:

| Header MIME / Field | Nilai Ekspektasi | Interpretasi Kepatuhan Protokol |
| :--- | :--- | :--- |
| `SPF:` | `PASS with IP ...` | Valid terhadap `_spf.mx.cloudflare.net` (*inbound*) atau *pool* pengirim Resend (*outbound*). |
| `DKIM:` | `'PASS' with domain farelghozali.dev` | Tanda tangan kriptografis valid; *header* dan isi pesan tidak termutasi selama transit. |
| `DMARC:` | `'PASS'` | *Header* `From:` selaras dengan domain penandatanganan DKIM dan/atau *Return-Path* SPF. |
| `Return-Path:` | `<bounces@rsend.farelghozali.dev>` | Amplop pengirim terisolasi pada *subdomain* khusus dengan SPF valid. |
| `Authentication-Results:` | `mx.google.com; dkim=pass header.i=@farelghozali.dev ...` | Server penerima memvalidasi penuh integritas email keluar dari Resend. |
| `ARC-Authentication-Results:` | `i=1; mx.google.com; arc=pass ...` | Email *inbound* lolos penerusan Cloudflare (RFC 8617) tanpa merusak status SPF/DKIM pengirim asli. |

---

## Arsitektur Alias, Catch-All & Manajemen Inbox Gmail

Keunggulan terbesar Cloudflare Email Routing adalah kemampuan menerbitkan alias modular secara gratis. Dengan memisahkan alamat per konteks, Anda dapat melacak layanan mana yang membocorkan data dan memutus arus spam di tepi jaringan (*edge*).

### Taksonomi Alias

| Pola Alias | Contoh Penggunaan | Penanganan Target Inbound |
| :--- | :--- | :--- |
| `contact@` | Korespondensi primer publik, CV, dan portofolio GitHub. | Teruskan langsung ke Inbox Utama Gmail. |
| `<layanan>@` | Pendaftaran akun SaaS (mis. `github@`, `digitalocean@`). | Label Gmail otomatis, lewati Inbox (opsional). |
| `nl-<nama>@` | Langganan *newsletter* atau buletin teknis (`nl-tldr@`). | Arsipkan otomatis, tandai sebagai dibaca. |
| `dmarc@` | Penampung laporan agregat XML DMARC (`rua`, RFC 7489). | Label `Domain/DMARC`, lewati Inbox otomatis. |
| *Gmail Pribadi* | **Bank, PayPal, Cloudflare, Registrar, pemulihan kredensial.** | **Tetap gunakan `<email-pribadi>@gmail.com` asli.** |

### Explicit Custom Address vs. Catch-All

Cloudflare mengevaluasi pesan masuk secara deterministik berdasarkan urutan prioritas aturan berikut:

```mermaid
flowchart TD
    IN["Pesan Masuk (RCPT TO)"] --> Q1{"Cocok dengan daftar<br/>Explicit Drop?<br/>(admin@, info@, sales@)"}
    Q1 -->|"YA"| DROP["Tolak di Edge<br/>SMTP 550 Drop"]
    Q1 -->|"TIDAK"| Q2{"Cocok dengan<br/>Explicit Custom Rules?<br/>(contact@, github@, dmarc@)"}
    Q2 -->|"YA"| FWD1["Forward ke Gmail Personal"]
    Q2 -->|"TIDAK"| Q3{"Aturan Catch-All<br/>Diaktifkan?"}
    Q3 -->|"YA"| FWD2["Forward ke Gmail<br/>dengan Filter Khusus"]
    Q3 -->|"TIDAK"| REJECT["Tolak Transmisi<br/>550 Mailbox Unavailable"]
```

> [!NOTE] Kepatuhan RFC 2142 (Alamat Operasional Standar)
> Standar **RFC 2142** (*Mailbox Names for Common Services*) merekomendasikan alamat operasional seperti `postmaster@farelghozali.dev` dan `abuse@farelghozali.dev` tetap aktif dan diteruskan ke administrator agar memenuhi etika infrastruktur email internet global.

### SOP Incident Response: Kebocoran Data Alias

Apabila satu alias spesifik (misalnya `linkedin@farelghozali.dev`) bocor dan mulai dibanjiri spam:

1. Buka [Cloudflare Dashboard](https://dash.cloudflare.com) -> **Email Routing** -> **Routing rules**.
2. Temukan aturan alias yang bocor dan ubah *Action* menjadi **Drop** (atau buat *Custom Address* baru untuk alamat tersebut dengan aksi **Drop** bila sebelumnya memakai *Catch-All*).
3. Masuk ke layanan terkait dan ganti alamat email login dengan alias baru (mis. `in-li-2026@farelghozali.dev`).
4. Pantau **Activity log** di Cloudflare untuk memverifikasi bahwa seluruh email spam ke alamat lama langsung diputus di *edge* sebelum menyentuh kuota Gmail.

### Prosedur Menambah Alamat Email Baru (Contoh: `satu@farelghozali.dev`)

Resend mengotorisasi hak kirim pada level **seluruh domain** (`farelghozali.dev`). Artinya, untuk menambah alamat baru di domain yang sama, Anda **tidak perlu mengubah DNS, menambah domain, atau membuat API key baru di Resend**.

| Kebutuhan Penggunaan | Konfigurasi Resend / DNS | Konfigurasi Cloudflare | Konfigurasi Gmail |
| :--- | :--- | :--- | :--- |
| **Hanya menerima email** (akun SaaS / *newsletter*) | Tidak perlu | Tambah 1 *routing rule* | Tidak perlu |
| **Menerima + mengirim/membalas email** | Tidak perlu | Tambah 1 *routing rule* | Tambah di *Send mail as* (SMTP & API key Resend yang sama) |

Langkah eksekusinya:

1. **Tambahkan Routing Rule di Cloudflare (Wajib):** Buka **Email Service -> Email Routing -> Routing rules -> + Create routing rule**. Masukkan *Email pattern* `satu` (`satu@farelghozali.dev`), *Action* **Send to an email**, *Destination* `<email-pribadi>@gmail.com`, lalu simpan. *(Jika hanya untuk menerima email, proses selesai di sini.)*
2. **Daftarkan di Gmail "Send Mail As" (Opsional untuk Kirim/Balas):** Buka **Settings -> Accounts and Import -> Add another email address**. Isi *Name*, masukkan `satu@farelghozali.dev`, pastikan **Treat as an alias** dicentang, lalu lanjutkan.
3. **Gunakan Kredensial SMTP Resend yang Sama:** Masukkan `smtp.resend.com`, Port `465` (SSL) atau `587` (TLS), Username literal `resend`, dan Password berupa API Key Resend (`re_...`) yang sudah ada.
4. **Konfirmasi Tautan Verifikasi:** Buka email konfirmasi dari Google di Inbox Gmail personal, klik tautannya, lalu tekan **Confirm**. Pengaturan global *Reply from the same address the message was sent to* otomatis berlaku untuk alias baru ini.

> [!TIP] Batas Kuota Gabungan
> Seluruh alias di bawah `@farelghozali.dev` berbagi kuota kirim Resend Free Tier yang sama (**100 email/hari** dan **3.000 email/bulan**). Pisahkan alurnya di inbox menggunakan filter `to:satu@farelghozali.dev`.

### Struktur Label Hierarkis & Sintaks Filter Gmail

Organisasikan arus email domain di Gmail dengan hierarki label terisolasi:

* `Domain/Contact` — filter `to:contact@farelghozali.dev` (atau `deliveredto:contact@farelghozali.dev`)
* `Domain/Services` — filter untuk alias pendaftaran layanan pihak ketiga
* `Domain/DMARC` — filter `to:dmarc@farelghozali.dev` dengan aksi *Skip the Inbox (Archive it)* + *Apply label `Domain/DMARC`*

Selalu gunakan operator *field* eksplisit (`to:` atau `deliveredto:`), jangan teks bebas, agar filter tidak keliru menangkap alamat email yang sekadar disebut di dalam badan pesan.

> [!WARNING] Jangan Aktifkan "Never send it to Spam" pada Filter Wildcard
> **Jangan pernah** mencentang opsi *"Never send it to Spam"* pada filter *wildcard* seperti `to:*@farelghozali.dev` selama kebijakan DMARC masih berstatus `p=none`. Jika pesan *spoofing* atau *phishing* lolos ke domain Anda, aturan tersebut akan memaksa pesan berbahaya melewati *spam engine* Google dan mendarat langsung di Inbox utama.

---

## Keamanan, Hardening & Threat Model

### Matriks Threat Model & Mitigasi

| Skenario Ancaman | Vektor Serangan | Dampak Potensial | Strategi Mitigasi Teknis |
| :--- | :--- | :--- | :--- |
| **Kebocoran Resend API Key** | *Commit* repositori publik atau *log* aplikasi terekspos. | Domain dipakai sebagai *spam relay* global; reputasi domain hancur. | Pakai API key *Sending access* terbatas per domain, pantau *usage log*, rotasi berkala. |
| **Domain Spoofing** | Penyerang memalsukan *header* `From:` domain root. | *Phishing* mengatasnamakan pemilik domain ke klien/pihak ketiga. | Eskalasi DMARC bertahap ke `p=reject; pct=100;` dengan DKIM 2048-bit. |
| **Domain Expiry / Hijacking** | Lupa perpanjangan atau pembajakan akun registrar. | Pengambilalihan penuh DNS, MX, dan identitas email. | Aktifkan *Auto-Renew*, *Registrar Transfer Lock*, dan pengingat *off-domain*. |
| **Circular Lockout** | Email pemulihan registrar/Cloudflare diarahkan ke domain sendiri. | Akses infrastruktur terkunci permanen saat MX rusak. | Kunci seluruh akun inti hanya pada `<email-pribadi>@gmail.com` *native*. |
| **Quota Exhaustion Resend** | Penyalahgunaan API bocor atau *loop* pengiriman. | Kuota habis (HTTP `429`), pengiriman email keluar terhenti total. | Batasi *scope* key, pantau metrik harian, *revoke* instan bila ada lonjakan. |
| **Kebocoran Alamat Pribadi** | Salah setel *Treat as an alias* atau mode *Reply* Gmail. | Alamat Gmail pribadi terekspos ke publik/klien. | Centang *Treat as an alias* dan aktifkan *Reply from the same address*. |
| **Forwarding Loop** | Aturan *forwarding* mengarah balik ke domain sendiri. | *Bouncing* berulang dan pemblokiran sementara oleh Google MX. | Larang *destination address* yang menunjuk kembali ke `@farelghozali.dev`. |
| **Bypass Filter Spam** | Filter Gmail memakai *Never send to spam* secara global. | *Malware*/*phishing* menembus Inbox utama tanpa penyaringan. | Gunakan filter pelabelan selektif tanpa menonaktifkan *spam engine* Google. |

### Prosedur Hardening Tambahan

1. **Aktifkan DNSSEC (*Domain Name System Security Extensions*):**
   * Buka Cloudflare Dashboard -> **DNS -> Settings** -> klik **Enable DNSSEC**.
   * Salin parameter **DS Record** (*Digest*, *Key Tag*, *Algorithm*, *Digest Type*) ke menu pengelolaan DNSSEC di dashboard registrar Anda.
2. **Registrar Transfer Lock & Lifecycle Monitoring:**
   * Pastikan status **Registrar Lock (`ClientTransferProhibited`)** aktif di registrar.
   * Pasang pengingat kalender pada **T-60**, **T-30**, dan **T-7** sebelum tanggal kedaluwarsa domain.
3. **Audit Secret pada Repositori Git:**
   * Pastikan tidak ada API key Resend yang pernah ter-*commit* ke repositori lokal maupun publik. Gunakan `.gitignore` ketat dan pindai riwayat *commit* secara berkala menggunakan `gitleaks` atau `trufflehog`.

> [!CAUTION] Peringatan Keras Migrasi Nameserver saat DNSSEC Aktif
> Jika di masa depan Anda memindahkan *nameserver* dari Cloudflare ke penyedia DNS lain, **DS record di registrar wajib dihapus minimal 24 jam sebelum mengganti Nameserver**. Mengubah NS saat DS record lama masih aktif akan memicu kegagalan validasi kriptografis global (*bogus `NXDOMAIN`*) yang mematikan situs web dan email Anda sekaligus.

---

## Matriks Troubleshooting Lengkap (15 Skenario)

Dalam diagnostik SMTP, bedakan selalu antara **Hard Bounce (kode `5xx`)** yang menandakan penolakan permanen (alamat tidak ada, DMARC gagal, atau *no MX*) dan **Soft Bounce (kode `4xx`)** yang menandakan kendala sementara (antrean penuh, *rate limit*, atau gangguan jaringan).

| No | Gejala Error | Akar Masalah Potensial | Diagnosa Mandiri | Solusi Konkret |
| :---: | :--- | :--- | :--- | :--- |
| **1** | Pengirim eksternal menerima *bounce* `550 No MX records found`. | MX root Cloudflare belum aktif, terhapus, atau berstatus *Proxied*. | `dig farelghozali.dev MX +short` | Pastikan 3 MX Cloudflare (`route1..3`) terpasang dengan status **DNS Only**. |
| **2** | Email *inbound* masuk secara acak atau sering hilang. | Record MX lama (mis. Zoho) masih berdampingan dengan Cloudflare. | `dig farelghozali.dev MX` | Hapus seluruh record MX penyedia lama tanpa sisa. |
| **3** | Pengiriman gagal dengan `SPF PermError: Too many DNS lookups`. | Terdapat lebih dari 1 record `v=spf1` pada root `@` atau lookup > 10. | `dig farelghozali.dev TXT` | Sisakan 1 record SPF tunggal di root: `v=spf1 include:_spf.mx.cloudflare.net ~all`. |
| **4** | Setup SMTP Gmail gagal: `535 Authentication failed`. | API key Resend keliru, izin bukan *Sending*, atau username salah. | Cek detail pesan error di modal Gmail. | Gunakan username literal `resend` dan password berupa API key valid (`re_...`). |
| **5** | Setup SMTP Gmail gagal: *Connection timed out* (Port 465/587). | Port diblokir jaringan atau protokol enkripsi tidak cocok. | Jalankan `openssl s_client` di CLI. | Pastikan Port `465` memakai **SSL**, atau Port `587` memakai **TLS**. |
| **6** | Email konfirmasi Gmail *Send mail as* tidak masuk ke Inbox. | Cloudflare Email Routing belum aktif atau *destination* belum terverifikasi. | Cek **Activity log** Cloudflare Email Routing. | Selesaikan verifikasi *destination address* hingga berstatus hijau. |
| **7** | Email keluar menampilkan label `"via gmail.com"` di sisi penerima. | Gmail mengirim lewat server internal Google, bukan relay Resend. | Periksa header `Received:` di email penerima. | Edit info di Gmail *Accounts and Import* -> arahkan ke `smtp.resend.com`. |
| **8** | Email balasan masuk ke folder Spam penerima. | DKIM/DMARC gagal validasi; `resend._domainkey` belum *resolve*. | `dig resend._domainkey.farelghozali.dev TXT` | Verifikasi kunci publik DKIM terpasang benar dan cek skor di `mail-tester.com`. |
| **9** | Email OTP/verifikasi masuk ke folder Spam Gmail personal. | Reputasi IP pengirim asli rendah menurut filter Google. | Buka email di Spam, periksa banner alasannya. | Tandai *Not Spam* atau buat filter khusus hanya untuk alamat pengirim tepercaya tersebut. |
| **10** | Email OTP tidak pernah diterima (*Dropped* di Cloudflare). | Pengirim asli menerapkan DMARC `p=reject` ketat yang menolak *forwarding*. | Cek status *Dropped* pada **Activity log** Cloudflare. | Untuk layanan kritis semacam ini, gunakan Gmail personal *native* alih-alih alias *forwarder*. |
| **11** | Gagal kirim email: Resend mengembalikan `429 Too Many Requests`. | Batas Free Tier Resend (100/hari atau 3.000/bulan) terlampaui. | Cek *Usage analytics* di dashboard Resend. | Tunggu siklus reset 24 jam atau *upgrade* sementara jika ada lonjakan pengiriman sah. |
| **12** | Saat menekan *Reply*, Gmail memilih alamat pribadi secara otomatis. | Opsi balasan dinamis di Gmail belum diaktifkan. | Buka *Settings -> Accounts and Import*. | Pilih *Reply from the same address the message was sent to*. |
| **13** | Email uji yang dikirim ke diri sendiri tidak muncul di Inbox. | Deduplikasi `Message-ID` Gmail menyembunyikan salinan *self-send*. | Periksa label **Sent Mail** atau **All Mail**. | Uji pengiriman memakai akun pihak ketiga yang sepenuhnya terpisah. |
| **14** | Record DNS Resend terus berstatus *Unverified*. | Terjadi *double-domain bug* saat input manual di Cloudflare. | `dig resend._domainkey.farelghozali.dev.farelghozali.dev TXT` | Ubah nama host menjadi nama pendek (`resend._domainkey`, `rsend`, `send`) saja. |
| **15** | Terjadi *bouncing* berulang (*Forwarding Loop*). | Aturan routing meneruskan pesan balik ke domain yang sama. | Cek header `Received:` berulang pada email *bounce*. | Hapus *destination address* yang merujuk kembali ke `@farelghozali.dev`. |

---

## Operasional Jangka Panjang, Rotasi Key & Exit Strategy

### Jadwal Pemeliharaan Berkala

* **Ad-Hoc:** Rotasi API key Resend segera jika ada indikasi kebocoran kredensial atau anomali volume pada *log*.
* **Bulanan:** Tinjau dashboard Cloudflare Email Routing dan Resend *Usage analytics* untuk memastikan konsumsi jauh di bawah batas 100 email/hari.
* **Kuartalan:** Evaluasi laporan XML pada label `Domain/DMARC`; pastikan tidak ada pengiriman sah yang gagal sebelum menaikkan kebijakan dari `p=none` ke `p=quarantine` lalu `p=reject`.
* **Tahunan:** Audit perpanjangan otomatis domain di registrar, pastikan metode pembayaran masih aktif, dan cek status validasi DNSSEC.

### Prosedur Zero-Downtime API Key Rotation (Resend)

Perbarui kredensial SMTP secara berkala tanpa memutus kemampuan mengirim email sedetik pun:

1. Buka [Resend](https://resend.com) -> **API Keys** -> buat API key baru berizin **Sending access** terbatas pada domain target (mis. `Gmail-SMTP-2027`).
2. Masuk ke Gmail -> **Settings -> Accounts and Import** -> klik **edit info** pada `contact@farelghozali.dev` (dan alias *Send mail as* lainnya).
3. Pada langkah konfigurasi SMTP, ganti isi kolom **Password** dengan API key baru lalu klik **Save Changes**.
4. Kirim satu email uji ke akun eksternal untuk memastikan jalur baru bekerja bersih.
5. Setelah terkonfirmasi sukses, kembali ke dashboard Resend dan klik **Delete / Revoke** pada API key lama.

### Exit Strategy: Migrasi ke Mail Hosting Berbayar Penuh

Salah satu keunggulan arsitektur modular ini adalah rendahnya *vendor lock-in*. Jika kelak skala bisnis menuntut *mailbox* mandiri penuh (misalnya Fastmail, Proton Mail, atau Google Workspace), lakukan migrasi tanpa *downtime*:

1. **T-24 Jam:** Turunkan TTL seluruh record `MX` dan `TXT` terkait email di Cloudflare menjadi **300 detik (5 menit)**.
2. Daftarkan domain di penyedia *mail hosting* baru dan selesaikan verifikasi kepemilikan.
3. Pasang record **DKIM** baru dari penyedia tujuan di Cloudflare DNS.
4. Nonaktifkan **Cloudflare Email Routing**, hapus 3 record MX Cloudflare, dan pasang record MX milik penyedia baru.
5. Perbarui record **SPF TXT** pada root `@` agar menyertakan mekanisme `include` penyedia baru (serta hapus `include:_spf.mx.cloudflare.net`).
6. Pantau aliran email masuk dan keluar selama 24–48 jam.
7. Bersihkan sisa record Resend (`CNAME rsend`, `CNAME send`, `TXT resend._domainkey`), hapus API key di Resend, serta hapus entri *Send mail as* di Gmail personal.
8. Kembalikan nilai TTL DNS Cloudflare ke **Auto**. Seluruh arsip percakapan lama tetap tersimpan utuh di kotak surat Gmail personal Anda.

---

## Kompatibilitas Mendatang: Integrasi Headless Contact Form

Arsitektur DNS yang sudah kita bangun langsung siap pakai untuk kebutuhan situs portofolio maupun aplikasi web statis tanpa konfigurasi ulang:

* **Tautan `mailto:` Statis:** Semua tautan `mailto:contact@farelghozali.dev` di situs web langsung berfungsi begitu Cloudflare Email Routing aktif.
* **Backend Contact Form via Cloudflare Workers + Resend REST API:** Jika kelak Anda ingin mengganti `mailto:` dengan formulir kontak *serverless* yang mengirim email langsung dari backend:
  1. **Zero Perubahan DNS:** Record DKIM dan delegasi `rsend`/`send` yang sudah terverifikasi di Resend langsung mendukung pengiriman melalui REST API.
  2. **Isolasi Kredensial:** Buat **API key Resend terpisah** khusus untuk Worker (jangan memakai ulang API key SMTP Gmail) dengan izin *Sending access* terbatas pada domain Anda.
  3. **Simpan di Worker Secrets:** Tanamkan token lewat `wrangler secret put RESEND_API_KEY`, lalu kirim permintaan `POST` ke `https://api.resend.com/emails` dengan `from: "contact@farelghozali.dev"`. Pesan yang keluar otomatis mematuhi DKIM dan DMARC 100%.

---

## Checklist Pasca-Implementasi (H+1 & H+14)

- [ ] **H+1:** Uji kirim *inbound* dari akun eksternal berhasil mendarat di Inbox Gmail sesuai label filter.
- [ ] **H+1:** Uji *reply* dan *compose* keluar via `contact@farelghozali.dev` lolos tanpa label `"via gmail.com"`.
- [ ] **H+1:** Hasil **Show original** dan audit CLI (`dig`, `openssl`, `swaks`) menunjukkan `SPF PASS`, `DKIM PASS`, `DMARC PASS`, dan `Verify return code: 0 (ok)`.
- [ ] **H+1:** DNSSEC aktif di Cloudflare & registrar; *Registrar Transfer Lock* aktif.
- [ ] **H+14:** Laporan agregat DMARC (`Domain/DMARC`) dievaluasi bersih tanpa anomali; kebijakan siap dinaikkan bertahap ke `p=quarantine;` lalu `p=reject;`.
