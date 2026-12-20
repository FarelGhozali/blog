---
title: "Zero-Cost Hybrid Email Architecture: Cloudflare, Resend & Gmail"
seoTitle: "Zero-Cost Hybrid Email: Cloudflare, Resend & Gmail"
description: "Build a zero-cost custom domain email setup with Cloudflare Email Routing, Resend SMTP, and Gmail—achieving full DMARC alignment without via gmail.com tags."
pubDate: 2026-12-20
lang: "en"
slug: "hybrid-email-architecture-cloudflare-resend-gmail"
tags: ["architecture", "cloudflare", "dns", "email", "gmail", "linux", "networking", "resend", "security"]
series: "Hybrid Email Architecture"
seriesOrder: 1
draft: false
---

Running a custom domain email address (such as `contact@farelghozali.dev`) usually forces developers into two inefficient extremes: paying monthly per-seat mail hosting fees, or self-hosting a fragile Postfix + Dovecot stack while constantly fighting IP reputation and maintenance overhead. For personal sites, developer portfolios, and small open-source projects, you can assemble a production-grade send-and-receive email pipeline at **USD 0/month**.

Following Google's December 16, 2026 policy confirmation that Gmail retains its custom SMTP **"Send mail as"** feature, the **hybrid email architecture** combining **Cloudflare Email Routing**, **Resend SMTP Relay**, and **Personal Gmail** remains viable for long-term daily operation.

This first part of the **Hybrid Email Architecture** series covers Day 0–1 engineering: *first principles* decomposition, authoritative DNS design, and a step-by-step implementation runbook through end-to-end verification. Day 2 operations—including Linux CLI protocol auditing (`dig`, `openssl`, `swaks`, `curl`), anti-spam alias taxonomy, threat modeling, DNSSEC, a 15-scenario troubleshooting matrix, and zero-downtime key rotation / exit strategy—are covered in [Part 2](/en/blog/cli-audit-hardening-operations-hybrid-email/).

---

## Architecture & First Principles

Email infrastructure is often treated as a single monolith. Broken down from first principles, modern email consists of four decoupled responsibilities that can be delegated to specialized providers:

1. **Email Address:** A logical identifier defined by **RFC 5322** (`local-part@domain`). An address like `contact@farelghozali.dev` acts strictly as a public identity and routing pointer—not a physical storage entity on a mail server.
2. **Mailbox / Storage:** The physical persistence layer for messages (IMAP/POP3/MIME blobs) and the user-facing *Mail User Agent* (MUA). This architecture **operates no standalone mailbox server**—a personal Gmail account (`<personal-email>@gmail.com`) serves as the single storage layer and client UI.
3. **Alias / Forwarder (Inbound MTA):** An intermediary *Mail Transfer Agent* that accepts incoming mail, verifies sender authentication, rewrites the transport envelope, and forwards messages downstream without storing them on disk (*stateless*). **Cloudflare Email Routing** owns this layer.
4. **SMTP Relay (Outbound MTA):** An authenticated outbound relay that accepts submissions from your MUA (Gmail), attaches cryptographic DKIM signatures, assigns a valid `Return-Path`, and delivers mail to destination MTAs. **Resend** owns this layer.

### Inbound & Outbound Message Flows

Separating inbound routing from outbound submission lets each component stay lean and protocol-compliant:

