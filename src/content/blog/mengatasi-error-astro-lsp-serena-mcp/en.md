---
title: "Fixing Astro LSP Startup Failure in Serena MCP Server"
description: "Root-cause analysis of IsADirectoryError in Serena MCP's Astro Language Server (rglob *.astro) with a minimal patch, re-apply script, and workarounds."
pubDate: 2026-12-06
lang: "en"
slug: "fixing-astro-lsp-startup-failure-serena-mcp"
tags: ["mcp", "serena", "astro", "lsp", "typescript", "debugging", "python", "linux"]
draft: false
---

When following the guide on [connecting Web AI clients (Gemini, ChatGPT, Claude) to a local codebase via Serena MCP](/en/blog/menghubungkan-gemini-web-ke-codebase-lokal-serena-mcp/) in a repository containing **Astro** code (either a standalone Astro app or a monorepo with an Astro frontend subdirectory), you may encounter a deceptive startup failure: the `uvicorn` HTTP server reports `Application startup complete`, yet seconds later language server initialization crashes completely.

This failure is not caused by Cloudflare Tunnel or OS-level networking. Instead, it stems from a bug in how Serena discovers `.astro` source files once Astro's `.astro/` cache directory has been generated on disk.

---

## Symptoms & Failure Chain

Running Serena MCP Server in Streamable HTTP mode:

```bash
serena start-mcp-server \
  --transport streamable-http \
  --host 127.0.0.1 \
  --port 8001 \
  --project /absolute/path/to/project
```

Initially prints `Application startup complete` and `Uvicorn running on http://127.0.0.1:8001`, followed roughly three seconds later by:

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

Inspecting Serena's session logs under `~/.serena/logs/<date>/mcp_*.txt` reveals the underlying Python `IsADirectoryError`:

```python
Traceback (most recent call last):
  File ".../solidlsp/language_servers/astro_language_server.py", line 355, in _ensure_astro_files_indexed_on_ts_server
    with self._ts_server.open_file(astro_file) as file_buffer:
  File ".../solidlsp/ls.py", line 1441, in open_file
    fb = LSPFileBuffer(abs_path=absolute_file_path, ...)
  ...
  File ".../solidlsp/ls_utils.py", line 505, in read_file
    with open(file_path, encoding=encoding) as inp_file:
IsADirectoryError: [Errno 21] Is a directory: '/absolute/path/to/project/frontend-astro/.astro'
```

The failure cascades across the entire language server manager:

```mermaid
flowchart TD
    A["_find_all_astro_files()<br/>Calls repo.rglob('*.astro')"] --> B["Matches generated directory<br/>frontend-astro/.astro/"]
    B --> C["_ensure_astro_files_indexed_on_ts_server()<br/>Opens path as a text file"]
    C --> D["FileUtils.read_file()<br/>Raises IsADirectoryError"]
    D --> E["AstroCompanionPreparationError &<br/>LanguageServerManagerInitialisationError"]
    E --> F["init_project_services task aborts<br/>All LSP backends shut down"]
```

> [!WARNING] Impact on Polyglot & Monorepo Projects
> Even though `uvicorn` stays alive on port `8001` and other language servers (such as PHP Intelephense or TypeScript) initially start, a single language server failure causes Serena to abort the entire `init_project_services` task. All symbolic tools (`find_symbol`, `replace_symbol_body`, etc.) become unavailable.

---

## Root Cause Analysis

### 1. `Path.rglob("*.astro")` Matches Directories

Inside `solidlsp` (bundled with `serena-agent`, observed on `2.1.1.dev0` installed from the `main` branch of `oraios/serena`), `_find_all_astro_files()` in `solidlsp/language_servers/astro_language_server.py` is implemented as:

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

Three conditions combine to trigger the crash:

1. **`rglob` returns both files and directories:** Python's `pathlib.Path.rglob("*.astro")` yields every filesystem entry ending in `.astro`, regardless of whether it is a file or directory.
2. **Astro's generated `.astro/` cache folder:** Running `astro dev` or `astro build` creates an `.astro/` directory containing generated type definitions and content metadata (`types.d.ts`, `content.d.ts`, `settings.json`).
3. **Root-only dotfile check:** `not relative.startswith(".")` only filters out `.astro/` when it sits directly at the repository root. When Astro lives inside a subdirectory (such as `frontend-astro/.astro` or `apps/web/.astro`), the relative path does not start with `.`, passes the filter, and is handed to the companion TypeScript server as a source file.

### 2. Internal Inconsistency in `AstroLanguageServer`

Notably, the very same `AstroLanguageServer` class defines `is_ignored_dirname()` and explicitly lists `".astro"` among ignored directories:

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

However, `_find_all_astro_files()` performs a raw `rglob()` traversal without consulting `is_ignored_dirname()` or verifying that each matched path is actually a file.

### 3. Why It May Not Reproduce on Every Machine

Because the trigger is a **project filesystem state** rather than an OS quirk:

- If `astro dev` or `astro build` has never been run on a machine, the `.astro/` cache directory does not exist yet and Serena starts without errors.
- If the Astro app sits directly at the repository root, `relative.startswith(".")` catches `.astro`.
- Different `serena-agent` builds (e.g., `2.1.1.dev0` from `git main` vs. pinned stable releases) may differ in how Astro files are enumerated.

