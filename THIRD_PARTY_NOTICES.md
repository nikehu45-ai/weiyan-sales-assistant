# 第三方组件与许可

本项目以 MIT 许可发布。以下第三方组件按各自许可分发，原始许可文件保留在对应目录中。

## 运行时依赖

| 组件 | 版本 | 许可 | 用途 |
| --- | --- | --- | --- |
| [Electron](https://www.electronjs.org/) | 43.5.0 | MIT | 桌面运行时（内含 Chromium、Node.js） |
| [exceljs](https://github.com/exceljs/exceljs) | 4.4.0 | MIT | 解析 XLSX 业务资料 |
| [mammoth](https://github.com/mwilliamson/mammoth.js) | 1.13.0 | BSD-2-Clause | 解析 DOCX 业务资料 |
| [pdf-parse](https://github.com/mehmet-kozan/pdf-parse) | 2.4.5 | Apache-2.0 | 提取文字版 PDF |
| [SQLCipher](https://www.zetetic.net/sqlcipher/) | 随 `server/native/libsqlite3.dylib` 提供 | BSD-style（ZETETIC LLC） | 以只读方式打开微信加密数据库 |
| [zstandard](https://github.com/indygreg/python-zstandard) | 0.25.0 | BSD-3-Clause | 解压微信消息内容 |

许可原文：

- SQLCipher：`server/native/SQLCIPHER-LICENSE.md`
- zstandard：`server/native/vendor/ZSTANDARD-LICENSE.txt`
- 原生读取器：`server/native/LICENSE`

## 构建依赖

| 组件 | 版本 | 许可 |
| --- | --- | --- |
| [electron-builder](https://www.electron.build/) | 26.15.3 | MIT |
| [Node.js](https://nodejs.org/) | ≥ 22 | MIT（Electron 内嵌运行时另行分发） |

## 说明

- 本仓库不分发微信客户端、模型服务或任何第三方闭源工具。
- 微信、DeepSeek、通义千问等名称和商标归各自权利人所有，本项目与其没有关联。
- 如果你二次分发打包产物，请一并保留本文件及上述许可原文。