```mermaid
flowchart TD
    subgraph Inbound["Inbound Flow (Incoming Mail)"]
        EXT["External Sender"]
        CFMX["MX: farelghozali.dev<br/>Cloudflare Email Routing"]
        CFPROC["Validate Origin SPF/DMARC<br/>SRS Envelope Rewrite + ARC Header"]
        GMX["Google MX<br/>aspmx.l.google.com (Port 25 TLS)"]
        GMAIL_IN["Gmail Mailbox<br/>personal-email@gmail.com"]
        LABEL["Auto Filter & Label<br/>Domain/Contact -> Inbox"]

        EXT -->|"SMTP Handshake (Port 25)"| CFMX
        CFMX --> CFPROC
        CFPROC -->|"Forward over TLS"| GMX
        GMX --> GMAIL_IN
        GMAIL_IN --> LABEL
    end

    subgraph Outbound["Outbound Flow (Outgoing Mail)"]
        GMAIL_UI["Gmail Web / Mobile UI<br/>From: contact@farelghozali.dev"]
        GMAIL_SMTP["Gmail SMTP Client<br/>Auth: resend + API Key"]
        RESEND["Resend SMTP Relay<br/>smtp.resend.com"]
        SIGN["Validate API Key<br/>Inject DKIM d=farelghozali.dev<br/>Envelope: bounces@rsend.farelghozali.dev"]
        DEST["Destination MTA<br/>Outlook / Google Workspace / iCloud"]
        INBOX_CLEAN["Clean Recipient Inbox<br/>DMARC PASS, No 'via gmail.com'"]

        GMAIL_UI -->|"Compose / Reply"| GMAIL_SMTP
        GMAIL_SMTP -->|"Port 465 SSL / 587 STARTTLS"| RESEND
        RESEND --> SIGN
        SIGN -->|"Evaluate SPF + DKIM + DMARC"| DEST
        DEST --> INBOX_CLEAN
    end
```

### Component & Quota Matrix

Before touching DNS records, map out the free-tier operational limits and trust boundaries across all four providers (as of December 2026):

| Component | Functional Role | Operational Quota (Dec 2026) | Credentials / Trust Boundary |
| :--- | :--- | :--- | :--- |
| **Registrar** | `.dev` TLD registration, nameserver authority, DNSSEC DS record. | Standard annual TLD renewal fee. | Registrar login, Passkey/TOTP. |
| **Cloudflare** | Authoritative DNS and Inbound Email Routing MTA. | Free, unlimited inbound, up to 200 destination addresses, 25 MiB/message. | API Tokens, Zero Trust, Cloudflare 2FA. |
| **Resend** | Authenticated Outbound SMTP Relay & Transactional API. | Free Tier: 3,000 emails/month, 100 emails/day, 3 domains, 30-day logs. | Resend Restricted Sending API Key. |
| **Gmail** | Storage Mailbox, Web UI, Spam Filter, IMAP/SMTP Gateway. | Free Consumer: 15 GB (shared with Drive & Photos). | Google Account, App Passwords / UI Session. |

### Protocol Mechanics & Internet Standards

Four underlying standards explain why messages land cleanly in recipient inboxes rather than spam folders:

* **Envelope vs. Header (RFC 5321 vs. RFC 5322):** **RFC 5321 (SMTP)** governs the transport envelope (`MAIL FROM` and `RCPT TO`) used between MTAs for routing and bounce handling. **RFC 5322 (IMF)** governs the visible message headers (`From:`, `To:`, `Subject:`) rendered in mail clients.
* **Sender Rewriting Scheme (SRS) & ARC (RFC 8617):** When Cloudflare forwards inbound mail to Gmail, naive forwarding breaks the original sender's **SPF (RFC 7208)** check because Cloudflare's IPs are not authorized on the sender's SPF record. Cloudflare prevents this by rewriting the envelope with SRS (`SRS0=xxxx=yy=sender.com=user@email.cloudflare.net`) so SPF passes against Cloudflare's servers, while attaching **ARC (*Authenticated Received Chain*, RFC 8617)** headers to cryptographically preserve the original pre-forwarding authentication results for Google MX.
* **Eliminating the `"via gmail.com"` Warning:** Gmail displays `"via gmail.com"` when sending on behalf of a third-party domain through Google's internal SMTP servers (`smtp.gmail.com`), creating a mismatch between the envelope sender (`gmail.com`) and the visible `From:` header (`farelghozali.dev`). Routing outbound mail directly through `smtp.resend.com` signs **DKIM (RFC 6376)** under `farelghozali.dev` with a `Return-Path` on `rsend.farelghozali.dev`, achieving clean **DMARC Alignment (RFC 7489)**.
* **DNS Only (Grey Cloud) vs. Proxied (Orange Cloud):** Cloudflare's reverse proxy exclusively handles HTTP/HTTPS traffic (Ports 80/443). SMTP operates on Ports 25, 465 (*Implicit TLS*), and 587 (*STARTTLS*). Enabling orange-cloud proxying on mail hostnames or MX records breaks raw SMTP socket connections immediately.