---

## Evaluating Fix Alternatives

| Approach | Pros | Cons | Recommended? |
| :--- | :--- | :--- | :--- |
| **Add an `is_file()` guard in `_find_all_astro_files()`** | Minimal, surgical, skips all `*.astro` directories without side effects. | Overwritten upon `uv tool upgrade serena-agent`. | **Yes (Primary)** |
| **Delete or rename `.astro/`** | Requires no code edits. | Automatically recreated on every `astro dev` / `astro build` run. | No |
| **Add `ignored_paths` in `.serena/project.yml`** | Uses official project config. | `_find_all_astro_files()` uses raw `rglob` and ignores `ignored_paths`. | No |
| **Remove `astro` from `language_servers` in `.serena/project.yml`** | Server starts immediately without patching. | Disables all LSP and symbolic navigation features for `.astro` files. | Temporary workaround only |
| **File an upstream bug report on `oraios/serena`** | Permanent fix in future releases. | Takes time to merge and release. | **Yes (Complementary)** |

---

## Step-by-Step Fix & Verification

### 1. Apply the `is_file()` Patch to `astro_language_server.py`

Locate the active `astro_language_server.py` file inside your `uv` tool environment using the Python interpreter referenced by your `serena` executable:

```bash
SERENA_PY="$(head -n 1 "$(which serena)" | sed 's/^#!//')"
"$SERENA_PY" -c "import solidlsp.language_servers.astro_language_server as m; print(m.__file__)"
```

Open the printed file and add `if not astro_file.is_file(): continue` inside `_find_all_astro_files()`:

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

### 2. Verify Server Startup & MCP Endpoint

Restart the Serena MCP Server:

```bash
serena start-mcp-server \
  --transport streamable-http \
  --host 127.0.0.1 \
  --port 8001 \
  --project /absolute/path/to/project
```

Confirm that language server initialization completes cleanly:

```text
INFO ... serena.lsp.lsp_backend:stop:336 - Language server initialization completed in 6.062 seconds
INFO ... uvicorn.error:_log_started_message:234 - Uvicorn running on http://127.0.0.1:8001
```

Verify the local Streamable HTTP endpoint from another terminal:

```bash
curl -i http://127.0.0.1:8001/mcp
```

Receiving **`HTTP/1.1 406 Not Acceptable`** with the JSON-RPC message `"Not Acceptable: Client must accept text/event-stream"` confirms that the MCP endpoint and all configured language servers (including Astro LSP and its companion TypeScript server) are operational.

---

## Persisting the Patch Across `uv tool upgrade`

> [!WARNING] Upgrades Overwrite Site-Packages
> Because this patch modifies a file inside `uv`'s managed `site-packages` directory, running `uv tool upgrade serena-agent` or `uv tool install --force` will overwrite the package and revert the fix.

Save the following helper script (for example as `~/bin/patch-serena-astro.sh` or `scripts/patch-serena-astro.sh`) to re-apply the patch automatically after upgrades:

```bash
#!/usr/bin/env bash
set -euo pipefail

SERENA_BIN="$(command -v serena || true)"
if [[ -z "$SERENA_BIN" ]]; then
  echo "Error: 'serena' binary not found in PATH." >&2
  exit 1
fi

SERENA_PY="$(head -n 1 "$SERENA_BIN" | sed 's/^#!//')"
TARGET="$("$SERENA_PY" -c 'import solidlsp.language_servers.astro_language_server as m; print(m.__file__)')"

if [[ ! -f "$TARGET" ]]; then
  echo "Error: target file not found: $TARGET" >&2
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
    print("Patch is already applied.")
elif old in content:
    target.write_text(content.replace(old, new, 1), encoding="utf-8")
    print(f"Successfully patched: {target}")
else:
    print("Pattern mismatch; Serena's implementation may have changed. Inspect manually.", file=sys.stderr)
    sys.exit(2)
PY
```

Make the script executable and run it:

```bash
chmod +x scripts/patch-serena-astro.sh
./scripts/patch-serena-astro.sh
```

---

## Quick Workaround & Upstream Bug Report Template

### Code-Free Workaround (When Astro LSP Is Not Needed)

If you are working in a polyglot monorepo (such as a Go or Laravel backend paired with an Astro frontend) and only need symbolic navigation for the backend, remove `astro` from `language_servers` in `.serena/project.yml`:

```yaml
language_servers:
  - php
  - typescript
  # Temporarily omit or comment out 'astro'
```

### Upstream Bug Report Template (`oraios/serena`)

To help get this fixed upstream in [oraios/serena](https://github.com/oraios/serena/issues), you can submit the following report:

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

With the `is_file()` guard in place, Serena MCP Server reliably indexes `.astro` components alongside its companion TypeScript server, keeping the [Web AI to local codebase via Serena MCP](/en/blog/menghubungkan-gemini-web-ke-codebase-lokal-serena-mcp/) workflow and terminal coding agents like OpenCode running smoothly.
