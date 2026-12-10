# @gooftoken/dsh-gooftoken-plugin

DeepSeek Harness 插件：用 OIDC 登录 GoofToken 账号，一键签发/复用 GoofToken AI API Key，并按需配置模型与网页搜索，同时保留原 remote-control 的远控能力。

## 功能

- **账号登录**：`/gt login` 走 RFC 8628 设备授权：宿主申请设备码并轮询，任意浏览器打开授权页确认短码即可完成，登录态保存在宿主凭据库并可自动刷新；`/gt status` 查看账号、令牌到期时间与远控状态。
- **一键配置**：`/gt setup` 用登录态向 GoofToken 申请/复用一把专用 AI API Key（调用模型网关的 `sk-` 密钥），拉取模型目录后在 **Web UI 弹层里选择配置模型和/或网页搜索**；两项独立写入、分别报告，一项失败不影响另一项：
  - `llm-pi-ai.providers.gooftoken`（模型 provider）与 `agentDefaultModel` 默认模型
  - `web.searchProvider = deepseek-official`、`web-search-deepseek.baseURL/apiKeyEnv/model`（`model` 固定 `gt-search`）
- **登录后询问**：登录成功会问“是否现在一键配置”，默认是；选是后进入配置弹层，选择配置模型和/或网页搜索。
- **手动兜底**：`/gt` 菜单里可手动填写 AI API Key，不依赖服务端签发接口。
- **远控**：`/gt remote` 保留中继隧道、按 session 共享、宿主级 E2EE、WebUI 全量代理、小程序配对与通知。

## 安装

```sh
dsh plugin --profile web add @gooftoken/dsh-gooftoken-plugin
```

本地开发可直接 link 本目录；修改后重新 build 并重启 DSH。

## 使用

```text
/gt                          打开 GoofToken 菜单
/gt login                    登录 GoofToken（设备授权）
/gt setup [keep-default]     签发/复用 AI API Key，并按需配置模型和/或网页搜索
/gt status                   查看账号、配置、隧道和配对状态
/gt logout                   退出登录并清理本机凭据
/gt remote on|off|status     开启/关闭当前会话远控，或查看状态
/gt remote name [标题|reset] 自定义宿主标题
/gt remote approve <安全码>  批准首次连接的远控客户端
/gt remote reset <id|安全码> 重置客户端密钥
```

不保留 `/remote` 命令，也没有旧配置/旧凭据迁移；旧用户请重新安装、重新登录并重新配对。

## 模型与档位

GoofToken 的调用 ID 是「公开模型 + 档位后缀」，例如 `deepseek-v4-pro-standard`，裸模型 ID 会 404。`/gt setup` 因此：

1. 读取 `/v1/models`（已按当前账号过滤），按 base model 分组；
2. Web UI 弹层按 base model 展示档位，默认勾选每个模型的推荐档位；
3. 只把选中的真实调用 ID 写入 provider，并按目录能力写入图片输入（`input`）与推理档位（`reasoningEfforts`）；非推理模型显式关闭档位。

网页搜索固定使用 `gt-search`，与所选模型无关；只配置搜索时不会改动模型 provider。

没有 Web UI 连接时（纯终端），会按“所有模型 × 推荐档位”兜底并在结果里提示，不会弹问题卡片。

## 配置

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 插件总开关 |
| `issuerUrl` / `relayUrl` / `gatewayUrl` | `''`（官方地址） | 仅本地联调：覆盖到 loopback，例如 `http://127.0.0.1:8080`、`ws://127.0.0.1:8090`、`http://127.0.0.1:8082` |
| `clientId` | `''`（`dsh-gooftoken-plugin`） | 本地联调时可覆盖 OIDC client_id |
| `nodeName` | `''` | 宿主默认显示名，`/gt remote name` 可覆盖 |
| `notifyOnTurnEnd` / `notifyOnApproval` | `true` | 是否发小程序订阅消息 |
| `webuiE2ee` | `true` | WebUI 数据面 E2EE；失败回退明文 |
| `modelProtocol` | `anthropic-messages` | 模型网关协议，可切 `openai-completions` |
| `defaultModel` | `''` | 空 = 从用户选中的模型中自动挑 |

默认连接官方部署：issuer `https://www.gooftoken.cloud`、模型网关 `https://code.gooftoken.cloud`、中继 `wss://mp.goof.com.cn`。为本地联调，`issuerUrl` / `relayUrl` / `gatewayUrl` 可覆盖到 loopback（`localhost` / `127.0.0.1`）；非 loopback 覆盖会被拒绝，不开放自建/任意域名。

## 安全模型

- AI API Key 只由宿主进程接收，写入 `$DSH_HOME/.credentials.yaml` 的 `GOOFTOKEN_API_KEY`；不进入浏览器、不写会话、不写日志。
- 服务端签发接口只接受 `dsh-gooftoken-plugin` OIDC client，只返回当前用户自己的专用 Key，响应 `no-store`。
- 远控的长期身份密钥、E2EE 私钥与 TOFU pin 存在宿主凭据记录 `dsh-gooftoken-plugin/state`；私钥不出设备。
- 搜索请求经 GoofToken 网关转发，由网关的搜索上游执行；详见 `docs/DSH-GOOFTOKEN.md`。

## 开发

```sh
pnpm install
pnpm --filter @gooftoken/dsh-gooftoken-plugin run typecheck
pnpm --filter @gooftoken/dsh-gooftoken-plugin run test:run
pnpm --filter @gooftoken/dsh-gooftoken-plugin run build
pnpm --filter @gooftoken/dsh-gooftoken-plugin run test:dist
```

协议与接口契约见仓库 `docs/DSH-GOOFTOKEN.md`。

## License

MIT