> [!IMPORTANT] Enforce DNS Only (Grey Cloud)
> Every DNS record associated with email delivery (`MX`, `TXT`, and Resend `CNAME` delegations) **must remain DNS Only (Grey Cloud)** in the Cloudflare DNS dashboard.

---

## Prerequisites & Initial DNS Audit

### Preventing Circular Dependencies

The most severe failure mode in custom domain email is locking critical infrastructure accounts behind the domain you are configuring. If MX routing or DNS breaks, recovery emails and OTPs become unreachable.

> [!WARNING] Anti-Lockout Core Account Rule
> Your **Domain Registrar**, **Cloudflare**, **Resend**, and banking/financial accounts **must remain registered under your native personal Gmail** (`<personal-email>@gmail.com`), never under `@farelghozali.dev`. Enable Passkeys or an isolated TOTP authenticator app rather than relying on custom-domain email recovery.

### Linux CLI Tooling & Baseline DNS Audit Script

Install the network diagnostic utilities on your local Linux workstation before modifying any records. On Fedora Workstation/Silverblue:

```bash
sudo dnf install -y bind-utils openssl curl swaks
```

*(On Debian/Ubuntu, install the equivalent `dnsutils openssl curl swaks` packages via `apt`.)*

Run the following Bash audit script to snapshot existing DNS state and uncover stale mail records:

```bash
#!/usr/bin/env bash
set -euo pipefail

TARGET_DOMAIN="farelghozali.dev"
RESOLVER="1.1.1.1"

echo "=== DNS RECORD AUDIT: ${TARGET_DOMAIN} ==="
echo -e "\n[1] NS Records:"
dig @"${RESOLVER}" "${TARGET_DOMAIN}" NS +short

echo -e "\n[2] Root MX Records:"
dig @"${RESOLVER}" "${TARGET_DOMAIN}" MX +short

echo -e "\n[3] Root TXT Records (SPF, Verification):"
dig @"${RESOLVER}" "${TARGET_DOMAIN}" TXT +short

echo -e "\n[4] DMARC Record (_dmarc.${TARGET_DOMAIN}):"
dig @"${RESOLVER}" "_dmarc.${TARGET_DOMAIN}" TXT +short

echo -e "\n[5] Resend Subdomain CNAME Delegation (rsend & send):"
dig @"${RESOLVER}" "rsend.${TARGET_DOMAIN}" CNAME +short
dig @"${RESOLVER}" "send.${TARGET_DOMAIN}" CNAME +short

echo -e "\n[6] Resend Subdomain Resolved SPF & MX (rsend.${TARGET_DOMAIN}):"
dig @"${RESOLVER}" "rsend.${TARGET_DOMAIN}" TXT +short
dig @"${RESOLVER}" "rsend.${TARGET_DOMAIN}" MX +short

echo -e "\n[7] Common DKIM Selector Audit:"
for selector in zmail zoho resend default google k1; do
    res=$(dig @"${RESOLVER}" "${selector}._domainkey.${TARGET_DOMAIN}" TXT +short)
    if [[ -n "${res}" ]]; then
        echo "FOUND [${selector}]: ${res}"
    else
        echo "NOT FOUND [${selector}]"
    fi
done
echo -e "\n=== AUDIT COMPLETE ==="
```

### Cleaning Up Legacy Mail Provider Records

If your domain was previously connected to another email host (for example, migrating away from **Zoho Mail**), remove all legacy mail records while leaving web hosting records intact:

