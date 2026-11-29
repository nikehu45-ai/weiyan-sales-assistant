# 贡献指南

感谢你愿意改进微言。这个项目面向真实销售场景，**正确性和隐私边界比功能数量重要**。

## 先读这些

- [README](README.md)：项目定位与边界
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：进程、数据流与安全控制
- [docs/PRIVACY.md](docs/PRIVACY.md)：哪些数据会离开本机
- [SECURITY.md](SECURITY.md)：安全问题如何报告

## 开发环境

- macOS（Apple Silicon）用于本机读取相关改动
- Node.js ≥ 22
- 微信 4.1.13（仅在你需要验证真实读取时）
- Xcode Command Line Tools（首次取钥）

```bash
git clone https://github.com/nikehu45-ai/weiyan-sales-assistant.git
cd weiyan-sales-assistant
npm ci
npm test
npm run build
npm run desktop
```

## 目录约定

| 目录 | 说明 |
| --- | --- |
| `design/` | 界面唯一来源，自包含 HTML。修改界面请改这里 |
| `src/` | 在原型上追加真实能力的桥接脚本 |
| `dist/` | 构建产物，**不要手改，也不要提交** |
| `electron/` | 主进程、IPC、窗口与访问策略 |
| `server/` | 本地服务、存储、生成与校验 |
| `server/native/` | Python 只读读取器与原生依赖 |
| `tests/` | `node:test` 测试 |

新增桥接脚本时，需要在 `scripts/build-ui.mjs` 的 `bridges` 数组中按依赖顺序登记。

## 代码风格

- Node ESM（`.mjs`）与 CommonJS（`.cjs`）按现有文件保持一致。
- 渲染层是原生 JavaScript，不引入框架；保持小步、可读、无构建期转译。
- 面向用户的报错必须是可操作的中文，不暴露本机路径、堆栈或密钥。
- 涉及金额、币种、折扣、交付期限和引用的校验规则，必须同时补测试。
- 不引入遥测、远程配置、自动更新或任何会悄悄上传数据的依赖。

## 测试要求

```bash
npm test
```

- 所有测试必须使用**合成数据**。
- 不要提交真实聊天记录、截图、客户姓名、手机号、API Key、`keys.json`、数据库文件或 SQLCipher 私钥。
- 新增读取器协议字段时，更新 `tests/mac-reader-protocol.test.mjs`。

## 提交 Pull Request

1. 先开 Issue 描述问题或方案，较大改动请先对齐边界。
2. 一个 PR 只做一件事；修复与重构分开。
3. 描述中写清楚：改了什么、为什么、怎么验证、有哪些未验证项。
4. 如果改动影响隐私边界、网络请求或数据保留，必须同步更新 `docs/PRIVACY.md` 和 `docs/ARCHITECTURE.md`。
5. 不要 force-push 已有人 review 的分支。

## 兼容性说明

涉及微信读取的改动，请在 PR 中注明验证环境：

- macOS 版本
- 芯片（Apple Silicon / Intel）
- 微信版本
- 是否完成首次取钥
- 是否读取真实会话（只写「已用本人测试账号验证」，不要附内容）

未验证的改动请在描述中明确写出，不要用「应该可以」代替验证。

## 行为准则

参与本项目即表示你同意：

- 尊重其他贡献者，不进行人身攻击、歧视或骚扰。
- 不提交用于读取他人数据、绕过授权或批量骚扰的功能。
- 不把用户数据、密钥或未公开漏洞细节发到公开 Issue。

维护者可以关闭违反上述约定的 Issue 或 PR。
