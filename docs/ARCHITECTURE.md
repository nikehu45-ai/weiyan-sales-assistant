# 架构说明

本文描述微言的进程边界、数据流和关键安全控制，帮助贡献者快速定位代码。

## 1. 进程与模块

```
┌───────────────────────────────────────────────────────────────┐
│ Electron 主进程 · electron/main.cjs                            │
│  - 单实例锁、窗口与紧凑/完整模式切换                              │
│  - IPC 白名单与来源校验 trusted(event)                          │
│  - safeStorage 加密编解码、本地 SQLite                          │
│  - 拉起 Python 读取器 / 首次取钥子进程                           │
└───────────────┬───────────────────────────────────────────────┘
                │ contextBridge（electron/preload.cjs）
┌───────────────▼───────────────────────────────────────────────┐
│ 渲染进程 · dist/index.html                                      │
│  design/ 原型（自包含 HTML） + src/*.js 桥接层                    │
│  - prototype-bridge.js 本机会话、导入、连接状态                   │
│  - ai-bridge.js        模型配置、自动生成、复制与反馈             │
│  - layout-bridge.js    工作台/小窗布局                            │
│  - ux-bridge.js        列表、设置与提示的交互细节                 │
│  - startup-bridge.js   启动、恢复已授权连接、访问错误处理          │
└───────────────┬───────────────────────────────────────────────┘
                │ window.huida.* → ipcMain.handle
┌───────────────▼───────────────────────────────────────────────┐
│ 本地服务 · server/                                              │
│  service.mjs      动作分发（state / source / rule / generation） │
│  store.mjs        加密 SQLite 实体存储与事务                      │
│  payload.mjs      生成上下文裁剪                                  │
│  generation.mjs   模型输出解析与事实校验                          │
│  sales-intelligence.mjs  客户记忆、意向、案例策略                 │
│  imports.mjs      文档解析（独立 worker，资源上限）                │
│  wechat-native.mjs 本机会话、去重、检查点                         │
│  native/          Python 只读读取器 + SQLCipher + zstandard       │
└───────────────────────────────────────────────────────────────┘
```

界面源文件只有一份：`design/微言-品牌配色-离线交互体验.html`。`scripts/build-ui.mjs` 把它复制到 `dist/` 并按顺序注入桥接脚本和样式。**不要直接编辑 `dist/`。**

## 2. 主进程与 IPC

- `trusted(event)` 校验消息来自主窗口的**主 frame**，且 URL 必须等于 `dist/index.html` 的 `file://` 地址。
- 所有业务 IPC 统一经 `protectedHandle` 包装；错误经 `failure()` 转换成公开错误，不泄漏堆栈和本机路径。
- 生产包会移除 `remote-debugging-*`、`inspect` 等调试开关；`will-navigate` 和 `setWindowOpenHandler` 阻止页面跳转与新窗口。
- 渲染进程启用 `contextIsolation`、`sandbox`，禁用 `nodeIntegration`。
- 页面 CSP 在构建时注入（`scripts/build-ui.mjs`）：默认只允许本地资源，允许原型所需的内联脚本/样式，禁止外部连接、外部字体、框架和对象嵌入。

## 3. 本地存储

`server/store.mjs` 使用 Node 内置 `node:sqlite`（Electron 内嵌的 Node 24 提供）保存实体：

| 实体 | 内容 |
| --- | --- |
| `profile` | 业务线（不同产品线资料隔离） |
| `source` | 导入的业务资料正文与确认状态 |
| `rule` | 报价、交付、边界、优惠规则，含确认/停用状态 |
| `memory` | 表达偏好与销售经验，需人工确认 |
| `wechat_account` / `wechat_conversation` / `wechat_message` | 本机微信账号、会话、文字消息 |
| `generation` | 草稿、输入修订号、依据与校验结果 |
| `feedback` | 复制、已使用、有帮助等本地反馈 |
| `settings` / `wechat_connection` / `wechat_access` | 模型配置、连接记录、权限状态 |

加密：主进程用 `safeStorage.encryptString` 对 JSON 做加密后再写入 SQLite；`safeStorage` 不可用时应用拒绝启动，不会退回明文。消息正文不写入日志。

## 4. 本机微信读取

### 4.1 目录发现