| Record Type | Host / Subdomain | Legacy Target / Value | Action |
| :--- | :--- | :--- | :--- |
| **MX** | `@` (root) | `mx.zoho.com`, `mx2.zoho.com`, `mx3.zoho.com` (or any prior MX) | **Delete All** |
| **TXT** | `@` (root) | Existing `v=spf1 include:zoho.com ~all` record | **Delete All** |
| **TXT** | `@` (root) | Legacy domain verification tokens (e.g., `zoho-verification=...`) | **Delete All** |
| **TXT** | `zmail._domainkey` | Old DKIM public key (`v=DKIM1; k=rsa; p=...`) | **Delete All** |
| **CNAME** | `email`, `mail` | Legacy webmail subdomains (e.g., `css.zoho.com`) | **Delete All** |
| **CNAME / A** | `@`, `www` | Website hosting records (e.g., GitHub Pages / Cloudflare Pages) | **DO NOT MODIFY** |

> [!CAUTION] Technical Impact of Dual MX & Dual SPF
> Leaving legacy MX records alongside Cloudflare triggers **split-brain delivery**, causing inbound mail to route unpredictably based on priority and latency. Similarly, publishing more than one `v=spf1` TXT record on root `@` violates **RFC 7208 Section 3.2**, forcing receiving MTAs to return **`PermError`** and fail sender validation.

---

## Authoritative DNS Specification

The table below serves as the **target end-state blueprint** for cross-checking your Cloudflare DNS zone—not a list of records to add manually upfront. Notice how each record is provisioned across Phases A–C:

| Type | Name | Target / Value | Priority | TTL | Provisioning Method |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **MX** | `@` | `route1.mx.cloudflare.net` | 63 | Auto | Automatic (Phase A — Cloudflare) |
| **MX** | `@` | `route2.mx.cloudflare.net` | 91 | Auto | Automatic (Phase A — Cloudflare) |
| **MX** | `@` | `route3.mx.cloudflare.net` | 38 | Auto | Automatic (Phase A — Cloudflare) |
| **TXT** | `@` | `v=spf1 include:_spf.mx.cloudflare.net ~all` | - | Auto | Automatic (Phase A — Cloudflare) |
| **CNAME** | `rsend` | `rsend-apne1.forge.rmta.net` *(Return-Path & SPF delegation, ap-northeast-1)* | - | Auto | Resend Auto configure / Manual (Phase B) |
| **CNAME** | `send` | `send.forge.rmta.net` *(additional Resend SPF delegation)* | - | Auto | Resend Auto configure / Manual (Phase B) |
| **TXT** | `resend._domainkey` | `p=<rsa-public-key-from-resend-dashboard>` | - | Auto | Resend Auto configure / Manual (Phase B) |
| **TXT** | `_dmarc` | `v=DMARC1; p=none; adkim=r; aspf=r; rua=mailto:dmarc@farelghozali.dev; fo=1;` | - | Auto | Manual (Phase C) |

> [!NOTE] Why Resend Delegates via `*.forge.rmta.net` CNAMEs
> When using Resend's Cloudflare **Auto configure** flow, Resend delegates `rsend` and `send` via `CNAME` to `*.forge.rmta.net` instead of writing static `MX`/`TXT` records pointing directly to `amazonses.com`. This delegation lets Resend update underlying SPF/MX infrastructure transparently without requiring manual Cloudflare DNS edits later. Always match the exact `CNAME` targets and `DKIM` public key generated in your Resend dashboard.

### Subdomain Isolation & DMARC Alignment

Isolating outbound envelopes under `rsend.farelghozali.dev` solves two protocol constraints simultaneously:

* **RFC 7208 10-DNS-Lookup Hard Limit:** SPF evaluation enforces a hard cap of 10 interactive DNS lookups (`include`, `a`, `mx`, `ptr`, `exists`). Merging inbound Cloudflare SPF with outbound relay records on root `@` risks exhausting this budget as you add future services. Keeping `Return-Path` on `rsend` leaves root MX and SPF dedicated exclusively to Cloudflare.
* **Relaxed Alignment (RFC 7489):** Under relaxed alignment (`adkim=r` and `aspf=r`), the organizational root domain (`farelghozali.dev` in the `From:` header) legally aligns with the `rsend.farelghozali.dev` subdomain in `Return-Path`, yielding a clean **DMARC PASS**.

