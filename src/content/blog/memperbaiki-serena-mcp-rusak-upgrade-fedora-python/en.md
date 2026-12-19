---
title: "Fixing Broken Serena MCP After Upgrading Fedora 44 to 45 (Python 3.14 → 3.15)"
seoTitle: "Fix Serena MCP After Fedora 44→45 Upgrade"
description: "Technical post-mortem on Serena MCP breaking after Fedora 44 to 45 upgrade: PEP 405 pyvenv.cfg mechanics, Python 3.14 vs 3.15 site-packages mismatch, and uv pinning."
pubDate: 2026-12-13
updatedDate: 2026-12-19
lang: "en"
slug: "fixing-broken-serena-mcp-after-fedora-python-upgrade"
tags: ["mcp", "serena", "fedora", "linux", "python", "uv", "pipx", "debugging"]
draft: false
---

After setting up [Serena MCP Server on Fedora Linux to connect Web AI clients to a local codebase](/en/blog/connect-web-ai-local-codebase-serena-mcp/), the entire agentic coding workflow ran smoothly—until performing a major distribution upgrade from **Fedora 44 to Fedora 45**. Once the workstation rebooted and `serena start-mcp-server` was invoked again, startup crashed immediately with `ModuleNotFoundError: No module named 'serena'`, while `uv tool list` reported corrupted tool environment metadata.

This failure is neither a bug in Serena nor a broken `uv` release. Rather, it is a structural consequence of how **PEP 405 virtual environments** (`pyvenv.cfg`) interact with Linux system interpreter symlinks when a distribution upgrade bumps the default Python minor version from **3.14 to 3.15**. This post-mortem documents the forensic timeline, dissects the root cause down to CPython `sysconfig` path resolution, provides the verified recovery steps, and establishes a post-upgrade audit workflow to prevent fragile "snowflake systems."

---

## Executive Summary & Incident Context

Serena (`serena-agent`) is installed as a **uv tool**—an isolated virtual environment (`venv`) located at `~/.local/share/uv/tools/serena-agent/` with executable entry points symlinked into `~/.local/bin/serena`. When originally provisioned on Fedora 44, `uv` built that virtual environment against the system **Python 3.14** interpreter, creating `bin/python` inside the venv not as a standalone copy, but as a symbolic link pointing to `/usr/bin/python3`.

During the Fedora 44 to Fedora 45 upgrade:

1. The system Python package was upgraded from **3.14 to 3.15** (`python3-3.15.2-1.fc45`).
2. The `/usr/bin/python3` symlink flipped to `python3.15`, and `/usr/bin/python3.14` was removed from the system.
3. Without modifying a single file inside `~/.local/share/uv/tools/serena-agent/`, Serena's venv silently began executing **CPython 3.15.2**, while all installed packages remained under `lib/python3.14/site-packages/`—a directory CPython 3.15 never searches.

> [!IMPORTANT] Why Reinstalling on Python 3.15 Is Not the Fix
> `serena-agent` (across local metadata, PyPI, and upstream `main`) enforces `Requires-Python: <3.15,>=3.11`. Attempting to install it on Python 3.15 is rejected by `uv`'s dependency resolver or risks C-API/ABI incompatibility in native extension wheels. The proper fix is installing **parallel Python 3.14** on Fedora 45 and rebuilding Serena's venv pinned explicitly to that interpreter.

---

## Forensic Incident Timeline (2026-12-13)

All timestamps below occurred on **2026-12-13** in **WIB (UTC+7)** and were reconstructed directly from system logs (`/var/log/dnf.log`, `/var/log/dnf5.log`, `rpm` `INSTALLTIME` records, `~/.zsh_history`, and `stat` file metadata).

### 1. Chronological Log

