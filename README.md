<p align="center">
  <img src="assets/app-icon.png" width="96" alt="微言图标">
</p>

<h1 align="center">微言 · Weiyan</h1>

<p align="center">
  <b>本地优先的微信销售回复助手</b><br>
  只读你自己电脑上的微信单聊，用你自己的模型 Key 生成可编辑的回复草稿。<br>
  不自动发送、不做云端存储、不训练模型。
</p>

<p align="center">
  <a href="https://github.com/nikehu45-ai/weiyan-sales-assistant/actions/workflows/test.yml"><img src="https://github.com/nikehu45-ai/weiyan-sales-assistant/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20Apple%20Silicon-lightgrey.svg" alt="Platform: macOS Apple Silicon">
  <img src="https://img.shields.io/badge/platform-Windows%20x64%20%E8%AF%BB%E5%8F%96%E5%B7%A5%E5%85%B7-lightgrey.svg" alt="Platform: Windows x64 reader">
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A522-339933.svg" alt="Node.js 22+">
</p>

<p align="center">
  <img src="docs/screenshots/02-workbench.png" width="90%" alt="微言回复工作台">
  <br>
  <sub>界面截图使用内置示例数据，不是真实聊天记录。</sub>
</p>

---

## 这是什么

销售每天要在微信里回答大量相似问题：价格、交付、优惠、售后。答案往往散落在产品文档、报价表和自己的经验里，临时组织既慢又容易说错。

**微言**把这件事变成一条很短的流程：

1. 你勾选几位客户，微言从**这台电脑**上的微信数据库里只读他们的私聊文字；
2. 结合你在应用里**确认过**的业务资料、报价和规则，生成一条可编辑的回复草稿；
3. 你核对、修改，点「复制去微信」，自己粘贴发送。

微言**不会**替你发消息，也**不会**把聊天记录上传到任何由本项目运营的服务器。生成回复时，必要片段会直接发送到你配置的模型服务（例如 DeepSeek），这一步在界面上有明确提示和发送范围预览。

## 界面

| 首次配置 | 小窗模式 |
| --- | --- |
| ![首次配置](docs/screenshots/01-onboarding.png) | ![小窗模式](docs/screenshots/05-compact.png) |

| 客户与业务资料 | 模型设置 |
| --- | --- |
| ![客户与业务资料](docs/screenshots/03-customers.png) | ![模型设置](docs/screenshots/04-settings.png) |

## 核心特性

- **只看你勾选的单聊**：不导入群聊、公众号、图片和语音；取消勾选会删除微言保存的该会话文字。
- **业务资料驱动**：导入 TXT / Markdown / CSV / TSV / DOCX / XLSX / 文字版 PDF（单个 ≤ 10 MB），自动提取候选规则，**逐条人工确认**后才用于生成。
- **可解释的草稿**：返回客户关注点、回复目标、策略、正文、引用来源和待核对项。
- **报价承诺校验**：金额、币种、计价周期、折扣、交付期限和引用会被规则检查；不通过时重写一次，仍不通过就禁止复制。
- **小窗模式**：640×480 悬浮小窗，默认置顶，适合放在微信旁边；与完整工作台共享同一份数据。
- **本地加密存储**：消息、会话和模型 Key 使用 Electron `safeStorage`（macOS 钥匙串）加密保存在应用私有目录。
- **明确的云端边界**：远程模型地址必须使用 HTTPS（本机 `localhost` 除外）；发送前遮蔽手机号和邮箱；可以随时清除本机密钥。
- **不自动发送**：复制后由你自己在微信里粘贴发送；复制与「已使用」反馈只记录在本机。

## 不做什么

开源不等于无限能力，这里把边界写清楚：

| 边界 | 说明 |
| --- | --- |
| 不自动发消息 | 没有发送接口，也不会模拟点击微信。 |
| 不做云端中转 | 本项目不运营任何接收聊天记录的服务器。 |
| 不训练模型 | 不上传、不收集、不用于训练。 |
| 不读取他人数据 | 只适配「你自己已登录的微信」。擅自读取他人设备或账号可能违法。 |
| 不保证回复正确 | AI 会犯错。价格、优惠、交付和承诺必须由你人工核对。 |
| 桌面端目前只支持 macOS | 本机数据库读取只在 Apple Silicon Mac + 微信 4.1.13 上完成验证；Intel Mac 未适配。Windows 侧已提供独立的微信会话读取工具，但桌面端尚未接入它。 |

## 工作原理

