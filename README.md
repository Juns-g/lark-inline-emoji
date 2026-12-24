# lark-inline-emoji

> macOS 飞书 / Lark 桌面端 **行内小表情（`tag=10`）收藏与本地素材库** 插件。  
> Personal **inline emoji (`tag=10`) favorites** & **local material library** plugin for **Lark / Feishu Desktop (macOS)**.

- **零外部依赖**：纯 Python 3 标准库安装/补丁器 + 原生 ES2019 注入脚本。
- **保护外层签名与权限 + 防 Gatekeeper 误报损坏**：仅增量修补 `lark-api.asar`，绝不修改 `Info.plist`，保持外层签名与 macOS 截屏/钥匙串 TCC 权限有效；注入前自动检测并清理浏览器下载残留的 `com.apple.quarantine` 隔离属性，若无法清理则拒绝修改，避免触发「飞书已损坏，无法打开」。
- **插件友好共存**：独立 Marker 隔离，自动保留并支持一键联动重注 [`lark-emoji-kit`](https://github.com/search?q=lark-emoji-kit)。
- **一键恢复 + 防超限崩溃**：内置 `lark-reinject` 命令与针对 Lark `704 KiB` 预加载上限的 `640 KiB` 硬护栏。

> ⚠️ **重要提醒（自动更新后注入机制变更）**：
> **后台自动更新注入（`--install-watcher` 自动改包）当前存在已知问题，已默认关闭、改为选择性开启**。现代 macOS 的 `syspolicyd` 会对飞书每次自动更新替换的新版 `Lark.app` 在**首次启动**时执行完整签名校验；若后台守护抢在新版首启前自动改写 `lark-api.asar`，会触发「“飞书”已损坏，无法打开」弹窗。
> - **正确使用方式**：每次飞书自动更新或重装后，**请先正常打开一次原版飞书**（完成系统首次校验），再**重新让 AI 注入**或在本机终端执行 `lark-reinject`。
> - **此前安装过后台守护的用户**，建议先执行停用命令：`python3 ~/.lark-inline-emoji/app/tools/install.py --uninstall-watcher`。

---

## 🤖 给 AI Agent 的安装与使用方式（AI-Native Quick Start）

本仓库内置标准 [`SKILL.md`](SKILL.md)，专门为 **Claude Code / Codex / Antigravity / Cursor / OpenCode** 等 AI Agent 提供确定性的安装、配库、验收、更新恢复与排障流程（包含 macOS TCC 权限边界、`Info.plist` 签名红线、`704 KiB` 预加载限制与真实日志验收命令）。

### 方式 1：一句话交给你的 AI Agent（最省事）

直接把下面这段话发给正在本机运行、具备终端权限的 AI Agent：

```text
请先阅读 https://raw.githubusercontent.com/Juns-g/lark-inline-emoji/main/SKILL.md，
然后按其中的步骤帮我安装 lark-inline-emoji 到本机 /Applications/Lark.app：
1. 如飞书当前有待重启应用的更新，先让我完成更新并正常打开一次原版飞书再注入
2. 克隆仓库到 ~/.local/src/lark-inline-emoji（避免放到 ~/Documents 或 ~/Desktop）
3. 如已安装 ~/.lark-emoji-kit，使用 --reapply-all 保持双插件共存
4. 安装 lark-reinject 命令（--install-cli）；不要默认开启后台自动注入守护（--install-watcher 仅选择性开启）
5. 安装后按 SKILL.md 完成 --status 与飞书 apollo 日志的 RunScriptend, result=1 验收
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
5. **必须做双验收**：`install.py --status`（`patched: true`, `oversized: false`, `codesignValid: true`, `quarantinePresent: false`, `missingPlugins: []`；注：已注入态下 `sealedResourcesModified: true`、`gatekeeperSafe: false` 属如实汇报）+ 飞书 `apollo_YYYY.MMDD.log` 中 `lark-api-injected.js` 全部 `RunScriptend, result=1` 且 0 条 `SyntaxError`。
6. **不默认开启后台自动注入**：飞书更新或重装后必须先让原版飞书正常打开一次完成 macOS 首次完整性校验，再重新让 AI 注入或运行 `lark-reinject`。

---

## ✨ 核心功能 / Features

- **★ 行内小表情收藏（`tag=10`）**
  - 点击即直接插入当前聊天输入框，**面板不自动关闭**，支持从左到右连续点击、与文字混排发送。
  - 支持批量添加隐藏 / 自定义行内数字 Key（支持 `key` 或 `key=显示名`），自动拦截 `v2_`/`v3_`/`img_` 等贴纸图 Key 并给出清晰提示。
  - 「我的分组」可新建、重命名、删除（不删除收藏）；「管理」中可将同一表情加入多个分组。JSON 导出包含 `{ items, groups }`，也兼容旧版 `{ items }` 或数组备份。
- **本地 & 远端素材库（Material Library）**
  - 只需把 `.json` 放入 `~/.lark-inline-emoji/catalogs/`（完全隔离在 Git 仓库之外）。
  - **行内表情库（`kind: "inline"`）**：5 列网格，宽幅梗图按原比例展示；点击即插入，右键或点星标一键收藏，支持「收藏本组」。
  - **大贴纸素材库（`kind: "sticker-image"`）**：4 列缩略图浏览，点击复制 PNG 图像到剪贴板，直接在聊天框 `⌘V` 发送；支持通过 `live-data.json` 热加载数千条素材，不占预加载包体积。
- **四栏切换：`★ 收藏` / `最近` / `已装词库` / `市场`**
  - 「最近」保留最近成功插入的 60 个不同表情，可一键清空；「全部词库」跨已装词库与收藏（含自定义组名）搜索。
  - 搜索支持中文、全拼（`dagong`）、拼音首字母（`dg`）和 ID。市场列表搜索词库名称、说明、标签和 ID；进入预览后搜索具体表情。
  - 「市场」内置「公开表情市场」，新用户在零收藏、零本地词库时首次打开会自动进入「市场」。可直接预览、插入表情或复制贴纸，不必先安装；带 `probeKeys` 的租户扩展包会通过飞书客户端 SDK 实时核验当前账号权限，仅自动解锁当前账号有权限发送的词库，跨租户自动隐藏。
  - 点击「安装」后词库进入「已装词库」，可单独卸载；缓存留在桌面端，支持离线打开已缓存的词库。
  - 图片最终加载失败时显示表情名，可用「···」重试；关闭联网补图后，预览只读飞书本机缓存，主动复制贴纸仍可联网。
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

# 2. 安装命令行助手 lark-reinject（飞书更新后先正常打开一次原版飞书，再执行 lark-reinject 或让 AI 重新注入）
python3 tools/install.py --install-cli

# （可选）此前装过旧版后台自动更新守护的，建议先关闭：
python3 tools/install.py --uninstall-watcher
```

---

## ⌨️ 日常使用速查 / Usage

| 操作 | 方式 |
|---|---|
| 打开面板 | 点开飞书原生表情面板后点击 **`★ 行内收藏`**（保留聊天框焦点），或按 **`⌥⇧E`**（`Alt+Shift+E`，焦点进入搜索框） |
| 关闭面板 | **`Esc`** 先退出导入或子预览，再按关闭；点击面板外可直接关闭 |
| 选中并插入 / 复制 | **方向键**选择，**`Enter`** 插入行内表情或复制贴纸；可连续插入，不关闭面板 |
| 切换分组 | **`⌘1–⌘9`** 切换第 1–9 个分组（不计「全部」）；搜索框聚焦时也可用 |
| 面板内收藏 / 取消收藏 | **右键**单元格或用 **`⌘D`** 切换当前选中表情的收藏状态 |
| 收藏聊天里的行内表情 | 在聊天记录里的行内小表情上 **右键** → 点击 **`★ 收藏行内表情`** |
| 手动添加 / 批量导入 | **`⌘I`** 或「收藏」→「+ 导入」：粘贴飞书富文本、表格、JSON 或 `key=名称`；可指定目标分组 |
| 重试失败预览 | **`⌘R`** 或「···」→「重试失败预览」 |
| 发送贴纸素材库图片 | 切换到贴纸库 Tab → 点击任意贴纸自动复制 PNG → 在聊天输入框按 **`⌘V`** 粘贴发送 |

非 macOS 键位使用 `Ctrl` 替代 `⌘`。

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

面板也支持直接粘贴 Naiwa 目录数组（`[{ "name": "组名", "items": [{ "id": "…", "name": "表情名", "imageKey": "…" }] }]`）。选择「导入为本地词库」保留原目录；直接「导入」并将目标分组留空可按原组收藏，填写组名则统一归入该组。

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

## 🔄 飞书更新后的恢复方式 / Update Recovery

> ⚠️ **已知问题与默认变更**：后台自动更新注入（LaunchAgent watcher 自动改写 `lark-api.asar`）当前与 macOS `syspolicyd` 对新版飞书首次启动的完整性校验存在竞争冲突，容易触发「“飞书”已损坏，无法打开」。**因此已默认关闭后台自动注入，改为选择性开启**；飞书每次自动更新或重装后，请按下面两步手动或让 AI 重新注入：

1. **先正常打开一次更新后的原版飞书**（完成 macOS 首次系统校验；若安装前飞书已有待重启应用的更新，也先完成更新并打开一次）。
2. **再重新让 AI 注入**，或在本机终端执行一条命令：

```bash
lark-reinject                # 按顺序重注 lark-emoji-kit（若已装）+ lark-inline-emoji，验签并重启飞书
lark-reinject --status       # 查看双插件状态、注入体积、签名状态与 watcher 状态
lark-reinject --check        # 静默检查（缺失或超限时输出 1 行提醒并返回退出码 2）
lark-reinject --uninstall-watcher  # 关闭并移除旧版后台自动更新守护
lark-reinject --uninstall    # 仅卸载 lark-inline-emoji（保留 lark-emoji-kit）
```

### 可选守护 `LaunchAgent`（选择性开启，默认仅提醒不自动改包）

如果你确实希望在飞书更新后收到系统弹窗提醒，可**选择性开启**监听守护。自 `v0.3.3` 起，`--install-watcher` **默认仅发送通知提醒（`notify-only`），不会在后台自动修改 `lark-api.asar`**（旧版 plist 里的 `--run` 升级后也会自动降级为仅提醒，不再抢跑改包）：

```bash
python3 tools/install.py --install-watcher    # 选择性开启：仅系统通知提醒，不自动改包
python3 tools/install.py --uninstall-watcher  # 关闭并移除守护（推荐此前开启过自动注入的用户先执行）
```

> 仅当你明确了解上述 macOS 首启风险并执意启用实验性后台自动写包时，才需额外追加 `--auto-reinject`；**当前不建议开启**。

---

## 🩺 验证与排障 / Verification & Troubleshooting

### 查看状态

```bash
lark-reinject --status
# 或
python3 tools/install.py --status
```

健康状态应满足：`"patched": true`、`"oversized": false`（`injectedJsBytes <= 655360`）、`"codesignValid": true`（外层浅验签有效，保 TCC）、`"quarantinePresent": false`、`"missingPlugins": []`。注：已注入态下因 `lark-api.asar` 被修改，`"sealedResourcesModified": true`、`"gatekeeperSafe": false` 为如实汇报（如需要慢速深层验签可加 `--deep-verify`）。

### 验证飞书运行时日志

重启飞书后等待约 5 秒，检查当天日志确认预加载脚本全部编译执行成功：

```bash
LOG="$HOME/Library/Application Support/LarkShell/sdk_storage/log/apollo_$(date +%Y.%m%d).log"
tail -n 3000 "$LOG" | grep -a -E "lark-api-injected|RunScript|SyntaxError" | tail -n 20
```

正常输出应全部为 `[ShellAPI]RunScriptend, result=1`，无任何 `RunScript script compile failed` 或 `SyntaxError`。

### 常见问题

- **弹窗提示「“飞书”已损坏，无法打开。你应该将它移到废纸篓。」（无论提示来自 Chrome 下载还是「此文件下载于未知日期」）**：
  - **常见原因有两类**：
    1. **浏览器下载隔离属性**：`/Applications/Lark.app` 带有 `com.apple.quarantine`，修改封签 `lark-api.asar` 后触发 Gatekeeper 深层验签拦截。
    2. **更新后未首启即被改包（旧版 watcher 抢跑）**：现代 macOS 的 `syspolicyd` 对每次自动更新的新版 `Lark.app` 在首次启动时都会做完整 `BundleIntegrity` 扫描（即使没有 `com.apple.quarantine`）；旧版后台 watcher 在新版刚落地、尚未首次打开时抢跑注入就会触发拦截。
  - **无损恢复（无需重装飞书，别点「移到废纸篓」）**：
    ```bash
    # 1. 先停掉后台自动更新守护，防止再次抢跑
    python3 ~/.lark-inline-emoji/app/tools/install.py --uninstall-watcher

    # 2. 如有隔离属性先清掉（目录归属 root 时前加 sudo）
    xattr -dr com.apple.quarantine /Applications/Lark.app

    # 3. 从备份按字节还原原版 lark-api.asar（暂不自动拉起）
    python3 ~/.lark-inline-emoji/app/tools/install.py --uninstall --no-restart

    # 4. 确认深层验签通过后再打开原版飞书完成首启
    codesign --verify --deep --strict /Applications/Lark.app && open -a /Applications/Lark.app
    ```
    若第 4 步显示 `valid on disk` 但打开仍弹窗（命中了 macOS `syspolicyd` 失败缓存），重启一次 Mac，或将 `/Applications/Lark.app` APFS 克隆替换刷新 inode 并重注册 LaunchServices 后即可正常打开；原版飞书成功打开一次后，再重新让 AI 注入或执行 `lark-reinject`。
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

The bundled pinyin character readings are derived from Unicode ICU Han-Latin data (Copyright © 1991–2022 Unicode, Inc.; distributed under the [Unicode license](https://www.unicode.org/license.txt)). ICU is not a runtime dependency.