| Time (WIB) | Technical Event | Forensic Evidence Source |
| :--- | :--- | :--- |
| **11:16:33** | `dnf-3 system-upgrade upgrade` executed, initiating the Fedora 44 to 45 migration. | `/var/log/dnf.log` |
| **11:17:12** | Release identity package `fedora-release-identity-workstation-45` installed. | `rpm` `INSTALLTIME` |
| **11:21:33** | `python3-3.15.2-1.fc45` installed; `/usr/bin/python3` switched to `python3.15`. | `rpm` `INSTALLTIME` |
| **After 11:21** | `/usr/bin/python3.14` removed. Serena's venv now executes CPython 3.15.2 while packages remain in `lib/python3.14/site-packages/`. | Venv filesystem inspection |
| **18:12:39** | Executing `serena start-mcp-server --transport streamable-http --host 127.0.0.1 --port 8001 --project .../palimpsest` failed at startup. | `~/.zsh_history` |
| **18:13:30** | Opened an `opencode` CLI session to isolate and diagnose the failure. | `~/.zsh_history` |
| **18:14:00** | Initial triage: `command -v serena` located the binary, but `serena --help` threw `ModuleNotFoundError`. | Diagnostic session transcript |
| **18:15 – 18:26** | Audited `pyvenv.cfg`, inspected `sysconfig.get_paths()['purelib']`, checked `uv tool list`, verified `Requires-Python` bounds across local/PyPI/upstream, and queried DNF for `python3.14`. | Diagnostic session transcript |
| **18:26:37 – 18:26:39** | `sudo dnf install python3.14` installed `python3.14-libs`, `python3.14` (`3.14.10-2.fc45`), and `python3.14-tkinter`. | `/var/log/dnf5.log`, `rpm` |
| **18:27:09** | Rebuilt Serena's venv pinned to `--python 3.14`; `pyvenv.cfg` confirmed at `version_info = 3.14.10`. | `stat` `pyvenv.cfg` |
| **18:27:10** | Entry points `~/.local/bin/serena`, `serena-agent`, and `serena-hooks` regenerated. | `stat` symlinks |
| **18:27:20** | Re-ran `serena start-mcp-server ...`; MCP server initialized cleanly. | `~/.zsh_history` |
| **19:42:38** | Subsequent `serena start-mcp-server` session operated normally. | `~/.zsh_history` |

### 2. Step-by-Step Investigation Sequence

1. **Shell `PATH` Verification:** Running `command -v serena` returned `/home/username/.local/bin/serena`, ruling out a missing binary or broken interactive shell `PATH`.
2. **Execution Failure Isolation:** Running `serena --help` raised `ModuleNotFoundError: No module named 'serena'`, shifting focus from executable lookup to Python interpreter/module resolution.
3. **Venv Structure Inspection:** Inside `~/.local/share/uv/tools/serena-agent/`, `bin/python` symlinked to `/usr/bin/python3`, `pyvenv.cfg` recorded `version_info = 3.14.10`, and installed packages sat under `lib/python3.14/`.
4. **Interpreter Search Path Confirmation:** Executing `~/.local/share/uv/tools/serena-agent/bin/python --version` printed `Python 3.15.2`, and `sysconfig.get_paths()['purelib']` resolved to `lib/python3.15/site-packages`, confirming the minor-version mismatch.
5. **`uv` Tool Metadata Audit:** Running `uv tool list` failed with `Failed find package 'serena-agent' in tool environment`, confirming `uv`'s internal metadata lookup was equally broken.
6. **Python Version Bounds Verification:** `Requires-Python` in local `.dist-info`, PyPI (`2.1.0`), and upstream `main` (`pyproject.toml`) all enforced `<3.15,>=3.11`.
7. **DNF Repository Check & Architectural Decision:** Fedora 45 repositories provided parallel `python3.14` (`3.14.10-2.fc45`), leading to the decision to pin Serena explicitly to Python 3.14 rather than forcing Python 3.15.

### 3. Historical Upgrade Pattern

Inspecting `/var/log/dnf.log` also revealed prior `system-upgrade` invocations on **2026-08-13** and **2026-08-22**. Because major distribution upgrades occur periodically on this workstation, any Python virtual environment bound to `/usr/bin/python3` carries a recurring structural failure mode whenever Fedora advances its default Python minor release.

---

## System Environment & Diagnostic Artifacts

