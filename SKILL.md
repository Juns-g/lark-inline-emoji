---
name: lark-inline-emoji
description: Install, configure, update, verify, recover after Lark auto-updates, or uninstall the lark-inline-emoji plugin for macOS Lark / Feishu Desktop. Use when a user asks an AI agent to set up inline emoji (tag=10) favorites or local emoji/sticker catalogs in official Lark / Feishu Desktop, coexist with lark-emoji-kit, recover plugins after a Lark update, or troubleshoot "Page error" / macOS App Management TCC permissions.
---

# lark-inline-emoji (AI Agent Playbook)

This skill guides an AI coding agent through installing and maintaining **lark-inline-emoji** on macOS **Lark / Feishu Desktop** (`/Applications/Lark.app`).

## Non-Negotiable Safety Rules

1. **Never modify `Contents/Info.plist`**: Modifying `Info.plist` breaks the outer Apple Developer ID code signature and causes macOS TCC to revoke Screen Recording / Keychain access. `tools/asar_patch.py` never touches `Info.plist`.
2. **Always clear `com.apple.quarantine` AND never patch an unlaunched fresh/updated `Lark.app`**: `lark-api.asar` is a sealed resource inside `Lark Framework.framework/_CodeSignature/CodeResources`. While modifying it leaves the outer shallow signature (`codesign --verify /Applications/Lark.app`) valid, deep Gatekeeper verification fails. This triggers **"“飞书”已损坏，无法打开"** / **"Lark is damaged and can't be opened"** in TWO cases:
   - `/Applications/Lark.app` still carries `com.apple.quarantine` (downloaded via Chrome/Safari/Arc) — `tools/asar_patch.py` automatically runs `xattr -drs com.apple.quarantine` before writing and aborts if quarantine remains.
   - **Known issue with background auto-reinject watcher**: Modern macOS `syspolicyd` runs a full `BundleIntegrity` scan on the **first launch** of every newly updated `Lark.app` build even WITHOUT `com.apple.quarantine`. If a background watcher patches `lark-api.asar` before the user opens the updated Lark once, Gatekeeper kills it on first launch. Therefore **background auto-reinject is disabled by default (opt-in only)**; after any Lark update/reinstall (or if Lark currently has a pending update waiting to apply on restart), the user MUST open the unpatched Lark once normally before asking AI to re-inject or running `lark-reinject`.
3. **Never bypass macOS TCC (`SystemPolicyAppBundles`)**: Writing inside `/Applications/Lark.app` requires macOS **App Management** permission. Remote sessions (`ssh`, background daemons without TCC grant) fail with `Operation not permitted` — this is expected OS security behavior.
   - Check authorized executables first with `tccutil list -s SystemPolicyAppBundles`.
   - If the current agent session lacks permission, either trigger an already-authorized LaunchAgent (`watch.py` automatically picks an authorized `python3` from `tccutil`) or ask the user to run the single install command once in their local GUI Terminal (which pops the native macOS consent dialog).
4. **Respect the `640 KiB` preload size ceiling**: Lark Desktop's `ShellAPI` preload loader truncates `lark-api-injected.js` at `704 KiB` (`0xB0000` = `720,896` bytes), causing V8 `SyntaxError` and "Page error" ("提示页面异常").
   - Always use `tools/catalog_builder.py` (keeps embedded base64 `<= 48 KiB` while writing full catalogs to `~/.lark-inline-emoji/live-data.json`) and `tools/asar_patch.py` (enforces `MAX_INJECTED_JS_BYTES = 655,360` bytes).
   - Never manually inline large sticker catalogs into `lark-api-injected.js`.
5. **Keep personal & private data outside Git**: Store user favorites and catalog JSONs exclusively under `~/.lark-inline-emoji/` (`favorites.json`, `catalogs/*.json`). Never commit them into this repository.
6. **Respect Feishu's two emoji systems**:
   - **Inline emojis (`tag=10`)**: numeric or short string keys (e.g. `DULLSTARE`, `7000000000000000001`). Insertable multiple times inline with text; supported in Favorites and `kind: "inline"` catalogs.
   - **Stickers**: `v2_` / `v3_` / `img_` image keys or image filenames. Only belong in `kind: "sticker-image"` catalogs (copied as PNG for `⌘V` paste); never add them as inline favorite keys.
7. **Avoid TCC-protected clone paths**: Clone the repo into a clean working directory such as `~/.local/src/lark-inline-emoji` or `~/work/code/lark-inline-emoji`, NOT `~/Documents/`, `~/Desktop/`, or `~/Downloads/`.

---

## Workflow 1: Fresh Install (and Coexistence with `lark-emoji-kit`)

