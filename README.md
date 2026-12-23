# lark-inline-emoji

Personal **inline emoji (`tag=10`) favorites** & **local material library** plugin for **Lark / Feishu Desktop (macOS)**.

飞书 / Lark 桌面端（macOS）**行内小表情收藏与本地素材库**插件——支持收藏任意行内表情（含隐藏/自定义数字 key）、连续点击混文字插入、从聊天消息一键收藏，以及浏览本地 JSON 素材库。

## Features / 核心能力

- **★ Inline Emoji Favorites / 行内小表情收藏**：
  - Click to insert directly into the active chat composer **without closing the panel** (supports consecutive left-to-right clicks mixed with text, sent as native `tag=10` inline emojis).
  - Supports hidden / custom numeric inline keys (`key` or `key=label`), while rejecting `v2_`/`v3_`/`img_` sticker image keys with a clear hint.
  - Manage mode for clean deletion + JSON export/import backup.
- **Local Material Library / 本地素材库**：
  - Drop custom `.json` catalogs into `~/.lark-inline-emoji/catalogs/` (kept strictly outside this repo).
  - Supports **inline emoji catalogs** (5-column grid, click to insert immediately, corner star to favorite, group filter chips with smooth edge fade, one-click「收藏本组」) and **sticker-image catalogs** (4-column preview, click to copy PNG for `⌘V` paste).
- **Quick-Save from Chat Messages / 聊天消息一键收藏**：
  - Right-click any inline emoji (`data-lark-emoji-key`) in chat history to pop a subtle `★ 收藏行内表情` button without blocking Lark's native context menu.
- **Native Look & Coexistence / 原生风格与插件共存**：
  - Auto-detects Light & Dark themes; renders inside an isolated `document.body` portal (never mutates React-managed DOM nodes).
  - Floating `★ 行内收藏` button + global hotkey `⌥⇧E` (`Alt+Shift+E`).
  - **Incremental marker-isolated patching** (`/* LARK_INLINE_EMOJI_START */ ... /* LARK_INLINE_EMOJI_END */`) on `lark-api.asar`: preserves other marker-based plugins (such as `lark-emoji-kit`), never modifies `Info.plist` (keeps macOS code signature and TCC permissions intact).
- **Zero External Runtime Dependencies / 零依赖**：
  - Pure Python 3 stdlib installer + vanilla ES2019 in-app script.

## Quick Start / 安装与使用

> **macOS App Management Permission**: Modifying `/Applications/Lark.app` requires your terminal app to have **App Management** permission in `System Settings → Privacy & Security → App Management`. Run the commands below directly in your local macOS terminal (not over SSH).

```bash
git clone https://github.com/Juns-g/lark-inline-emoji.git
cd lark-inline-emoji

# 1. Install into /Applications/Lark.app (auto-restarts Lark)
python3 tools/install.py

# Or, if you also use lark-emoji-kit, re-apply both cleanly in one command:
python3 tools/install.py --reapply-all
```

### Add Local Catalogs or Seed Favorites / 导入本地素材库与收藏

```bash
# Import a local catalog JSON (copied into ~/.lark-inline-emoji/catalogs/)
python3 tools/install.py --add-catalog /path/to/my-inline-catalog.json

# Import seed favorites JSON (copied into ~/.lark-inline-emoji/favorites.json)
python3 tools/install.py --import-favorites /path/to/favorites.json
```

See [`examples/inline-catalog.example.json`](examples/inline-catalog.example.json) and [`examples/sticker-catalog.example.json`](examples/sticker-catalog.example.json) for the catalog schema.

### Status & Uninstall / 状态查询与卸载

```bash
# Inspect version, markers, coexisting plugins, and codesign status
python3 tools/install.py --status

# Remove ONLY lark-inline-emoji (leaves lark-emoji-kit and Info.plist untouched)
python3 tools/install.py --uninstall
```

### Auto-Updates & One-Command Re-Injection / 飞书更新后的自动检测与一键恢复

When Lark Desktop auto-updates (or after a manual upgrade), it replaces `lark-api.asar` with a fresh build. Two built-in mechanisms handle this cleanly:

1. **One-word CLI command (`lark-reinject`)**: installed automatically into `~/.local/bin/lark-reinject` (or via `python3 tools/install.py --install-cli`). Running `lark-reinject` in your authorized local terminal re-applies `lark-emoji-kit` (if present) + `lark-inline-emoji` in the right order, verifies `codesign --verify`, and restarts Lark:
   ```bash
   lark-reinject            # Re-apply both plugins & restart Lark
   lark-reinject --status   # Check both plugins, watcher & codesign status
   lark-reinject --check    # Quiet check (prints 1 line only when missing)
   ```
2. **macOS Auto-Update Watcher (`LaunchAgent`)**: watches `Lark.app/Contents/Info.plist` and `Versions/` (plus a 5-min fallback check). When an update wipes `lark-api.asar`, it attempts clean background re-injection automatically; if macOS TCC App Management blocks background writes, it sends **one** macOS notification per new Lark build reminding you to run `lark-reinject`:
   ```bash
   python3 tools/install.py --install-watcher    # Enable LaunchAgent watcher
   python3 tools/install.py --uninstall-watcher  # Disable & remove watcher
   ```

Your favorites stay stored in Lark's `localStorage` and `~/.lark-inline-emoji/favorites.json`, and your catalogs stay in `~/.lark-inline-emoji/catalogs/`.

## Testing / 开发与测试

```bash
npm test
# Runs Python stdlib unittest (asar patcher, coexistence, catalog builder)
# and Node built-in test runner (in-app logic & DOM/fiber bridge).
```

## License

MIT
