# @gooftoken/harness-core

GoofToken 各 AI Harness 插件共用的纯 Node 核心：OIDC 设备授权、账号 provision、额度、模型目录、`gt-search` 网页搜索、状态存储、CLI 与 MCP stdio 服务。

包不依赖任何具体 Harness；各插件通过 `GoofTokenService` 与 `HarnessAdapter` 接入自己的配置格式。默认地址与 `issuer` / `gateway` / `client-id` 可覆盖；每个 Harness 使用独立 OIDC client 与同名 AI API Key，服务端需预置对应 client。

## 入口

- `@gooftoken/harness-core`：库与 `GoofTokenService`
- `@gooftoken/harness-core/cli`：通用命令解析与 `runHarnessCli`
- `@gooftoken/harness-core/mcp`：MCP stdio 服务

## 安全

- 凭据默认写入 `~/.gooftoken/<harness>/state.json`，目录 0700、文件 0600，原子替换。
- Key 不进入日志；CLI 只输出账号、额度、模型 ID 与写入结果。
- 所有网络请求支持注入 `fetch`，便于离线测试。