| Component | Verified Value / Version |
| :--- | :--- |
| **OS Distribution** | Fedora Linux 45 (Workstation Edition) |
| **System Default Python** | `3.15.2` (`/usr/bin/python3 -> python3.15`) |
| **Parallel Python 3.14 (DNF)** | `python3.14 3.14.10-2.fc45` (available in official Fedora 45 repos) |
| **Package / Tool Managers** | `uv 0.13.13`, `pipx 1.19.3` |
| **Installed Serena Package** | `serena-agent 2.1.1.dev0` (Git commit `ea2578f`) |
| **Tool Venv Location** | `~/.local/share/uv/tools/serena-agent/` |
| **Venv Interpreter Symlinks** | `bin/python -> /usr/bin/python3`, `bin/python3 -> python`, `bin/python3.14 -> python` |

### Comparing `pyvenv.cfg` Before and After Recovery

Notably, the contents of `~/.local/share/uv/tools/serena-agent/pyvenv.cfg` **before** recovery:

```ini
home = /usr/bin
implementation = CPython
uv = 0.13.13
version_info = 3.14.10
include-system-site-packages = false
```

Are **byte-for-byte identical** to `pyvenv.cfg` **after** recovery:

```ini
home = /usr/bin
implementation = CPython
uv = 0.13.13
version_info = 3.14.10
include-system-site-packages = false
```

The fact that `pyvenv.cfg` remained completely unchanged while runtime execution broke entirely highlights a subtle detail of PEP 405 initialization in CPython.

---

## Observed Symptoms & Why Two Different Errors Appear

### 1. Interactive Shell Manifestation (`ModuleNotFoundError`)

In an interactive shell where `~/.local/bin` is present in `$PATH`, the `serena` wrapper script resolves and executes, only to fail on line 4 when importing the package:

```text
$ command -v serena
/home/username/.local/bin/serena

$ serena --help
Traceback (most recent call last):
  File "/home/username/.local/bin/serena", line 4, in <module>
    from serena.cli import top_level
ModuleNotFoundError: No module named 'serena'
```

### 2. Tool Management Failure in `uv`

Querying installed tools via `uv` fails because `uv` inspects the wrong `site-packages` tree:

```text
$ uv tool list
Failed find package `serena-agent` in tool environment
```

### 3. Why MCP Clients and Editors Sometimes Report `command not found`

Depending on how the process is spawned, the exact same underlying venv breakage can present as two distinct symptoms:

1. **`ModuleNotFoundError` (Interactive Shell Context):** `~/.local/bin/serena` is found on `$PATH`, invoked via its shebang (`#!/home/username/.local/share/uv/tools/serena-agent/bin/python`), and fails when CPython 3.15 executes `import serena`.
2. **`command not found` / `ENOENT` (MCP Client, GUI Editor, or Background Service Context):** Many desktop MCP clients and background daemons launch with a minimal `$PATH` (often `/usr/local/bin:/usr/bin:/bin`, omitting `~/.local/bin`) or inherit stale pre-upgrade environment caches. When `~/.local/bin` is absent from the caller's `$PATH`, the OS fails to locate the symlink at all and reports `command not found`.

Never stop troubleshooting at a `command not found` label—always verify binary resolution with `command -v`, inspect the script shebang, and resolve the target of `bin/python`.

### 4. Artifacts Proving the Directory Mismatch

Three diagnostic commands directly prove why CPython fails to locate modules that are still intact on disk:

```text
$ ls -d ~/.local/share/uv/tools/serena-agent/lib/python*/
/home/username/.local/share/uv/tools/serena-agent/lib/python3.14/

$ ~/.local/share/uv/tools/serena-agent/bin/python --version
Python 3.15.2

$ ~/.local/share/uv/tools/serena-agent/bin/python -c "import sysconfig; print(sysconfig.get_paths()['purelib'])"
/home/username/.local/share/uv/tools/serena-agent/lib/python3.15/site-packages
```

---

## First Principles Analysis: PEP 405, Symlink Indirection, and `sysconfig`

Tracing CPython startup down to **PEP 405 (Python Virtual Environments)** explains why minor version upgrades silently break system-linked environments:

```mermaid
flowchart TD
    A["1. Initial Setup on Fedora 44<br/>uv tool install serena-agent"] --> B["Venv Built with CPython 3.14<br/>- pyvenv.cfg: home = /usr/bin, version_info = 3.14.10<br/>- Packages & cp314 wheels in lib/python3.14/site-packages/<br/>- bin/python symlinked -> /usr/bin/python3"]
    B --> C["2. Distro Upgrade Fedora 44 -> 45<br/>dnf-3 system-upgrade upgrade"]
    C --> D["System Interpreter Replacement<br/>- python3-3.15.2-1.fc45 installed<br/>- /usr/bin/python3 repointed to /usr/bin/python3.15<br/>- /usr/bin/python3.14 removed"]
    D --> E["3. Post-Upgrade serena Execution<br/>Shebang invokes venv/bin/python"]
    E --> F["CPython 3.15.2 Reads pyvenv.cfg<br/>- Sets sys.prefix to venv root<br/>- Ignores version_info key in pyvenv.cfg<br/>- Derives purelib from compiled sys.version_info (3.15)"]
    F --> G["Path Mismatch & Total Failure<br/>- Searches lib/python3.15/site-packages/ (missing)<br/>- Raises ModuleNotFoundError: No module named 'serena'<br/>- uv tool list fails to read dist-info metadata"]
```

1. **Symlink Indirection (`home = /usr/bin`):** By default, `uv tool` (along with `python -m venv` and `pipx`) does not copy the CPython executable or `libpython3.14.so` into the virtual environment. Instead, `bin/python` is a symbolic link to `/usr/bin/python3`. When `dnf` upgrades the `python3` package, every venv symlink pointing to `/usr/bin/python3` transitively switches to the new CPython binary.
2. **How CPython Processes `pyvenv.cfg` at Startup:** When CPython launches via `.../serena-agent/bin/python`, its path initialization logic (`Modules/getpath.py`) detects `pyvenv.cfg` one directory above `bin/` and sets `sys.prefix` and `sys.exec_prefix` to the venv root. However, the `version_info = 3.14.10` key inside `pyvenv.cfg` is **purely informational metadata for external tooling**—CPython never reads it to determine module search paths.
3. **Compiled Minor Version in `sys.path`:** The `site` and `sysconfig` modules construct `purelib` and `platlib` paths using the running interpreter's compiled-in `sys.version_info.major` and `sys.version_info.minor` (`lib/python3.15/site-packages`). Because virtual environments embed the minor version in their directory layout, **Python venvs are never portable across minor releases**—especially when packages contain native C extensions compiled for a specific ABI tag (`cpython-314-x86_64-linux-gnu.so`).
4. **Cascading Failure in `uv tool list`:** When `uv` inspects `~/.local/share/uv/tools/serena-agent/`, it queries the active interpreter (`bin/python`, now reporting `3.15`) for its `site-packages` path, finds no `serena_agent-*.dist-info` directory there, and reports the tool environment as broken.

---

## Why Reinstalling on Python 3.15 Is Not an Option

A common reflex after an OS upgrade is reinstalling broken CLI tools against the newest system Python. For `serena-agent`, package constraints explicitly forbid Python 3.15.

Cross-source verification at the time of the incident confirmed identical upper bounds across all distribution channels:

| Verification Source | Package Version | `Requires-Python` Constraint |
| :--- | :--- | :--- |
| **Local Metadata (`dist-info`)** | `2.1.1.dev0` (commit `ea2578f`) | `<3.15,>=3.11` |
| **PyPI Latest Release** | `2.1.0` | `<3.15,>=3.11` |
| **Upstream `main` (`pyproject.toml`)** | `HEAD 1d7a44126997` (2026-12-11) | `>=3.11, <3.15` |

Local `.dist-info` metadata likewise lists trove classifiers only up through Python 3.14:

```text
Name: serena-agent
Version: 2.1.1.dev0
Requires-Python: <3.15,>=3.11
Classifier: Programming Language :: Python :: 3.11
Classifier: Programming Language :: Python :: 3.12
Classifier: Programming Language :: Python :: 3.13
Classifier: Programming Language :: Python :: 3.14
```