```mermaid
flowchart LR
  subgraph 本机
    W[微信 4.1.13 数据库<br/>SQLCipher 加密] -- 只读 --> R[Python 读取器<br/>mac_reader.py]
    K[本机密钥<br/>keys.json · 0600] --> R
    R --> S[本地加密 SQLite<br/>safeStorage]
    S --> B[上下文构建<br/>最近消息 + 已确认规则]
    B -- 遮蔽手机号/邮箱 --> M[模型服务<br/>HTTPS · 你配置的 Key]
    M --> V[输出校验<br/>金额/币种/期限/引用]
    V --> U[可编辑草稿]
    U -- 复制 --> C[剪贴板] --> X[你手动粘贴到微信]
  end
```

1. **首次授权**：应用在本机创建一份临时微信副本，用调试器读取数据库密钥；原版微信不被修改，临时副本完成后删除。密钥只保存在本机应用私有目录。
2. **只读读取**：读取器使用只读连接访问 SQLCipher 数据库，列出单聊会话；只有你勾选的会话才会读取文字。
3. **本地缓存**：消息写入应用私有目录下的加密 SQLite，按数据库名和本地消息 ID 去重，并检查游标是否回退。
4. **生成草稿**：只发送当前客户的必要片段（最近对话、已确认规则、最多 4 个相关资料片段），手机号和邮箱会被遮蔽。
5. **校验与复制**：程序检查金额、币种、计价周期、折扣、交付期限和引用；有未核对内容时阻止复制。

更细的模块划分见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，数据流向见 [docs/PRIVACY.md](docs/PRIVACY.md)。

## 环境要求

- macOS，Apple Silicon（M 系列），**暂不支持 Intel Mac**
- 微信 for Mac **4.1.13**（其他 4.x 版本未验证）
- Node.js **22 或更高**
- Xcode Command Line Tools（`xcode-select --install`），用于首次本机取钥和 Python 读取器
- 一个兼容 OpenAI Chat Completions 的模型服务与 API Key（默认 DeepSeek）

> 微信升级后数据库结构或密钥获取方式可能变化。升级前请先确认本项目 Issues 中的最新兼容情况。

## 下载安装包

