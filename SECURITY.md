# 安全政策（Security Policy）

## 支持的版本

目前仅对最新的次版本提供安全更新与漏洞修复：

| 版本 | 是否支持安全更新 |
| :--- | :--- |
| `0.3.x` | 支持 |
| `< 0.3.0` | 不再维护，请升级至最新 `0.3.x` |

## 报告安全漏洞

如果您在 `nats-uni` 中发现了潜在安全漏洞（例如协议解析越界、鉴权逻辑缺陷、敏感凭证泄露风险等），**请勿通过公开的 GitHub Issue、Discussion 或 Pull Request 直接披露**，以免影响正在使用本库的生产用户。

请通过以下私密渠道向维护者报告：

- **首选方式**：前往 GitHub 仓库的 [Security Advisories（私密安全公告）](https://github.com/zsh2722/nats-uni/security/advisories/new) 提交漏洞报告。

提交报告时建议附带以下信息，以便快速复现与定位：

1. 受影响的 `nats-uni` 版本与导入入口（`nats-uni`、`nats-uni/web`、`nats-uni/uni`、`nats-uni/wx` 或 `uni_modules`）。
2. 运行环境信息（浏览器/H5、微信小程序基础库版本、uni-app 版本或 Node.js 版本）与 `nats-server` 版本。
3. 最小复现步骤、触发条件及潜在安全影响说明。

## 凭证与日志脱敏提醒

无论是提交安全报告还是常规 Issue，请务必在发送前清理以下敏感信息：

- NATS 连接 `token`、用户名与密码（含嵌入在 `ws://user:pass@host` URL 中的凭据）。
- 完整的 Bearer JWT、NKey 原始私钥种子（`SU...` / `SA...`）或 `.creds` 文件内容。
- 生产环境内网地址、签名服务内部接口地址及含敏感载荷的消息数据。

维护者会在收到报告后尽快评估并在确认后协调修复与发布安全版本。