```bash
# 1. Clone (or update existing checkout)
git clone https://github.com/Juns-g/lark-inline-emoji.git ~/.local/src/lark-inline-emoji
cd ~/.local/src/lark-inline-emoji

# 2. Dry-run preflight (read-only: verifies Lark.app path, backup, size budget & coexistence)
python3 tools/install.py --dry-run

# 3. Install into /Applications/Lark.app
#    Use --reapply-all if ~/.lark-emoji-kit is also installed so both coexist cleanly.
if [ -f "$HOME/.lark-emoji-kit/app/tools/patch.py" ]; then
  python3 tools/install.py --reapply-all
else
  python3 tools/install.py
fi

# 4. Install the one-command CLI helper (~/.local/bin/lark-reinject)
#    Do NOT install --install-watcher by default (auto-reinject currently has a known
#    macOS Gatekeeper first-launch race; watcher is strictly opt-in and notify-only by default).
python3 tools/install.py --install-cli
```

Before running step 3, check with the user whether Lark Desktop currently has a pending update waiting to install on restart; if so, have them update and launch the unpatched Lark once first, then patch.

If step 3 fails with `Permission denied` / `Operation not permitted`:
- Do **not** retry with `sudo` or attempt TCC workarounds.
- Tell the user to grant their Terminal app permission under **System Settings → Privacy & Security → App Management**, then run step 3 once directly in their local macOS Terminal.

---

## Workflow 2: Import Catalogs & Seed Favorites

Before importing a user-supplied JSON file, verify whether its items are inline keys (`kind: "inline"`) or image keys (`kind: "sticker-image"`). See `examples/inline-catalog.example.json` and `examples/sticker-catalog.example.json`.

In v0.3.0 the tabs are `★ 收藏`, `已装词库`, and `市场`. In Favorites, use `+ 导入` and paste rich emoji content from Feishu Docs, Wiki or chats, or paste TSV/CSV/Markdown tables, JSON, or plain keys. For tables, prefer `label`, `key`, and `imageKey` headers. A full catalog can also be saved to `已装词库` via `导入为本地词库` without reinstalling the plugin.

```bash
cd ~/.local/src/lark-inline-emoji

# Import one or more local catalogs or non-CORS HTTPS JSON URLs (copied to ~/.lark-inline-emoji/catalogs/)
python3 tools/install.py --add-catalog /path/to/inline-catalog.json --reapply-all
python3 tools/install.py --add-catalog /path/to/emoji-table.tsv --reapply-all
# Or hot-reload live-data.json without patching or restarting Lark (works for non-CORS HTTPS JSON feeds):
lark-reinject --data-only --add-catalog https://stickers.example.com/api/emojis

# Import seed favorites (copied to ~/.lark-inline-emoji/favorites.json)
python3 tools/install.py --import-favorites /path/to/favorites.json --reapply-all
```

Notes:
- Remote catalogs using `"remoteUrl": "https://..."` are cached for 24 hours in `~/.lark-inline-emoji/catalogs/.cache/`. Pass `--no-network` to rebuild offline from cache.
- Large catalogs (for example, thousands of stickers) are automatically served via `file://~/.lark-inline-emoji/live-data.json` + `live-data.stamp` hot-reload without bloating `lark-api.asar`.

### Subscribe to or build a market

`市场` includes the built-in `公开表情市场`. Use `+ 订阅链接` for an HTTPS registry, catalog, or legacy `emojiData` JSON. `预览/发送` works before installation; installed packs appear under `已装词库` and are stored in the desktop client's cache. Use `刷新` to re-fetch indexes.

```bash
python3 tools/install.py --add-market https://market.example.com/registry.json
python3 tools/install.py --list-markets
python3 tools/install.py --remove-market https://market.example.com/registry.json
python3 tools/market_builder.py --input-dir /path/to/catalogs --out-dir /path/to/market \
  --market-id example --market-name 'Example Market' --scope public --no-network
```

Market configuration writes `markets.json` and rebuilds live data without patching Lark. The builder outputs `registry.json` and `packs/`, with a 300-item cap per pack by default, and emits `probeKeys` on `tenant`-scoped inline packs so the desktop plugin automatically hides packs the current Feishu account cannot send via `im.v1.GetEmojisRequest`. Serve those files as JSON over HTTPS with CORS headers; see `examples/registry.example.json`. Keep private packs off public hosting.

---

## Workflow 3: Post-Install Verification (Mandatory Before Reporting Done)

Always run **both** checks before telling the user installation succeeded:

### 1. Structural & Signature Status
```bash
python3 ~/.lark-inline-emoji/app/tools/install.py --status
```
Confirm all of:
- `"patched": true`
- `"oversized": false` and `"injectedJsBytes" <= 655360`
- `"codesignValid": true` (outer shallow signature intact, preserves macOS TCC)
- `"quarantinePresent": false`
- `"missingPlugins": []`
- If `~/.lark-emoji-kit` exists: `"coexistingPlugins": ["lark-emoji-kit"]`
- Note: When patched, `"sealedResourcesModified": true` and `"gatekeeperSafe": false` are expected truthful indicators (deep bundle verification only passes on an unpatched pristine `lark-api.asar`).