| 平台 | 安装包 | 说明 |
| --- | --- | --- |
| macOS Apple Silicon | [Weiyan-0.4.0-mac-arm64.dmg](https://github.com/nikehu45-ai/weiyan-sales-assistant/releases/download/v0.4.0/Weiyan-0.4.0-mac-arm64.dmg) | 未签名、未公证；首次打开请右键 → 打开 |
| Windows x64 | [WechatReader-Windows-x64-0.1.0.zip](https://github.com/nikehu45-ai/weiyan-sales-assistant/releases/download/windows-reader-v0.1.0/WechatReader-Windows-x64-0.1.0.zip) | 微信会话读取工具，自包含 .NET 10 运行时；未签名，首次运行可能被系统策略拦截 |

安装包只包含应用本身，不含模型 Key、聊天数据或激活码。Release 页面同时提供 `.sha256` 校验文件。

> **Windows 那一行是读取工具，不是完整桌面应用。** 完整的微言桌面端目前只发布 macOS 版；Windows 上你可以先用这个工具读取本机微信会话，桌面端的 Windows 接入进度见 [windows 分支](https://github.com/nikehu45-ai/weiyan-sales-assistant/tree/windows)。

## Windows 版本

Windows 侧的内容放在本仓库的 [`windows` 分支](https://github.com/nikehu45-ai/weiyan-sales-assistant/tree/windows)，`main` 分支保持纯 macOS。

**已可用：微信会话读取工具**（`windows-wechat-reader/`，.NET 10 / WinForms / UI Automation）

- 读取当前微信窗口暴露的会话标题与可见消息，已在真实 Windows 微信上验证可读取，记录见 [VALIDATION.md](windows-wechat-reader/VALIDATION.md)。
- 走 UI Automation，**不解密数据库、不导出全部历史**，不要求管理员权限，不发消息、不调用云端。
- 下载 `WechatReader-Windows-x64-0.1.0.zip` 后**完整解压**再运行 `WechatReader.exe`，不能只复制 exe；包内自带 .NET 运行时。
- 读不到消息时打开「控件表 / 适配诊断」重新指定标题与消息区域——这通常是控件结构未适配，不等于微信没有消息。

**进行中：把读取工具接入桌面端。** `electron/main.cjs` 在非 darwin 平台的 `connectFolder` 目前只扫描文件，`wechat-import` 仍使用 macOS reader，所以桌面端在 Windows 上还不能读取真实聊天。缺口、reader adapter 设计建议和现有读取协议见 [docs/Windows移植说明.md](docs/Windows移植说明.md)。

从源码构建读取工具（需 .NET 10 SDK）：

```powershell
npm run reader:test    # 运行控件树单元测试
npm run reader:build   # 发布自包含 win-x64 到 windows-wechat-reader/out/win-x64
```

## 快速开始

```bash
git clone https://github.com/nikehu45-ai/weiyan-sales-assistant.git
cd weiyan-sales-assistant
npm ci
npm test
npm run build
npm run desktop
```

也可以直接打包一个本机应用（未签名、未公证）：

```bash
npm run package:mac
# 产物：release/mac-arm64/Weiyan.app
```

首次启动会引导你完成三步配置：

1. **读取本地微信聊天**：选择微信数据目录 → 核对数据库 → 如尚未取得密钥，点击「开始本机授权」。授权前需要**正常退出微信**；过程中会创建约 1.5 GB 的临时副本，可能需要在手机上确认登录。
2. **导入业务资料**：导入自己的产品介绍、服务范围、报价表；提取出的规则需要逐条确认。
3. **个性化与模型**：填写模型服务地址、模型名和 API Key，勾选必要片段传输授权，先点「测试连接」再保存。

## 隐私与安全

- 微信数据库**只读**，微言不会修改、删除或写入微信数据。
- 模型 Key 通过 `safeStorage` 加密保存，不返回界面、不写入 `localStorage`。
- 发送给模型的内容会在界面上预览；手机号和邮箱会被遮蔽，但**聊天文本本身仍会离开本机**。
- 复制、编辑、反馈等行为只记录在本机，用于你查看历史；不会自动改写成业务规则。
- 删除数据：在应用内取消勾选客户会删除对应会话文字；模型设置中可以清除本机 Key；退出应用后可删除 `~/Library/Application Support/Weiyan` 彻底清除本地数据。

完整说明见 [docs/PRIVACY.md](docs/PRIVACY.md)。发现安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 目录结构

```
weiyan-sales-assistant/
├── electron/              # 主进程、IPC、窗口布局、访问策略
│   ├── main.cjs
│   ├── preload.cjs
│   ├── access-policy.cjs
│   └── window-layout.cjs
├── design/                # 界面源文件（自包含 HTML 原型）
│   └── 微言-品牌配色-离线交互体验.html
├── src/                   # 界面桥接层（在原型上接入真实能力）
│   ├── prototype-bridge.js
│   ├── ai-bridge.js
│   ├── layout-bridge.js
│   ├── ux-bridge.js
│   └── startup-bridge.js
├── server/                # 本地服务：存储、导入、生成、校验
│   ├── service.mjs
│   ├── store.mjs
│   ├── generation.mjs
│   ├── sales-intelligence.mjs
│   ├── wechat-native.mjs
│   └── native/            # Python 只读读取器 + SQLCipher + zstandard
├── scripts/               # 构建与打包（含 prepare-windows.mjs）
├── windows-wechat-reader/ # Windows 微信读取工具（.NET 10 / UI Automation）
├── tests/                 # Node 测试（51 项）
└── docs/                  # 架构、隐私、FAQ、截图
```

## 开发与测试

```bash
npm test          # Node 内置测试，全部使用合成数据
npm run build     # 将 design/ 原型与 src/ 桥接层构建到 dist/
npm run desktop   # 启动 Electron
```

测试不会读取真实微信数据，也不会调用真实模型服务。界面构建是确定性的：`design/微言-品牌配色-离线交互体验.html` 是界面唯一来源，`src/*.js` 在其上追加真实能力。

贡献前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。提交内容中不要包含真实聊天记录、密钥、数据库或个人信息。

## 已知限制

- 桌面端仅验证 macOS Apple Silicon + 微信 4.1.13。Windows 侧的微信读取工具已在实机验证可读取消息，但桌面端尚未接入，Windows 上还不能在微言界面里直接读取聊天。
- 首次取钥依赖临时微信副本和调试器，微信更新后可能失效。
- 只处理私聊文字；群聊、图片、语音、视频和朋友圈不参与生成。
- 模型输出质量取决于你提供的资料与模型本身；校验只能拦截部分事实性错误。
- 应用未做 Apple 开发者签名和公证，首次打开可能需要在「系统设置 → 隐私与安全性」中允许。
- 目前没有自动更新；升级请重新拉取源码构建。

更多问题见 [docs/FAQ.md](docs/FAQ.md)。

## 贡献

欢迎 Issue 和 PR：修复兼容性、完善文档、增加测试、改进提示词与校验规则都可以。请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 免责声明

本项目与腾讯、微信、DeepSeek 及其他模型服务商没有关联。请仅在你**本人拥有并已登录**的设备与账号上使用，遵守当地法律、微信服务条款和你所在组织的合规要求。不得用于未经授权的数据读取、骚扰、欺诈或批量营销。使用本软件产生的一切后果由使用者自行承担。

## License

[MIT](LICENSE) © Weiyan contributors

第三方组件许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