Running `uv tool install --python 3.15 serena-agent` is immediately rejected by `uv`'s resolver. Forcing installation via `--ignore-requires-python` risks build failures or runtime ABI crashes in native dependencies (`pydantic-core`, `tree-sitter`, and C-extension wheels) that do not yet ship `cp315` wheels or target CPython 3.15 C-API changes.

---

## Verified Recovery Procedure

The clean, deterministic fix is installing **parallel Python 3.14** via Fedora 45's official DNF repositories and rebuilding Serena's `uv` virtual environment explicitly pinned to Python 3.14.

### Step 1 — Install Parallel Python 3.14 on Fedora 45

Fedora ships prior Python minor versions as parallel packages without disturbing `/usr/bin/python3`:

```bash
sudo dnf install python3.14
```

On Fedora 45, this installs `python3.14.x86_64` (`3.14.10-2.fc45` from `updates`) alongside `python3.14-libs` and `python3.14-tkinter`, restoring `/usr/bin/python3.14` while leaving `/usr/bin/python3` pointing to `3.15.2`.

### Step 2 — Rebuild Serena's Venv Pinned to `--python 3.14`

Pass `--force` to overwrite the broken environment cleanly and `--python 3.14` to pin the target interpreter:

**Option A — Pin the exact development Git commit (used on this workstation):**

```bash
uv tool install --force --python 3.14 \
  "git+https://github.com/oraios/serena@ea2578fd3a9e4c6e4ecd6ecabca5b303a5621950"
```

**Option B — Install the latest stable release from PyPI:**

```bash
uv tool install --force --python 3.14 serena-agent
```

> [!WARNING] Critical `uv` Installation Rules
> - **Always pass `--python 3.14` explicitly:** Without it, `uv` may select the default system Python (`3.15.2`) and fail dependency resolution.
> - **Never use `uvx serena-agent` for persistent setups:** `uvx` executes packages inside an ephemeral cache and does not create permanent entry points in `~/.local/bin/serena`. For an MCP server invoked repeatedly by CLI tools or tunnels, persistent `uv tool install` is faster and deterministic.

> [!NOTE] Reminder for Astro Projects (`IsADirectoryError`)
> Because `uv tool install --force` recreates `site-packages` from scratch, any local patches inside `solidlsp`—such as the `astro_file.is_file()` fix for [resolving Astro LSP startup failures in Serena MCP Server](/en/blog/fixing-astro-lsp-startup-failure-serena-mcp/)—will be overwritten. Re-run `patch-serena-astro.sh` after rebuilding if you use Serena on Astro repositories.

### Step 3 — Verify Binary, Symlinks, and Tool Metadata

Confirm that entry points, `uv` metadata, and interpreter symlinks are aligned:

```bash
serena --version
uv tool list
~/.local/share/uv/tools/serena-agent/bin/python --version
readlink -f ~/.local/share/uv/tools/serena-agent/bin/python
```

Expected output after recovery:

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

Notice the critical improvement in the resolved symlink target: previously `bin/python` resolved to `/usr/bin/python3` (which shifts on every distro upgrade), whereas explicit `--python 3.14` pinning resolves directly to `/usr/bin/python3.14`.

---

## Preventative Engineering & Eliminating "Snowflake Systems"

To ensure future Fedora upgrades (such as Fedora 45 to 46) do not silently break Python CLI tools, adopt a post-upgrade audit script and declarative inventory practices.

### 1. Post-`dnf system-upgrade` Venv Audit Script

Run the following audit script immediately after any major OS upgrade to detect broken virtual environments before starting development work:

```bash
#!/usr/bin/env bash
set -euo pipefail

echo "=== 1. System Default Python Version ==="
python3 --version

echo ""
echo "=== 2. uv Tool Venv Integrity Audit (pyvenv.cfg vs bin/python) ==="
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
echo "=== 3. uv & pipx Tool Inventory Health ==="
uv tool list || true
pipx list || true
```

Whenever `cfg` (`version_info` in `pyvenv.cfg`) differs from `actual` (`bin/python --version`), or `target` resolves to the generic `/usr/bin/python3` symlink rather than a minor-pinned interpreter (`/usr/bin/python3.14` or a `uv`-managed build), rebuild that tool immediately with `--force --python <version>`.