### 2. Live Runtime Verification in Lark Logs
After Lark restarts (wait ~6 seconds), inspect today's Apollo log:
```bash
LOG="$HOME/Library/Application Support/LarkShell/sdk_storage/log/apollo_$(date +%Y.%m%d).log"
tail -n 3000 "$LOG" | grep -a -E "lark-api-injected|RunScript|SyntaxError|lark-inline-emoji" | tail -n 30
```
Confirm:
- Every `RunScriptstart, name=native-resource://sandbox_fs/webcontent/lark-api/lark-api-injected.js` ends with `[ShellAPI]RunScriptend, result=1`.
- **Zero** `[ShellAPI]RunScript script compile failed` or `Uncaught SyntaxError` entries.

---

## Workflow 4: Recovery After Lark Auto-Updates

When Lark Desktop auto-updates, it replaces `lark-api.asar`.

- **Recommended manual / AI flow (safe against macOS Gatekeeper first-launch scan)**:
  1. **First open the newly updated unpatched Lark Desktop normally once** so macOS `syspolicyd` completes first-launch bundle verification.
  2. Then re-run `lark-reinject` (or ask the AI agent to re-inject):
     ```bash
     lark-reinject --status   # Check plugin, size, watcher & codesign state
     lark-reinject --check    # Quiet check (exit 2 + 1-line warning if missing or oversized)
     lark-reinject            # Re-apply lark-emoji-kit (if installed) + lark-inline-emoji & restart Lark
     ```
- **Optional notify-only watcher (opt-in only; auto-reinject is disabled by default)**:
  - Background auto-reinject currently has a known macOS Gatekeeper first-launch race issue and is **disabled by default** in `v0.3.3+`.
  - Users who previously enabled `--install-watcher` should disable it: `python3 ~/.lark-inline-emoji/app/tools/install.py --uninstall-watcher` (or `lark-reinject --uninstall-watcher`).
  - If a user explicitly opts in to update reminders only, `python3 tools/install.py --install-watcher` installs a **notify-only** LaunchAgent (never writes `lark-api.asar` in the background unless the experimental `--auto-reinject` opt-in flag is explicitly passed; legacy `--run` plists also fall back to notify-only).

---

## Workflow 5: Clean Uninstall

Removes **only** the `/* LARK_INLINE_EMOJI_START */ ... /* LARK_INLINE_EMOJI_END */` block, preserving `lark-emoji-kit` and `Info.plist`:

```bash
python3 ~/.lark-inline-emoji/app/tools/install.py --uninstall-watcher
python3 ~/.lark-inline-emoji/app/tools/install.py --uninstall
rm -f ~/.local/bin/lark-reinject
```

(User data under `~/.lark-inline-emoji/` is kept unless the user explicitly asks to delete it.)

---

## Troubleshooting

| Symptom | Likely Cause | Fix |
|---|---|---|
| macOS dialog `"“飞书”已损坏，无法打开"` / `"Lark is damaged and can't be opened"` (citing Chrome/Safari download OR `"downloaded on an unknown date"`) | Either `/Applications/Lark.app` carries `com.apple.quarantine`, OR a background watcher patched `lark-api.asar` on a freshly updated Lark build before its first launch (`syspolicyd` full `BundleIntegrity` scan) | Do NOT trash or reinstall Lark. Run in local terminal: 1) `python3 ~/.lark-inline-emoji/app/tools/install.py --uninstall-watcher`, 2) `xattr -dr com.apple.quarantine /Applications/Lark.app` (with `sudo` if root-owned), 3) `python3 ~/.lark-inline-emoji/app/tools/install.py --uninstall --no-restart`, 4) `codesign --verify --deep --strict /Applications/Lark.app && open -a /Applications/Lark.app`. If deep verify passes (`valid on disk`) yet launch still hits a cached `syspolicyd` rejection, reboot macOS (or APFS-clone replace `/Applications/Lark.app` to refresh inode and re-register LaunchServices), open unpatched Lark once, then re-inject. |
| `Permission denied` / `Operation not permitted` writing `lark-api.asar` | macOS App Management TCC blocked remote/unauthorized process | Run `lark-reinject` or `python3 tools/install.py --reapply-all` in a local GUI Terminal granted **System Settings → Privacy & Security → App Management** |
| Lark shows "提示页面异常" / "Page error" after patching | `lark-api-injected.js` exceeded Lark's `704 KiB` (`0xB0000`) preload ceiling | Update to `v0.2.0+` and re-run `lark-reinject` (bounds embedded payload to `<= 48 KiB` and enforces `640 KiB` max total size) |
| Plugin disappears after Lark restart | Lark auto-updated and replaced `lark-api.asar` | Let the updated unpatched Lark open once normally first, then run `lark-reinject` (or ask AI to re-inject) |
| Key rejected when adding favorite | Key starts with `v2_`, `v3_`, or `img_` (sticker image key, not inline emoji key) | Put sticker keys in a `kind: "sticker-image"` catalog JSON instead of inline Favorites |
| Tests / local verification | Verify patcher & in-app logic before installing | Run `npm test` (`python3 -m unittest` + `node --test`) |
