---
title: "Hybrid Email Day-2 Ops: CLI Audit, Hardening & Troubleshooting"
seoTitle: "Hybrid Email CLI Audit, Hardening & Troubleshooting"
description: "Day-2 operations guide for hybrid email: Linux CLI DNS/TLS audits, alias taxonomy, threat modeling, DNSSEC, 15 troubleshooting scenarios, and exit strategy."
pubDate: 2026-12-20
lang: "en"
slug: "cli-audit-hardening-operations-hybrid-email"
tags: ["architecture", "cloudflare", "debugging", "dns", "email", "gmail", "linux", "networking", "resend", "security"]
series: "Hybrid Email Architecture"
seriesOrder: 2
draft: false
---

In [Part 1](/en/blog/hybrid-email-architecture-cloudflare-resend-gmail/), we assembled a $0/month hybrid email pipeline using **Cloudflare Email Routing**, **Resend SMTP Relay**, and **Personal Gmail**, passing end-to-end tests without the `"via gmail.com"` label. Passing a browser round-trip check, however, only completes Day 0–1 setup.

This second part of the **Hybrid Email Architecture** series covers **Day-2 Operations** in depth: protocol-level auditing from the Linux CLI (`dig`, `openssl`, `swaks`, `curl`), anti-spam alias taxonomy and breach incident response, threat modeling and DNSSEC hardening, a 15-scenario troubleshooting matrix, zero-downtime key rotation, an exit strategy to paid mail hosting, and future-proof integration with headless Cloudflare Workers contact forms.

---

## Technical Verification & Protocol Inspection (Linux CLI)

Never rely exclusively on green checkmarks in web dashboards. Verifying directly from the Linux terminal confirms global DNS delegation, X.509 certificate chains, and SMTP transaction compliance against RFC standards.

### Deep DNS Resolution Queries

Run the following `dig` checks against both Cloudflare (`1.1.1.1`) and Google (`8.8.8.8`) resolvers, followed by a full authoritative delegation trace from the root servers:

```bash
# Query authoritative MX records on Cloudflare 1.1.1.1 and Google 8.8.8.8
dig @1.1.1.1 farelghozali.dev MX +noall +answer
dig @8.8.8.8 farelghozali.dev MX +noall +answer

# Query root SPF record
dig @1.1.1.1 farelghozali.dev TXT +noall +answer | grep "v=spf1"

# Query Resend DKIM selector
dig @1.1.1.1 resend._domainkey.farelghozali.dev TXT +noall +answer

# Query DMARC policy
dig @1.1.1.1 _dmarc.farelghozali.dev TXT +noall +answer

# Query Resend CNAME subdomain delegations (rsend & send)
dig @1.1.1.1 rsend.farelghozali.dev CNAME +noall +answer
dig @1.1.1.1 send.farelghozali.dev CNAME +noall +answer

# Query resolved SPF (TXT) & MX via the rsend CNAME
dig @1.1.1.1 rsend.farelghozali.dev TXT +noall +answer
dig @1.1.1.1 rsend.farelghozali.dev MX +noall +answer

# Trace full authoritative delegation from root servers
dig farelghozali.dev +trace
```

### Socket Handshake & TLS Analysis

Validate outbound socket reachability and certificate verification against `smtp.resend.com` across both standard submission ports: **Port 465 (*Implicit TLS*)**, which wraps the socket in TLS from the first byte, and **Port 587 (*STARTTLS*)**, which begins in plaintext and upgrades to TLS before authentication.

```bash
# Test Port 465 (Implicit TLS)
openssl s_client -connect smtp.resend.com:465 -crlf -servername smtp.resend.com < /dev/null

# Test Port 587 (Explicit STARTTLS)
openssl s_client -connect smtp.resend.com:587 -starttls smtp -crlf -servername smtp.resend.com < /dev/null
```

Verify that both commands return a clean certificate chain and SMTP `220` greeting:

```text
Verify return code: 0 (ok)
220 smtp.resend.com ...
```

### Isolated CLI Dispatch Tests (`swaks` & `curl`)