### Phased DMARC Policy Rollout

Avoid enforcing `p=reject` on day one before verifying every legitimate sending path. Escalate enforcement in three controlled stages:

```mermaid
flowchart LR
    S1["Stage 1: Monitoring<br/>p=none; pct=100;"] -->|"Audit XML rua reports<br/>for 14-30 days"| S2["Stage 2: Quarantine<br/>p=quarantine; pct=100;"]
    S2 -->|"Check for False Positives<br/>in Spam folders"| S3["Stage 3: Strict Rejection<br/>p=reject; pct=100;"]
```

| Parameter | Stage 1 (Monitoring) | Stage 2 (Quarantine) | Stage 3 (Full Rejection) |
| :--- | :--- | :--- | :--- |
| **Policy (`p=`)** | `p=none;` | `p=quarantine;` | `p=reject;` |
| **Alignment (`adkim=`, `aspf=`)** | `adkim=r; aspf=r;` | `adkim=r; aspf=r;` | `adkim=r; aspf=r;` |
| **Percentage (`pct=`)** | `pct=100;` | `pct=100;` | `pct=100;` |
| **RUA Reporting** | `rua=mailto:dmarc@farelghozali.dev;` | `rua=mailto:dmarc@farelghozali.dev;` | `rua=mailto:dmarc@farelghozali.dev;` |
| **Forensic Option** | `fo=1;` | `fo=1;` | `fo=1;` |

> [!WARNING] Never Enable Strict SPF Alignment (`aspf=s;`)
> Do not switch `aspf=r;` to strict alignment (`aspf=s;`) while `Return-Path` lives on the subdomain `rsend.farelghozali.dev` and the `From:` header uses root `farelghozali.dev`. Strict mode requires a 100% exact FQDN string match and will break DMARC SPF alignment completely.

---

## Step-by-Step Implementation Runbook

Once legacy records are removed, execute the following five phases in order.

### Phase A: Configure Cloudflare Email Routing

