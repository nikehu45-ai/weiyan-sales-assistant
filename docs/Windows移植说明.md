# Windows 移植说明

本分支（`windows`）承载微言的 Windows 相关内容。`main` 分支是 macOS 版本，两者代码不混在同一目录树。

当前 Windows 侧已可用的是 **微信会话读取工具** [`windows-wechat-reader/`](../windows-wechat-reader/)；Electron 桌面端的 Windows 读取接入仍在进行中，见文末「剩余集成工作」。

## 仓库布局

```
electron/                主进程、预加载、窗口布局
server/                  本地服务：会话导入、资料学习、回复生成、本地存储
  native/                macOS 数据库读取器（Python + 平台二进制），Windows 不复用
src/                     界面代码：bridge 脚本与布局样式
design/                  桌面页面基底（原型 HTML）
scripts/                 构建与打包脚本，含 prepare-windows.mjs
windows-wechat-reader/   Windows 微信会话读取工具（.NET 10 / WinForms / UI Automation）
docs/                    架构、隐私、FAQ 与本文
```

## 文件地图与运行入口

- `design/微言-品牌配色-离线交互体验.html` 是当前桌面页面基底；`npm run build` 由 `scripts/build-ui.mjs` 执行 Vite 构建并追加 bridge 脚本。
- `src/prototype-bridge.js` 接微信/会话；`src/ai-bridge.js` 接模型、资料、同步与生成；`src/layout-bridge.js` 处理小窗/拖动/滚动；`src/ux-bridge.js` 负责产品文案与操作；`src/startup-bridge.js` 处理启动流程；`src/desktop-layout.css` 与 `src/ux.css` 是布局样式。
- `electron/main.cjs` 是主进程；`preload.cjs` 只暴露受限的 `window.huida`；`access-policy.cjs` 在权限失败后停止读取；`window-layout.cjs` 控制窗口。
- `server/store.mjs` 使用 Node 内置 SQLite，Electron `safeStorage` 提供加密 codec。本机客户/消息/模型 Key 不进入安装包。
- `server/service.mjs` 管理资料解析、知识检索、版本校验、任务取消、反馈学习；`sales-intelligence.mjs` 提取客户记忆/销售阶段/策略，`conversation-context.mjs` 构造上下文。
- `server/engine-local.mjs` / `generation.mjs` / `model-provider.mjs` 是模型生成与回复规则校验实现。
- `windows-wechat-reader/` 为 .NET 10 / WinForms / UI Automation 的独立读取工具，含单元测试、验证记录与局限说明。

## 基础开发命令

需要 Node.js 22 及以上（依赖 `node:sqlite`）与 npm；Electron 已锁定版本，自带运行时。开发 Windows 读取工具另需 .NET 10 SDK。

桌面端：

```powershell
npm ci
npm test
npm run build
npm run desktop
```

Windows 微信读取工具：

```powershell
cd windows-wechat-reader
dotnet run --project tests/CoreTests.csproj
dotnet publish src/WechatReader.csproj -c Release -r win-x64 --self-contained true -o out/win-x64
```

`npm test` 中 macOS 专用测试会因平台/组件缺失而跳过；**跳过不表示 Windows 原生读取已通过**。

`scripts/prepare-windows.mjs` 为 Windows 打包拉取 `@napi-rs/canvas-win32-x64-msvc`，内部调用 `tar`，在 PowerShell 下需确认可用。`scripts/package-mac.mjs` 使用 `codesign` / `hdiutil`，不能原样作为 Windows 流水线；Windows 正式打包需另写等价脚本。

## macOS 读取路径（移植参考）

macOS 读取通过 Python 子进程访问本机加密数据库，使用只读数据库 + 已提交 WAL 的快照，按数据库名/本地消息 ID 去重。`sourceRevision`、盐值、游标回退和版本升级共同避免旧缓存显示成功但消息过期。收到双方新消息均应更新，旧草稿失效。

`server/native/` 下的 Python 源码仅作只读/WAL/协议参考，其中 `libsqlite3.dylib` 与 `backend_c.cpython-39-darwin.so` 是 macOS 二进制，Windows 需独立依赖与许可，**不要试图直接移植 macOS 密钥流程**。

## Windows 读取路径

`windows-wechat-reader/` 走 UI Automation：只读当前选定微信窗口暴露的可见文字，不解密数据库、不导出全部历史。这条路径已在真实 Windows 微信上验证可读取消息，详见 [VALIDATION.md](../windows-wechat-reader/VALIDATION.md)。

UIA 路径的固有边界（与是否验证通过无关，是这条技术路线本身的性质）：

- 只覆盖当前窗口可见内容，不保证完整历史与后台不可见会话。
- 自动识别的标题与消息是待核对候选，没有客户永久唯一 ID、可靠说话人和完整时间戳。
- 不同微信版本控件结构可能不同；读取失败时提示「未识别到消息」，通常是控件结构变化而非微信没有消息，可用工具内「控件表 / 适配诊断」重新指定标题与消息区域。

## 剩余集成工作：把读取工具接入桌面端

当前 `electron/main.cjs` 中 `connectFolder` 在非 darwin 平台只扫描文件，`wechat-state` 只恢复 macOS 连接，`wechat-import` 使用 macOS reader。**因此桌面端在 Windows 上还不能读取真实聊天**——读取能力在独立工具里，尚未接进 Electron 主进程。

建议做可替换的 reader adapter：`discover / connect / sessions / readIncremental / history / disconnect`。返回稳定账号/会话 ID、消息 ID、角色、时间、顺序、正文和版本/游标；不确定的身份不能静默合并。

现有主进程读取协议与 renderer 调用见 `electron/preload.cjs`。native reader 使用 stdin JSON + stdout NDJSON，`requestId` 关联，终态为 `result` / `done` / `error`。已有 worker 队列防并发堆积，权限失败返回 `WECHAT_PERMISSION_REQUIRED`。新适配需保留这些行为，并处理窗口缩放、切换会话、读取中退出、两进程误启动等情况。

## 许可

保留项目 MIT LICENSE 以及 Electron、SQLCipher、Zstandard、解析器等依赖许可。Windows 读取工具引入的 .NET 运行时依赖许可见 `windows-wechat-reader/` 内说明。