### 2. Five Architectural Principles Against Snowflake Systems

1. **Use `uv`-Managed Standalone Python Builds and Override Fedora's `/etc/uv/uv.toml`:** Fedora's RPM `uv` package (`sudo dnf install uv`) ships `/etc/uv/uv.toml` with `python-preference = "system"` and `python-downloads = "manual"`. That policy forces `uv` to bind venvs to `/usr/bin/python3` and prevents automatic `python-build-standalone` downloads. To decouple all `uv` tools permanently from DNF upgrade cycles, create a user-level override in `~/.config/uv/uv.toml`:

   ```toml
   python-preference = "only-managed"
   python-downloads = "automatic"
   ```

   Then migrate Serena's venv from `/usr/bin/python3.14` to a self-contained interpreter under `~/.local/share/uv/python/`:

   ```bash
   uv python install 3.14
   uv tool install --force --python 3.14 --managed-python \
     "git+https://github.com/oraios/serena@ea2578fd3a9e4c6e4ecd6ecabca5b303a5621950"
   ```

   Confirm that `readlink -f ~/.local/share/uv/tools/serena-agent/bin/python` resolves to `~/.local/share/uv/python/cpython-3.14.../bin/python3.14`. Once migrated, Fedora's parallel `python3.14` DNF package is no longer required and future Fedora 45 → 46 upgrades will not disturb Serena.
2. **Never Rely on "Latest Python" for Pinned Tools:** Any CLI tool declaring an upper `Requires-Python` bound must be installed with an explicit `--python <major.minor>` flag.
3. **Maintain a Declarative Tool Inventory:** Record tool names, repository URLs, exact Git commit hashes (`ea2578fd...`), and pinned Python versions in version-controlled dotfiles so workstations remain reproducible rather than bespoke snowflakes.
4. **Separate `PATH` Errors from `sys.path` Mismatches:** Always distinguish executable lookup failures (`command not found`) from interpreter module resolution failures (`ModuleNotFoundError`).
5. **Use Container Isolation for Long-Lived Services:** For persistent MCP deployments, packaging Serena inside a Podman or Docker container pinned to `python:3.14-slim` eliminates host OS Python upgrade coupling altogether.

### 3. Why Two Fedora 44 → 45 Machines Can Behave Differently

Notably, upgrading two Fedora 44 workstations to Fedora 45 does not always produce the same breakage. The difference comes down to **how `uv` was installed** and **whether a local managed Python cache already existed**:

1. **Standalone `uv` (`curl -LsSf https://astral.sh/uv/install.sh | sh`):** Defaults to `python-preference = "managed"` (with no `/etc/uv/uv.toml`). When `uv tool install` runs without `--python`, `uv` first reuses any **already-installed managed interpreter under `~/.local/share/uv/python/`** that satisfies `Requires-Python`. If another tool previously downloaded a managed interpreter (for example, Python 3.12), `serena-agent` automatically binds to `~/.local/share/uv/python/cpython-3.12...` and **survives the Fedora 44 → 45 upgrade completely unscathed**.
2. **Fresh cache or Fedora RPM `uv`:** When `~/.local/share/uv/python/` is empty (or `/etc/uv/uv.toml` enforces `python-preference = "system"`), `uv` falls back to Fedora 44's `/usr/bin/python3` (`3.14`), immediately triggering `ModuleNotFoundError` once Fedora 45 flips `/usr/bin/python3` to `3.15`.

Relying on that implicit fallback creates subtle configuration drift between machines. Setting `python-preference = "only-managed"` in `~/.config/uv/uv.toml` guarantees identical, deterministic behavior across both laptops and desktops.

### 4. Diagnostic Red-Flag Matrix

