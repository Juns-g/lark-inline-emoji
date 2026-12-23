# lark-inline-emoji

> macOS 飞书 / Lark 桌面端 **行内小表情（`tag=10`）收藏与本地素材库** 插件。  
> Personal **inline emoji (`tag=10`) favorites** & **local material library** plugin for **Lark / Feishu Desktop (macOS)**.

- **零外部依赖**：纯 Python 3 标准库安装/补丁器 + 原生 ES2019 注入脚本。
- **保护外层签名与权限 + 防 Gatekeeper 误报损坏**：仅增量修补 `lark-api.asar`，绝不修改 `Info.plist`，保持外层签名与 macOS 截屏/钥匙串 TCC 权限有效；注入前自动检测并清理浏览器下载残留的 `com.apple.quarantine` 隔离属性，若无法清理则拒绝修改，避免触发「飞书已损坏，无法打开」。
- **插件友好共存**：独立 Marker 隔离，自动保留并支持一键联动重注 [`lark-emoji-kit`](https://github.com/search?q=lark-emoji-kit)。
- **防更新失效 + 防超限崩溃**：内置 `lark-reinject` 命令、macOS `LaunchAgent` 更新自愈守护，以及针对 Lark `704 KiB` 预加载上限的 `640 KiB` 硬护栏。

---

## 🤖 给 AI Agent 的安装与使用方式（AI-Native Quick Start）

本仓库内置标准 [`SKILL.md`](SKILL.md)，专门为 **Claude Code / Codex / Antigravity / Cursor / OpenCode** 等 AI Agent 提供确定性的安装、配库、验收、更新恢复与排障流程（包含 macOS TCC 权限边界、`Info.plist` 签名红线、`704 KiB` 预加载限制与真实日志验收命令）。

### 方式 1：一句话交给你的 AI Agent（最省事）

直接把下面这段话发给正在本机运行、具备终端权限的 AI Agent：

```text
请先阅读 https://raw.githubusercontent.com/Juns-g/lark-inline-emoji/main/SKILL.md，
然后按其中的步骤帮我安装 lark-inline-emoji 到本机 /Applications/Lark.app：
1. 克隆仓库到 ~/.local/src/lark-inline-emoji（避免放到 ~/Documents 或 ~/Desktop）
2. 如已安装 ~/.lark-emoji-kit，使用 --reapply-all 保持双插件共存
3. 同时安装 lark-reinject 命令和自动更新守护（--install-cli --install-watcher）
4. 安装后按 SKILL.md 完成 --status 与飞书 apollo 日志的 RunScriptend, result=1 验收
```

### 方式 2：安装为可复用的 Agent Skill

如果你使用支持标准 Agent Skills 的工具（Claude Code / Codex / Antigravity / Cursor / skills CLI）：

```bash
# 通过 skills CLI 安装（自动识别根目录 SKILL.md）
npx skills add Juns-g/lark-inline-emoji
```

或手动拉取到全局技能目录（任选你的 Agent 读取的目录）：

```bash
# 通用 ~/.agents/skills（Codex / Antigravity / 多 Agent 共享）
mkdir -p ~/.agents/skills/lark-inline-emoji
curl -fsSL https://raw.githubusercontent.com/Juns-g/lark-inline-emoji/main/SKILL.md \
  -o ~/.agents/skills/lark-inline-emoji/SKILL.md

# Claude Code 专属目录（如需）
mkdir -p ~/.claude/skills/lark-inline-emoji
cp ~/.agents/skills/lark-inline-emoji/SKILL.md ~/.claude/skills/lark-inline-emoji/SKILL.md
```

之后只要对 AI 说：
- 「帮我把 `my-emojis.json` 导入飞书行内表情库并生效」
- 「飞书刚自动更新了，帮我检查并恢复表情插件」
- 「排查一下飞书表情插件状态 / 干净卸载 `lark-inline-emoji`」

AI 会自动按 [`SKILL.md`](SKILL.md) 执行并在完成后用真实日志验收。

### 给 AI Agent 的 5 条核心红线（摘要）

1. **绝不改 `Contents/Info.plist`**：改了会导致外层 `codesign` 失效、截屏与钥匙串权限异常。
2. **注入前必须清理 `com.apple.quarantine`**：`lark-api.asar` 是 `Lark Framework.framework` 内的封签资源；若 `/Applications/Lark.app` 仍带有浏览器下载产生的 `com.apple.quarantine` 属性，修改 `lark-api.asar` 后 macOS Gatekeeper 会弹窗报「飞书已损坏，无法打开」。本工具会在写盘前自动执行 `xattr -drs com.apple.quarantine`，若清理失败则中止注入，绝不写坏飞书。
3. **不绕过 macOS TCC**：远程 SSH / 无「App 管理」权限的进程写 `/Applications/Lark.app` 会被系统拦截（`Operation not permitted`），需由本机已授权终端或已授权 Python 的 LaunchAgent 执行。
4. **严守 `640 KiB` 预加载体积上限**：Lark 桌面端 `ShellAPI` 加载 `lark-api-injected.js` 存在 `704 KiB`（`0xB0000`）缓冲上限，超限会截断并触发「提示页面异常」。本工具自动将内嵌 gzip 控制在 `≤ 48 KiB`，全量词库经 `~/.lark-inline-emoji/live-data.json` 热加载。
5. **必须做双验收**：`install.py --status`（`patched: true`, `oversized: false`, `codesignValid: true`, `quarantinePresent: false`, `gatekeeperSafe: true`）+ 飞书 `apollo_YYYY.MMDD.log` 中 `lark-api-injected.js` 全部 `RunScriptend, result=1` 且 0 条 `SyntaxError`。

---

## ✨ 核心功能 / Features

- **★ 行内小表情收藏（`tag=10`）**
  - 点击即直接插入当前聊天输入框，**面板不自动关闭**，支持从左到右连续点击、与文字混排发送。
  - 支持批量添加隐藏 / 自定义行内数字 Key（支持 `key` 或 `key=显示名`），自动拦截 `v2_`/`v3_`/`img_` 等贴纸图 Key 并给出清晰提示。
  - 内置管理模式（单删 / 清空）与 JSON 导出 / 导入备份。
- **本地 & 远端素材库（Material Library）**
  - 只需把 `.json` 放入 `~/.lark-inline-emoji/catalogs/`（完全隔离在 Git 仓库之外）。
  - **行内表情库（`kind: "inline"`）**：5 列紧凑网格，点击即插入，角标星号一键收藏，分组筛选条带渐变过渡与「收藏本组」。
  - **大贴纸素材库（`kind: "sticker-image"`）**：4 列缩略图浏览，点击复制 PNG 图像到剪贴板，直接在聊天框 `⌘V` 发送；支持通过 `live-data.json` 热加载数千条素材，不占预加载包体积。
- **三栏切换：`★ 收藏` / `已装词库` / `市场`**
  - 「市场」内置「公开表情市场」，新用户在零收藏、零本地词库时首次打开会自动进入「市场」。可直接预览、插入表情或复制贴纸，不必先安装；带 `probeKeys` 的租户扩展包会通过飞书客户端 SDK 实时核验当前账号权限，仅自动解锁当前账号有权限发送的词库，跨租户自动隐藏。
  - 点击「安装」后词库进入「已装词库」，可单独卸载；缓存留在桌面端，支持离线打开已缓存的词库。
- **聊天记录右键一键收藏**
  - 在任意聊天消息中的行内表情（`[data-lark-emoji-key]`）上右键，弹出轻量 `★ 收藏行内表情` 胶囊按钮，不干扰飞书原生右键菜单。
- **原生外观 & 无侵入隔离**
  - 自动适配浅色 / 深色主题；UI 挂载在独立 `document.body` Portal 中，绝不修改飞书 React 管理的 DOM 节点。
  - 随原生表情面板自动定位悬浮按钮 `★ 行内收藏`，支持全局快捷键 `⌥⇧E`（`Alt+Shift+E`）随时呼出、`Esc` 关闭。

---

## 🚀 手动安装 / Quick Start

> **macOS 权限提示**：修补 `/Applications/Lark.app` 需要当前终端具备 **「系统设置 → 隐私与安全性 → App 管理」** 权限。请直接在 macOS 本机终端执行（不要在未授权的远程 SSH 中直接写 `/Applications`）。

```bash
git clone https://github.com/Juns-g/lark-inline-emoji.git ~/.local/src/lark-inline-emoji
cd ~/.local/src/lark-inline-emoji

# 1. 仅安装本插件（自动备份原版 asar 并重启飞书）
python3 tools/install.py

# 或：如果你同时装了 lark-emoji-kit，推荐用 --reapply-all 按顺序联动注入，确保双插件共存
python3 tools/install.py --reapply-all

# 2. 安装命令行助手 lark-reinject 与自动更新监控 LaunchAgent（推荐）
python3 tools/install.py --install-cli --install-watcher
```

---

## ⌨️ 日常使用速查 / Usage

| 操作 | 方式 |
|---|---|
| 打开面板 | 点开飞书原生表情面板后点击右下角 **`★ 行内收藏`**，或随时按 **`⌥⇧E`**（`Alt+Shift+E`） |
| 关闭面板 | 按 **`Esc`** 或点击面板外部区域 |
| 连续插入行内表情 | 在「收藏」或「行内素材库」中连续点击表情，自动按从左到右顺序插入输入框并保持焦点 |
| 收藏聊天里的行内表情 | 在聊天记录里的行内小表情上 **右键** → 点击 **`★ 收藏行内表情`** |
| 手动添加 / 批量导入 | 「收藏」→「+ 导入」：直接粘贴飞书文档、Wiki 或聊天中复制的表情、表格、JSON 或 `key=名称`；完整词库 JSON 可选「导入为本地词库」 |
| 发送贴纸素材库图片 | 切换到贴纸库 Tab → 点击任意贴纸自动复制 PNG → 在聊天输入框按 **`⌘V`** 粘贴发送 |

---

## 📦 导入本地素材库与初始收藏 / Catalogs & Favorites

所有个人数据统一存放在 **`~/.lark-inline-emoji/`** 下，升级或重新克隆仓库均不会丢失：

```text
~/.lark-inline-emoji/
├── favorites.json          # 初始收藏种子（会与飞书 localStorage 自动去重合并）
├── markets.json            # CLI 配置的 HTTPS 市场或词库链接
├── catalogs/               # 自定义素材库 JSON 或 TSV / CSV / Markdown 表格
│   └── .cache/             # remoteUrl 远端素材库的本地 24h 缓存
├── live-data.json          # 全量运行时数据（供飞书内 file:// 热加载）
├── live-data.stamp         # 变更戳（供热加载增量检测）
├── backup/                 # 按版本号 + 可执行文件哈希分目录保存的原版 asar 备份
└── app/                    # 安装后的脚本副本（供 lark-reinject 与 LaunchAgent 运行）
```

### 导入命令

```bash
cd ~/.local/src/lark-inline-emoji

# 导入一个或多个素材库 JSON / 表格（自动拷贝到 ~/.lark-inline-emoji/catalogs/ 并重建索引）
python3 tools/install.py --add-catalog /path/to/my-inline-catalog.json --reapply-all
python3 tools/install.py --add-catalog /path/to/exported-emoji-table.tsv --reapply-all

# 若远端 JSON 链接未开启 CORS，也可用 --data-only 由本机 Python 拉取并热更新 live-data.json（无需重注或重启飞书）：
lark-reinject --data-only --add-catalog https://stickers.example.com/api/emojis

# 导入初始收藏列表（自动拷贝到 ~/.lark-inline-emoji/favorites.json）
python3 tools/install.py --import-favorites /path/to/favorites.json --reapply-all
```

### 素材库 JSON 格式示例

- 行内小表情库（`kind: "inline"`）：见 [`examples/inline-catalog.example.json`](examples/inline-catalog.example.json)
- 贴纸素材库（`kind: "sticker-image"`，支持本地 `groups` 或 `remoteUrl`）：见 [`examples/sticker-catalog.example.json`](examples/sticker-catalog.example.json)

> **两套体系区别**：飞书行内小表情（`tag=10`）使用数字或短英文 Key（如 `DULLSTARE`、`7000000000000000001`），可与文字同行混排；而 `v2_` / `v3_` / `img_` 开头的是贴纸图片资源 Key，只能用于贴纸库复制发送，不能作为行内表情 Key。

粘贴文档或聊天中的富文本表情时，导入框会提示识别数量。表格支持 TSV、CSV、Markdown，推荐加 `名称` / `key` / `imageKey` 表头以区分英文名称和表情码。`思考猫 | 7000000000000000001 | v3_cat` 中，数字是行内码，`v3_cat` 只是用于显示的图片键。通过面板导入的词库保存在当前桌面端的 IndexedDB，不会写入 `catalogs/`。

### 订阅或构建静态市场

在「市场」→「+ 订阅链接」粘贴索引或单词库 HTTPS URL，也可通过 CLI 管理本机配置（不修改应用包、不重启；已运行的 v0.3.0 通过 live-data 热加载）：

```bash
python3 tools/install.py --add-market https://market.example.com/registry.json
python3 tools/install.py --list-markets
python3 tools/install.py --remove-market https://market.example.com/registry.json

python3 tools/market_builder.py --input-dir /path/to/catalogs --out-dir /path/to/static-market \
  --market-id example --market-name '示例表情市场' --scope public --max-pack-items 300 --no-network
```

- CLI 配置和「市场」里的本地订阅分别保存；CLI 移除只修改 `markets.json`。页面「刷新」会重新请求市场索引，不会卸载本地词库。
- 构建器接受标准词库、`remoteUrl`、旧版 `emojiData` JSON 和导出的表格，生成 [`registry.json`](examples/registry.example.json) 与 `packs/<id>.json`。默认每包最多 300 项，优先按分组拆分，单组超过上限时才切组。`--no-network` 仅使用本地文件和缓存，缺失来源时报错。
- 将产物放到 HTTPS 静态站点，允许桌面端跨域读取 JSON（公开市场可用 `Access-Control-Allow-Origin: *`）。`_headers` 仅在支持该文件的托管服务生效；其他服务需自行配置响应头。`tenant` 只显示「同租户」标记，不提供访问控制；不要把私有词库发布到公开站点。

---

## 🔄 飞书更新后的自动检测与一键恢复 / Auto-Update Recovery

飞书桌面端自动更新或手动升级时会覆盖 `lark-api.asar`。本插件提供双层恢复方案：

### 1. 一键恢复命令 `lark-reinject`

安装时会自动写入 `~/.local/bin/lark-reinject`（请确保 `~/.local/bin` 在 `PATH` 中）：

```bash
lark-reinject            # 按顺序重注 lark-emoji-kit（若已装）+ lark-inline-emoji，验签并重启飞书
lark-reinject --status   # 查看双插件状态、注入体积、签名状态与 watcher 状态
lark-reinject --check    # 静默检查（缺失或超限时输出 1 行提醒并返回退出码 2）
lark-reinject --uninstall # 仅卸载 lark-inline-emoji（保留 lark-emoji-kit）
```

### 2. 自动监控守护 `LaunchAgent`

启用后，系统会监听 `/Applications/Lark.app/Contents/Info.plist` 与 `Versions/` 目录变化（并每 5 分钟兜底巡检一次）：
- 自动发现 `tccutil list -s SystemPolicyAppBundles` 中已授权的 `python3`，若具备权限则后台自动完成双插件重注并发送系统通知提示重启飞书；
- 若后台无写权限，每个新版本仅推送 **1 次** macOS 通知提醒你运行 `lark-reinject`，不刷屏；
- 若检测到 `lark-api-injected.js` 超出 `640 KiB` 安全阈值，也会自动触发自愈重注。

```bash
python3 tools/install.py --install-watcher    # 启用自动更新守护
python3 tools/install.py --uninstall-watcher  # 关闭并移除守护
```

---

## 🩺 验证与排障 / Verification & Troubleshooting

### 查看状态

```bash
lark-reinject --status
# 或
python3 tools/install.py --status
```

健康状态应满足：`"patched": true`、`"oversized": false`（`injectedJsBytes <= 655360`）、`"codesignValid": true`、`"quarantinePresent": false`、`"gatekeeperSafe": true`、`"missingPlugins": []`。

### 验证飞书运行时日志

重启飞书后等待约 5 秒，检查当天日志确认预加载脚本全部编译执行成功：

```bash
LOG="$HOME/Library/Application Support/LarkShell/sdk_storage/log/apollo_$(date +%Y.%m%d).log"
tail -n 3000 "$LOG" | grep -a -E "lark-api-injected|RunScript|SyntaxError" | tail -n 20
```

正常输出应全部为 `[ShellAPI]RunScriptend, result=1`，无任何 `RunScript script compile failed` 或 `SyntaxError`。

### 常见问题

- **弹窗提示「“飞书”已损坏，无法打开。你应该将它移到废纸篓。」**：
  - **原因**：`/Applications/Lark.app` 仍带有浏览器（Chrome/Safari 等）下载时附带的 `com.apple.quarantine` 隔离属性；修改 `Lark Framework.framework` 内的封签资源 `lark-api.asar` 后，macOS Gatekeeper 在启动时对隔离应用做深层验签就会拦截（外层 `codesign --verify` 虽通过，但深层验签失败）。
  - **立即恢复**（无需重装飞书）：在本机终端执行：
    ```bash
    xattr -dr com.apple.quarantine /Applications/Lark.app
    ```
    （如提示权限不足且 `/Applications/Lark.app` 归属 `root`，前加 `sudo`；如报 `Operation not permitted`，先在「系统设置 → 隐私与安全性 → App 管理」授权终端）。更新到最新版后，`install.py` / `lark-reinject` 会在写盘前自动清理隔离属性，避免再次发生。
- **提示 `Permission denied` / `Operation not permitted`**：前往「系统设置 → 隐私与安全性 → App 管理」勾选你使用的终端 App，再在**本机终端**重新执行 `lark-reinject`。
- **更新插件前遇到飞书「提示页面异常」**：确认已升级到 `v0.2.0+` 并运行 `lark-reinject`。新版内置 `48 KiB` 内嵌预算 + `640 KiB` 硬护栏，彻底规避 Lark `704 KiB` 预加载截断问题。
- **干净卸载**：
  ```bash
  python3 ~/.lark-inline-emoji/app/tools/install.py --uninstall-watcher
  python3 ~/.lark-inline-emoji/app/tools/install.py --uninstall
  ```
  卸载只剥离 `/* LARK_INLINE_EMOJI_START */ ... /* LARK_INLINE_EMOJI_END */` 区块，不影响 `lark-emoji-kit` 与 `Info.plist`。

---

## 🧪 开发与测试 / Development

```text
├── SKILL.md                  # 标准 AI Agent Skill（安装/配库/验收/排障手册）
├── src/inline-emoji.js       # 飞书页面内运行脚本（Portal UI + React Fiber 桥接 + 热加载）
├── tools/
│   ├── asar_patch.py         # 零依赖 ASAR 增量补丁器（Marker 隔离 + 640 KiB 硬护栏）
│   ├── catalog_builder.py    # 词库归一化 + 48 KiB 精简内嵌 + live-data.json 构建器
│   ├── install.py            # 主安装 / 卸载 / 联动重注 / CLI 生成器
│   ├── market_builder.py     # 从词库及表格生成静态市场索引与分片
│   └── watch.py              # macOS LaunchAgent 自动更新监控与自愈
├── examples/                 # 行内表情库、贴纸素材库与市场索引 JSON 模板
└── tests/                    # Python unittest + Node 内置测试套件
```

运行全量测试：

```bash
npm test
# 依次执行：
#   python3 -m unittest discover -s tests -p 'test_*.py' -v
#   node --test tests/test_inline_emoji.mjs
```

## License

[MIT](LICENSE)