To test both the raw SMTP transaction layer and Resend's HTTPS REST API without leaking your API key into `~/.bash_history`, prompt for the key silently and unset the shell variable immediately afterward:

```bash
# Read API key safely without echoing to terminal
read -rsp "Enter Resend API Key: " RESEND_KEY && echo

# 1. Test raw SMTP submission with SWAKS
swaks --to check-auth@verifier.port25.com \
      --from contact@farelghozali.dev \
      --server smtp.resend.com \
      --port 587 \
      --auth-user resend \
      --auth-password "${RESEND_KEY}" \
      --tls \
      --header "Subject: SWAKS Diagnostic Test farelghozali.dev" \
      --body "Testing outbound relay compliance."

# 2. Alternative check via Resend HTTPS REST API
curl -s -X POST "https://api.resend.com/emails" \
     -H "Authorization: Bearer ${RESEND_KEY}" \
     -H "Content-Type: application/json" \
     -d '{
       "from": "contact@farelghozali.dev",
       "to": "test-dmarc@mail-tester.com",
       "subject": "REST API Diagnostic Check",
       "text": "Verifying raw outbound authentication pipeline."
     }' | jq .

# Clear key from session memory
unset RESEND_KEY
```

### Inspecting Raw Email Headers (Gmail "Show Original")

Open a delivered test message in Gmail -> click the three-dot menu in the top-right corner -> select **Show original**. Confirm the authentication fields match these expectations:

| MIME Header / Field | Expected Value | Protocol Compliance Meaning |
| :--- | :--- | :--- |
| `SPF:` | `PASS with IP ...` | Valid against `_spf.mx.cloudflare.net` (inbound) or Resend's outbound sending pool. |
| `DKIM:` | `'PASS' with domain farelghozali.dev` | Cryptographic signature verified; headers and body were not altered in transit. |
| `DMARC:` | `'PASS'` | Visible `From:` aligns with the DKIM signing domain and/or SPF `Return-Path`. |
| `Return-Path:` | `<bounces@rsend.farelghozali.dev>` | Envelope sender isolated on a dedicated subdomain with valid SPF. |
| `Authentication-Results:` | `mx.google.com; dkim=pass header.i=@farelghozali.dev ...` | Receiving MTA fully validated outbound integrity from Resend. |
| `ARC-Authentication-Results:` | `i=1; mx.google.com; arc=pass ...` | Inbound message traversed Cloudflare forwarding (RFC 8617) without invalidating origin SPF/DKIM. |

---

## Alias Architecture, Catch-All & Gmail Inbox Management

One of the strongest operational advantages of Cloudflare Email Routing is zero-cost modular aliasing. Segmenting addresses by purpose lets you pinpoint which third-party service leaked your email and sever spam streams directly at the edge.

### Alias Taxonomy

| Alias Pattern | Example Use Case | Inbound Target Handling |
| :--- | :--- | :--- |
| `contact@` | Primary public correspondence, resume, GitHub profile. | Forward directly to Gmail Primary Inbox. |
| `<service>@` | SaaS sign-ups (e.g., `github@`, `digitalocean@`). | Auto-label in Gmail, optionally skip Inbox. |
| `nl-<name>@` | Newsletters and technical digests (`nl-tldr@`). | Auto-archive and mark as read. |
| `dmarc@` | Aggregate XML DMARC reports (`rua`, RFC 7489). | Apply `Domain/DMARC` label, skip Inbox. |
| *Personal Gmail* | **Banking, PayPal, Cloudflare, Registrar, recovery.** | **Always use native `<personal-email>@gmail.com`.** |

### Explicit Custom Addresses vs. Catch-All

Cloudflare evaluates incoming messages deterministically through the following decision chain:

```mermaid
flowchart TD
    IN["Incoming Message (RCPT TO)"] --> Q1{"Matches Explicit<br/>Drop List?<br/>(admin@, info@, sales@)"}
    Q1 -->|"YES"| DROP["Drop at Edge<br/>SMTP 550 Drop"]
    Q1 -->|"NO"| Q2{"Matches Explicit<br/>Custom Rules?<br/>(contact@, github@, dmarc@)"}
    Q2 -->|"YES"| FWD1["Forward to Personal Gmail"]
    Q2 -->|"NO"| Q3{"Is Catch-All<br/>Enabled?"}
    Q3 -->|"YES"| FWD2["Forward to Gmail<br/>with Dedicated Filter"]
    Q3 -->|"NO"| REJECT["Reject Transmission<br/>550 Mailbox Unavailable"]
```

> [!NOTE] RFC 2142 Compliance (Standard Service Mailboxes)
> **RFC 2142** (*Mailbox Names for Common Services*) recommends keeping operational addresses such as `postmaster@farelghozali.dev` and `abuse@farelghozali.dev` routed to an active administrator inbox to remain compliant with global internet infrastructure conventions.

### Incident Response SOP: Compromised Alias

If a specific alias (for example, `linkedin@farelghozali.dev`) is exposed in a breach and begins attracting spam:

1. Open the [Cloudflare Dashboard](https://dash.cloudflare.com) -> **Email Routing** -> **Routing rules**.
2. Locate the leaked alias rule and change its *Action* to **Drop** (or add an explicit Custom Address rule set to **Drop** if Catch-All was active).
3. Sign in to the affected service and rotate your login email to a fresh alias (e.g., `in-li-2026@farelghozali.dev`).
4. Check Cloudflare's **Activity log** to confirm spam targeting the burned address is dropped cleanly at the edge.

### Adding a New Custom Address (Example: `satu@farelghozali.dev`)

Resend authorizes sending at the **entire domain level** (`farelghozali.dev`). Adding another address on the same domain requires **zero DNS edits, no new Resend domain entries, and no additional Resend API keys**.

| Required Capability | Resend / DNS Changes | Cloudflare Changes | Gmail Changes |
| :--- | :--- | :--- | :--- |
| **Receive-only** (SaaS accounts / newsletters) | None | Add 1 routing rule | None |
| **Receive + Send/Reply** | None | Add 1 routing rule | Add in *Send mail as* (reuse existing Resend SMTP & API key) |

Execution steps:

1. **Create the Cloudflare Routing Rule (Required):** Go to **Email Service -> Email Routing -> Routing rules -> + Create routing rule**. Set *Email pattern* to `satu` (`satu@farelghozali.dev`), *Action* to **Send to an email**, *Destination* to `<personal-email>@gmail.com`, and click **Save**. *(Stop here for receive-only aliases.)*
2. **Register in Gmail "Send Mail As" (For Outbound Mail):** Open **Settings -> Accounts and Import -> Add another email address**. Enter your display *Name*, set *Email address* to `satu@farelghozali.dev`, ensure **Treat as an alias** is checked, and click **Next Step**.
3. **Reuse Existing Resend SMTP Credentials:** Enter `smtp.resend.com`, Port `465` (SSL) or `587` (TLS), literal Username `resend`, and your existing Resend API Key (`re_...`).
4. **Confirm Verification Link:** Open Google's verification email in your Gmail inbox, click the link, and press **Confirm**. Your global *Reply from the same address the message was sent to* setting automatically covers the new alias.

> [!TIP] Shared Sending Quota
> All aliases under `@farelghozali.dev` draw from the same Resend Free Tier quota (**100 emails/day** and **3,000 emails/month**). Keep threads separated in Gmail with a `to:satu@farelghozali.dev` label filter.

### Hierarchical Gmail Labels & Filter Syntax

Keep domain traffic isolated from personal mail using nested labels:

* `Domain/Contact` — filter `to:contact@farelghozali.dev` (or `deliveredto:contact@farelghozali.dev`)
* `Domain/Services` — filter matching third-party SaaS registration aliases
* `Domain/DMARC` — filter `to:dmarc@farelghozali.dev` -> *Skip the Inbox (Archive it)* + *Apply label `Domain/DMARC`*

Always specify explicit field operators (`to:` or `deliveredto:`) rather than bare strings so filters do not trigger when your address is merely mentioned inside a message body.

> [!WARNING] Never Enable "Never send it to Spam" on Wildcard Filters
> **Never** check *"Never send it to Spam"* on a wildcard filter like `to:*@farelghozali.dev` while your DMARC policy is still `p=none`. Any spoofed or phishing message targeting your domain would bypass Google's spam engine and land straight in your primary inbox.

---

## Security, Hardening & Threat Model

### Threat Model & Technical Mitigations

| Threat Scenario | Attack Vector | Potential Impact | Technical Mitigation |
| :--- | :--- | :--- | :--- |
| **Resend API Key Leak** | Exposed Git commit or server logs. | Domain abused as a global spam relay; domain reputation destroyed. | Scope keys to *Sending access* per domain, monitor usage logs, rotate regularly. |
| **Domain Spoofing** | Attacker forges root `From:` headers. | Impersonation phishing against clients or partners. | Escalate DMARC to `p=reject; pct=100;` backed by 2048-bit DKIM. |
| **Domain Expiry / Hijacking** | Missed renewal or registrar account takeover. | Total loss of DNS, MX, and email identity. | Enable Auto-Renew, Registrar Transfer Lock, and off-domain calendar reminders. |
| **Circular Lockout** | Registrar/Cloudflare recovery bound to custom domain. | Permanent lockout if MX routing breaks. | Pin all core infrastructure accounts strictly to native `<personal-email>@gmail.com`. |
| **Resend Quota Exhaustion** | Leaked key abuse or accidental send loop. | HTTP `429` rejections halt all outbound mail. | Scope keys tightly, monitor daily volume, revoke immediately on spikes. |
| **Personal Gmail Exposure** | Misconfigured *Treat as an alias* or reply setting. | Private recovery Gmail leaked to external contacts. | Check *Treat as an alias* and enforce *Reply from the same address*. |
| **Forwarding Loop** | Routing rule forwards back to the same domain. | Infinite bounce storms and temporary Google MX blocks. | Prohibit any destination address pointing back to `@farelghozali.dev`. |
| **Spam Engine Bypass** | Broad Gmail filter with *Never send to spam*. | Phishing/malware bypasses filtering straight into Inbox. | Use targeted labeling filters without overriding Google's spam classifier. |

### Additional Hardening Controls

1. **Enable DNSSEC (*Domain Name System Security Extensions*):**
   * Open Cloudflare Dashboard -> **DNS -> Settings** -> click **Enable DNSSEC**.
   * Copy the generated **DS Record** values (*Digest*, *Key Tag*, *Algorithm*, *Digest Type*) into your registrar's DNSSEC management panel.
2. **Registrar Transfer Lock & Lifecycle Monitoring:**
   * Verify **Registrar Lock (`ClientTransferProhibited`)** is enabled at your registrar.
   * Set recurring off-domain calendar alerts at **T-60**, **T-30**, and **T-7** days before domain expiration.
3. **Git Repository Secret Scanning:**
   * Ensure no Resend API keys ever enter version control. Enforce strict `.gitignore` rules and periodically scan commit history with `gitleaks` or `trufflehog`.

> [!CAUTION] Mandatory Warning Before Migrating Nameservers with DNSSEC
> If you ever migrate nameservers away from Cloudflare to another DNS provider, **you must delete the DS record at your registrar at least 24 hours before changing nameservers**. Switching nameservers while a stale DS record remains published breaks cryptographic validation globally (*bogus `NXDOMAIN`*), taking both your website and email offline.

---

## Complete Troubleshooting Matrix (15 Scenarios)

When reading SMTP diagnostics, distinguish **Hard Bounces (`5xx`)**—permanent rejections such as missing MX records, invalid mailboxes, or strict DMARC failures—from **Soft Bounces (`4xx`)**, which indicate temporary deferrals like rate limits or transient network issues.

| # | Symptom / Error | Likely Root Cause | Self-Diagnosis | Concrete Resolution |
| :---: | :--- | :--- | :--- | :--- |
| **1** | External senders receive `550 No MX records found`. | Cloudflare root MX missing, deleted, or accidentally proxied. | `dig farelghozali.dev MX +short` | Publish all 3 Cloudflare MX records (`route1..3`) as **DNS Only**. |
| **2** | Inbound mail arrives intermittently or disappears. | Legacy MX records (e.g., Zoho) still coexist with Cloudflare. | `dig farelghozali.dev MX` | Remove every legacy provider MX record completely. |
| **3** | Delivery fails with `SPF PermError: Too many DNS lookups`. | Multiple `v=spf1` records on root `@` or lookup count exceeds 10. | `dig farelghozali.dev TXT` | Keep a single root SPF record: `v=spf1 include:_spf.mx.cloudflare.net ~all`. |
| **4** | Gmail SMTP setup fails: `535 Authentication failed`. | Wrong Resend API key, wrong scope, or wrong username. | Inspect the exact error inside Gmail's pop-up modal. | Set Username literally to `resend` and Password to a valid `re_...` key. |
| **5** | Gmail SMTP setup fails: *Connection timed out* (465/587). | Port blocked by network or mismatched TLS mode. | Run `openssl s_client` from CLI. | Pair Port `465` with **SSL**, or Port `587` with **TLS**. |
| **6** | Gmail *Send mail as* confirmation email never arrives. | Email Routing not enabled or destination address unverified. | Check Cloudflare Email Routing **Activity log**. | Re-verify your destination Gmail address until status turns green. |
| **7** | Outbound mail displays `"via gmail.com"` to recipients. | Gmail sent through Google's internal SMTP instead of Resend. | Inspect `Received:` headers at the recipient side. | Edit account info in Gmail *Accounts and Import* -> point to `smtp.resend.com`. |
| **8** | Outbound replies land in the recipient's Spam folder. | DKIM/DMARC failing; `resend._domainkey` not resolving. | `dig resend._domainkey.farelghozali.dev TXT` | Verify DKIM TXT syntax and test score with `mail-tester.com`. |
| **9** | OTP or verification emails land in personal Gmail Spam. | Original sender IP has poor reputation with Google's filter. | Open message in Spam and inspect Gmail's warning banner. | Mark *Not Spam* or add a narrow filter for that specific trusted sender. |
| **10** | OTP emails never arrive (*Dropped* in Cloudflare). | Origin sender enforces strict DMARC `p=reject` incompatible with forwarding. | Check **Activity log** in Cloudflare for *Dropped* status. | Register critical accounts exhibiting this behavior under native personal Gmail. |
| **11** | Sending fails with Resend `429 Too Many Requests`. | Resend Free Tier limit (100/day or 3,000/month) reached. | Inspect *Usage analytics* in the Resend dashboard. | Wait for the 24-hour quota reset or temporarily upgrade if volume is legitimate. |
| **12** | Hitting *Reply* defaults to your personal Gmail address. | Dynamic reply behavior is not enabled in Gmail. | Open *Settings -> Accounts and Import*. | Select *Reply from the same address the message was sent to*. |
| **13** | Test emails sent to yourself do not appear in Inbox. | Gmail deduplicates messages with identical `Message-ID`s. | Check **Sent Mail** or **All Mail**. | Send test messages from an entirely separate third-party email account. |
| **14** | Resend DNS records remain stuck *Unverified*. | *Double-domain bug* from entering full FQDNs manually in Cloudflare. | `dig resend._domainkey.farelghozali.dev.farelghozali.dev TXT` | Enter short hostnames only (`resend._domainkey`, `rsend`, `send`). |
| **15** | Infinite bounce storm (*Forwarding Loop*). | Routing rule forwards mail back into the same domain. | Inspect repeating `Received:` hops in the bounce header. | Remove any destination address pointing back to `@farelghozali.dev`. |

---

## Long-Term Operations, Key Rotation & Exit Strategy

### Maintenance Schedule

* **Ad-Hoc:** Rotate your Resend API key immediately upon any suspected credential exposure or unexpected log activity.
* **Monthly:** Review Cloudflare Email Routing logs and Resend *Usage analytics* to stay comfortably below the 100/day cap.
* **Quarterly:** Inspect aggregate XML reports under `Domain/DMARC` to confirm zero legitimate failures before escalating DMARC from `p=none` to `p=quarantine` and finally `p=reject`.
* **Annually:** Verify registrar auto-renewal billing status, card expiration dates, and DNSSEC health.

### Zero-Downtime Resend API Key Rotation

Rotate outbound SMTP credentials without interrupting mail delivery:

1. Open [Resend](https://resend.com) -> **API Keys** -> mint a new key scoped to **Sending access** for your domain (e.g., `Gmail-SMTP-2027`).
2. In Gmail -> **Settings -> Accounts and Import** -> click **edit info** on `contact@farelghozali.dev` (and any other *Send mail as* alias).
3. On the SMTP credentials step, replace **Password** with the new API key and click **Save Changes**.
4. Send an outbound test email to an external account to confirm delivery succeeds.
5. Once verified, return to the Resend dashboard and **Delete / Revoke** the old API key.

### Exit Strategy: Migrating to Full Paid Mail Hosting

Because every component is decoupled, migrating to a dedicated paid mailbox provider (such as Fastmail, Proton Mail, or Google Workspace) incurs minimal friction:

1. **T-24 Hours:** Lower the TTL of all email-related `MX` and `TXT` records in Cloudflare DNS to **300 seconds (5 minutes)**.
2. Register your domain with the new mail host and complete domain ownership verification.
3. Publish the new provider's **DKIM** records in Cloudflare DNS.
4. Disable **Cloudflare Email Routing**, delete Cloudflare's 3 MX records, and add the new provider's MX records.
5. Update the root `@` **SPF TXT** record to include the new provider (removing `include:_spf.mx.cloudflare.net`).
6. Monitor inbound and outbound delivery for 24–48 hours.
7. Remove Resend's DNS delegations (`CNAME rsend`, `CNAME send`, `TXT resend._domainkey`), revoke the Resend API key, and remove the *Send mail as* entry in personal Gmail.
8. Restore Cloudflare DNS TTLs to **Auto**. Your historical archive remains safely preserved in your personal Gmail mailbox.

---

## Forward Compatibility: Headless Contact Form Integration

This DNS layout supports static portfolio sites and serverless contact forms out of the box:

* **Static `mailto:` Links:** Any `mailto:contact@farelghozali.dev` link works immediately once Cloudflare Email Routing is live.
* **Serverless Contact Forms (Cloudflare Workers + Resend REST API):** When upgrading from `mailto:` to a backend contact endpoint:
  1. **Zero DNS Changes:** The verified DKIM key and `rsend`/`send` delegations already cover Resend REST API traffic.
  2. **Credential Isolation:** Mint a **separate Resend API key** dedicated to the Worker (never reuse Gmail's SMTP key), scoped strictly to *Sending access* for your domain.
  3. **Worker Secrets:** Store the token via `wrangler secret put RESEND_API_KEY`, then dispatch `POST` requests to `https://api.resend.com/emails` using `from: "contact@farelghozali.dev"` with 100% DMARC compliance.

---

## Post-Deployment Checklist (Day+1 & Day+14)

- [ ] **Day+1:** External inbound test email lands cleanly in Gmail under the expected label filter.
- [ ] **Day+1:** Outbound reply and fresh compose from `contact@farelghozali.dev` arrive without any `"via gmail.com"` tag.
- [ ] **Day+1:** Gmail **Show original** and CLI checks (`dig`, `openssl`, `swaks`) confirm `SPF PASS`, `DKIM PASS`, `DMARC PASS`, and `Verify return code: 0 (ok)`.
- [ ] **Day+1:** DNSSEC is active across Cloudflare and registrar; *Registrar Transfer Lock* is enabled.
- [ ] **Day+14:** Aggregate DMARC reports (`Domain/DMARC`) show zero unexpected failures; ready to step up enforcement to `p=quarantine;` and then `p=reject;`.