| Symptom / Terminal Output | Root Cause Diagnosis | Corrective Action |
| :--- | :--- | :--- |
| `ModuleNotFoundError: No module named 'serena'` | Active interpreter minor version does not match `lib/pythonX.Y/site-packages/`. | Check `bin/python --version` and rebuild venv with `--force --python 3.14`. |
| `Failed find package 'X' in tool environment` | `.dist-info` metadata is missing from the new interpreter's `purelib` directory. | Reinstall the tool with `--force --python <supported_version>`. |
| `bin/python --version` ≠ `version_info` in `pyvenv.cfg` | Venv symlink points to `/usr/bin/python3`, which bumped minor version on OS upgrade. | Install the matching parallel Python package and reinstall with `--python`. |
| `Requires-Python` excludes active Python | Package does not yet support the OS's newest Python minor release. | Do not force installation; pin to a parallel Python within `Requires-Python`. |

---

## Rollback & Quick Reference Cheat Sheet

If a newer Serena commit introduces regressions and you need to roll back cleanly to the latest PyPI release on Python 3.14:

```bash
uv tool uninstall serena-agent
uv tool install --python 3.14 serena-agent
```

### One-Page Diagnostic & Recovery Cheat Sheet

```bash
# --- 1. RAPID DIAGNOSIS ---
command -v serena
head -n 1 "$(command -v serena)"
cat ~/.local/share/uv/tools/serena-agent/pyvenv.cfg
~/.local/share/uv/tools/serena-agent/bin/python --version
readlink -f ~/.local/share/uv/tools/serena-agent/bin/python
ls -d ~/.local/share/uv/tools/serena-agent/lib/python*/
uv tool list

# --- 2. RECOVERY (FEDORA 45) ---
sudo dnf install -y python3.14
uv tool install --force --python 3.14 \
  "git+https://github.com/oraios/serena@ea2578fd3a9e4c6e4ecd6ecabca5b303a5621950"

# --- 3. VERIFICATION ---
serena --version
uv tool list
~/.local/share/uv/tools/serena-agent/bin/python --version
```

---

## Frequently Asked Questions (FAQ)

### Why did Serena MCP fail with `ModuleNotFoundError` after upgrading Fedora 44 to Fedora 45?
Fedora 45 upgraded `/usr/bin/python3` from Python 3.14 to Python 3.15.2 and removed `/usr/bin/python3.14`. Because `uv tool` creates `bin/python` as a symlink to `/usr/bin/python3`, Serena's virtual environment silently switched to CPython 3.15, which looks for packages under `lib/python3.15/site-packages/` while Serena's files remained in `lib/python3.14/site-packages/`.

### Why didn't `version_info = 3.14.10` in `pyvenv.cfg` prevent CPython 3.15 from being used?
Under PEP 405, `version_info` inside `pyvenv.cfg` is purely informational metadata for external tools, not an executable selector. Once CPython starts through the `bin/python` symlink, it computes `sys.path` (`purelib`/`platlib`) strictly from its own compiled-in `sys.version_info` (`3.15`).

### Can Serena be reinstalled directly on Python 3.15 in Fedora 45?
No. `serena-agent` metadata across PyPI (`2.1.0`) and upstream `main` specifies `Requires-Python: <3.15,>=3.11`. Installing parallel `python3.14` via `sudo dnf install python3.14` and rebuilding the venv with `uv tool install --force --python 3.14` is the clean, supported fix while keeping Python 3.15 as Fedora 45's default.

### Does this issue also affect `pipx` or other Python virtual environments?
Yes. Any virtual environment created with `uv tool`, `pipx`, or `python -m venv` (without `--copies`) whose `bin/python` symlink resolves to `/usr/bin/python3` will suffer the exact same `site-packages` path mismatch whenever an OS upgrade increments the system Python minor version.

### Should I use `sudo dnf install python3.14` or `uv python install 3.14`?
For immediate post-upgrade recovery on a machine still using Fedora RPM `uv`'s default `/etc/uv/uv.toml`, `sudo dnf install python3.14` works reliably by restoring `/usr/bin/python3.14`. For long-term resilience across future Fedora releases, however, **`uv python install 3.14` paired with `python-preference = "only-managed"` in `~/.config/uv/uv.toml` is superior**, because the interpreter lives inside `~/.local/share/uv/python/` and is completely decoupled from DNF package upgrades or removals.