`electron/main.cjs: discoverAccounts()` 在用户选择的目录下寻找 `db_storage/session/session.db`，兼容微信多账号的子目录结构，并按修改时间排序。

### 4.2 首次取钥

当数据库已加密且本机没有可用密钥时，主进程调用 `server/native/bootstrap_keys.py`：

1. 复制一份临时微信应用（约 1.5 GB），不修改原版；
2. 启动临时副本，等待用户完成登录（可能需要手机确认）；
3. 通过 lldb 读取进程内的数据库密钥；
4. 写入应用私有目录 `keys.json`，权限必须为 `0600`；
5. 删除临时副本并重新打开原版微信。

取钥流程只在 Apple Silicon、`/usr/bin/python3`、Xcode Command Line Tools 均可用时执行；任何一步失败都会中止并返回可读错误。

### 4.3 只读读取协议

`server/native/mac_reader.py` 从 stdin 读取一行 JSON 请求，向 stdout 输出 NDJSON：

- `diagnose`：验证账号与密钥，返回会话列表、自身头像和能力信息；
- `history`：按游标分批返回某会话的文字消息，带去重盐值；
- 其他请求返回 `error`。

主进程按 `requestId` 匹配响应，限制缓冲区大小（8 MB）和单次读取时间（180 秒）。`access-policy.cjs` 在权限被拒绝（EACCES/EPERM）或读取超时时暂停后续读取，直到用户显式重新连接。

`wechat-native.mjs` 负责：

- 用 `(账号, 会话, 本地消息 ID)` 生成稳定会话 ID；
- 按数据库名与本地消息 ID 去重；
- 检查游标是否回退，必要时触发完整重建；
- 记录读取器版本，升级后重新核对。

### 4.4 只读保证

- 读取器以只读模式打开 SQLCipher 数据库；
- 不导入群聊、媒体和公众号；
- 不提供发送接口；
- 取消勾选会删除微言保存的该会话文字，不触碰微信数据库。

## 5. 生成流程

1. `service.mjs: generation.create` 读取当前会话上下文（`conversation-context.mjs`），做长度裁剪与手机号/邮箱遮蔽。
2. `payload.mjs` 组装：业务资料、已确认规则、最多 4 个相关资料片段、客户记忆、销售计划、已确认表达偏好。
3. `engine-local.mjs → model-provider.mjs` 调用 OpenAI 兼容的 `/chat/completions`：
   - 远程地址必须 HTTPS；仅允许 `localhost` 使用 HTTP；
   - 禁止重定向；
   - 单次生成总超时 45 秒；
   - 限流与临时服务错误最多重试一次。
4. `generation.mjs: validateReply` 检查结构、金额、币种、计价周期、折扣、交付期限和引用；不通过时带违规原因重写一次，仍不通过则标记 `blocked`，界面禁止复制。
5. 生成过程中业务资料、模型设置或客户消息任一变化，旧结果立即作废（修订号比对）。
6. `generation.verify` 在复制前再次校验；通过后才写入剪贴板。

## 6. 安全控制清单

| 风险 | 控制 |
| --- | --- |
| 页面被注入或跳转 | CSP、`will-navigate` 拦截、禁止新窗口 |
| IPC 被其他 frame 调用 | `trusted()` 校验 sender、frame 和 URL |
| 密钥落盘明文 | `safeStorage` 不可用则拒绝启动 |
| 密钥被转发到其他服务 | 服务地址变更时必须重新输入 Key |
| 聊天泄漏到无关服务 | 只允许用户配置的模型地址；发送前预览；HTTPS 强制 |
| 模型产生超权限承诺 | 金额/币种/折扣/交付期限/引用校验，失败禁止复制 |
| 权限被拒后持续重试 | 失败即暂停，需用户显式重新连接 |
| 文档解析拖垮主进程 | 独立 worker，内存上限 300 MB，25 秒超时 |

更完整的威胁模型与报告方式见 [SECURITY.md](../SECURITY.md)。

## 7. 测试

```bash
npm test
```

测试使用 `node:test`，覆盖：文档解析与大小限制、规则确认与冲突、上下文裁剪、模型输出校验、取消与超时、导入去重、读取器协议、访问策略等共 51 项。测试只使用合成数据，不访问真实微信数据库或真实模型服务。