1. Open the [Cloudflare Dashboard](https://dash.cloudflare.com) -> select `farelghozali.dev` -> navigate to **Email Service** -> **Email Routing**.
2. Click **Destination addresses** in the top-right corner -> **Add destination address**.
3. Enter your personal Gmail address (`<personal-email>@gmail.com`), then open Gmail and click Cloudflare's verification link until the dashboard shows **Verified**.
4. Open the **Routing rules** tab -> click **Enable Email Routing**. Allow Cloudflare to inject its 3 MX records (`route1`, `route2`, `route3`) and 1 root SPF TXT record automatically.
5. Click **+ Create routing rule** and configure:
   * **Email pattern:** enter `contact` on the left and confirm `farelghozali.dev` on the right (`contact@farelghozali.dev`).
   * **Action:** select **Send to an email**. *(Cloudflare offers three actions: **Send to an email** forwards to a verified destination, **Send to a Worker** hands the message to a Cloudflare Worker for custom processing, and **Drop** discards the message at the edge.)*
   * **Destination:** choose your verified personal Gmail address.
6. Click **Save** and confirm the rule's Status toggle is active. Leave **Catch-all** disabled if you prefer an explicit allowlist of addresses.
7. Send a quick test message from a separate third-party email account to `contact@farelghozali.dev` and verify the **Forwarded/Delivered** status in Cloudflare's **Activity log**.

### Phase B: Configure Outbound Relay in Resend

1. Sign in to the [Resend Dashboard](https://resend.com) -> **Domains** -> **Add Domain**.
2. Enter `farelghozali.dev` and select the closest region (for Southeast Asia / Indonesia, **`ap-northeast-1` (Tokyo)** provides optimal latency).
3. In the **DNS Records** panel, keep **Enable Sending** toggled **ON** and **Enable receiving** toggled **OFF** (inbound remains managed by Cloudflare). Resend generates three records:
   * **DKIM (`TXT`):** Name `resend._domainkey`, Content `p=<resend-rsa-public-key>`, TTL `Auto`.
   * **SPF (`CNAME`):** Name `rsend`, Content `rsend-apne1.forge.rmta.net`, **DNS Only**, TTL `Auto`.
   * **SPF (`CNAME`):** Name `send`, Content `send.forge.rmta.net`, **DNS Only**, TTL `Auto`.
4. Click **Auto configure** (the Cloudflare icon) in the top-right corner of the DNS Records panel and authorize Cloudflare so all three records are inserted automatically as **DNS Only (Grey Cloud)**.
   * *Manual fallback:* If adding records manually in Cloudflare DNS, enter only the short hostnames (`rsend`, `send`, `resend._domainkey`)—never the full FQDN twice—to avoid the *double-domain bug* (e.g., `rsend.farelghozali.dev.farelghozali.dev`), and keep the proxy toggle set to **DNS Only**.
5. Wait until all DKIM and SPF indicators in Resend turn green (**Verified**).
6. Go to **API keys** -> **+ Create API key** and apply least privilege:
   * **Name:** `Gmail-SMTP-Relay`
   * **Permission:** select **Sending access** (never *Full access*, which grants full administrative permissions to delete domains, inspect audiences, or mint new keys if leaked).
   * **Domain:** scope it strictly to `farelghozali.dev`. *(Ensure the domain is Verified first so it appears in the dropdown; if created under All domains initially, narrow the scope afterward via `...` -> **Edit API key** without rotating the token.)*
7. Click **Add** and immediately store the generated key (`re_...`) in your password manager—it is displayed only once.

### Phase C: Publish DMARC in Cloudflare

1. Open Cloudflare DNS -> **Add record**.
2. Set `Type: TXT`, `Name: _dmarc`, `TTL: Auto`, and `Content`:

```text
v=DMARC1; p=none; adkim=r; aspf=r; rua=mailto:dmarc@farelghozali.dev; fo=1;
```

3. Save the record and confirm only **one** TXT record exists on `_dmarc`.
4. Because Catch-all is disabled, add one more routing rule under **Email Routing -> Routing rules** so aggregate XML DMARC reports (`rua`) do not bounce:
   * **Email pattern:** `dmarc` (`dmarc@farelghozali.dev`)
   * **Action:** `Send to an email`
   * **Destination:** `<personal-email>@gmail.com`

> [!TIP] Keeping DMARC Reports Out of Your Primary Inbox
> Create a Gmail filter matching `to:dmarc@farelghozali.dev` set to *Skip the Inbox (Archive it)* and apply a `Domain/DMARC` label (covered in detail in [Part 2](/en/blog/cli-audit-hardening-operations-hybrid-email/)). Alternatively, enable Cloudflare's free **DMARC Management** dashboard to aggregate reports without touching Gmail.

### Phase D: Integrate Gmail "Send Mail As"

1. Open [Gmail](https://mail.google.com) in a desktop browser -> click the **Settings (Gear)** icon -> **See all settings** -> **Accounts and Import**.
2. Under **Send mail as**, click **Add another email address**.
3. In the pop-up window, enter:
   * **Name:** your display name (e.g., `Farel Ghozali`).
   * **Email address:** `contact@farelghozali.dev`.
   * **Treat as an alias:** **must be checked**. This informs Gmail that the custom address belongs to the same mailbox rather than an external account.
   * Click **Next Step**.
4. Enter the Resend SMTP relay credentials:
   * **SMTP Server:** `smtp.resend.com`
   * **Port:** `465` with **Secured connection using SSL** *(alternative: Port `587` with **TLS**)*.
   * **Username:** literal string `resend` (not your email address).
   * **Password:** paste the Resend API Key (`re_...`) from Phase B.
   * Click **Add Account**.
5. Google sends a verification email (*Gmail Confirmation - Send Mail as contact@farelghozali.dev*) to `contact@farelghozali.dev`. Because Cloudflare Email Routing is live, it lands straight in your personal Gmail inbox. Open the email, click the confirmation link, and press **Confirm**. *(The numeric code box in Gmail's modal is only a fallback if the confirmation link fails to open.)*
6. Refresh **Settings -> Accounts and Import**, then under **When replying to a message**, select:
   * **Reply from the same address the message was sent to** (not *Always reply from default address*).

> [!IMPORTANT] Why "Reply from the same address" Is Mandatory
> Because a single Gmail mailbox houses two distinct identities (`@gmail.com` and `contact@farelghozali.dev`), this setting instructs Gmail to inspect the incoming `To:` / `Delivered-To:` header and automatically bind both the `From:` header and outbound SMTP route when you hit **Reply**:
> * **Automatic Outbound Routing:** Replies to mail addressed to `contact@farelghozali.dev` automatically route through `smtp.resend.com` (preserving DKIM and DMARC alignment), while personal messages continue using native Gmail servers.
> * **Default-Address Leak Risk:** Leaving *Always reply from default address* active means one accidental reply exposes your private Gmail (which secures your Registrar and Cloudflare accounts) to external recipients and bypasses Resend entirely.

### Phase E: End-to-End Verification

1. Send a test email from a completely separate external account (such as ProtonMail or Outlook—avoid emailing yourself from the same Gmail account, as Gmail's `Message-ID` deduplication hides self-sent copies from the Inbox) to `contact@farelghozali.dev`.
2. Open the message in Gmail and click **Reply**.
3. Confirm the `From:` selector automatically defaults to `contact@farelghozali.dev`, write a brief reply, and send it.
4. Check the external recipient's mailbox: verify the reply lands in **Inbox** (not Spam) with **no `"via gmail.com"` warning label**.

---

## Deployment Master Checklist (Day 0–1)

Use this checklist to verify every prerequisite and go-live milestone:

### Pre-Flight
- [ ] Domain is active on Cloudflare DNS with authoritative nameservers.
- [ ] Linux CLI tools (`bind-utils`/`dnsutils`, `openssl`, `curl`, `swaks`) are installed.
- [ ] All legacy mail records (old MX, SPF TXT, verification TXT, legacy DKIM selectors) are removed.
- [ ] Website DNS records (`@`, `www`) remain untouched.
- [ ] Registrar, Cloudflare, and Resend accounts are registered under native personal Gmail.

### Go-Live Execution
- [ ] Personal Gmail destination address is verified green in Cloudflare Email Routing.
- [ ] Email Routing is enabled; Cloudflare's 3 root MX records and 1 root SPF TXT record are active.
- [ ] Routing rules for `contact@farelghozali.dev` and `dmarc@farelghozali.dev` forward to personal Gmail.
- [ ] Domain is added in Resend (`Enable Sending` ON, `Enable receiving` OFF); `TXT resend._domainkey` and `CNAME rsend`/`send` are **DNS Only** and **Verified**.
- [ ] Resend API Key is scoped to **Sending access** for the target domain and saved in a password manager.
- [ ] Stage 1 DMARC record (`p=none`) is published as a single TXT record on `_dmarc`.
- [ ] `contact@farelghozali.dev` is configured in Gmail *Send mail as* via `smtp.resend.com` (Port 465 SSL / 587 TLS) with **Treat as an alias** checked and verified.
- [ ] Gmail reply behavior is set to **Reply from the same address the message was sent to**, and an external third-party round-trip test passes without a `"via gmail.com"` tag.

---

With Phases A through E complete, your zero-cost custom domain email pipeline is live for bidirectional mail. Passing a UI round-trip check, however, is only the starting line for production reliability. In **[Part 2](/en/blog/cli-audit-hardening-operations-hybrid-email/)**, we move into Day 2 operations: inspecting raw DNS delegation and TLS sockets from the Linux CLI (`dig +trace`, `openssl`, `swaks`, `curl`), designing an anti-spam alias taxonomy with a breach incident-response SOP, threat modeling and DNSSEC hardening, a 15-scenario troubleshooting matrix, and zero-downtime key rotation plus a clean exit strategy to paid mail hosting.
