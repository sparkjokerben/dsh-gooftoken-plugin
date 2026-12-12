# @gooftoken/dsh-gooftoken-plugin

DeepSeek Harness 插件：在左侧侧栏提供「若智词元」面板，用 OIDC 登录 GoofToken 账号，浏览账号与额度、签发/复用 GoofToken AI API Key、配置模型与网页搜索，并管理宿主级远控开关。

## 功能

- **侧栏面板**：左侧侧栏新增「若智词元」入口，所有配置都在面板内完成，不再提供 `/gt` 命令。面板分为五个区块：
  - **账号**：RFC 8628 设备授权登录（展示授权链接与确认短码）、头像/名称/邮箱/账号 ID/档位/令牌到期时间、Key 来源与最近配置时间、退出登录。
  - **额度**：按主站布局展示订阅档位、周/月窗口的已用百分比与重置倒计时，并读取按量付费余额（钱包余额 + 返利余额）和今日/累计消费；时间按浏览器系统时区显示。
  - **模型**：从 GoofToken 网关目录加载当前账号可调用的模型与档位，自动回显 DSH 当前已配置的调用 ID；勾选后保存，列表自动收起，可同时设为默认模型，也支持手动填写 AI API Key。
  - **搜索服务**：一键把网页搜索切到 GoofToken 网关（`deepseek-official` + `gt-search`）。
  - **远控**：宿主级总开关、新会话自动共享、回合结束/审批通知、宿主标题、共享会话开关（只列出未归档会话）、待批准设备与已配对设备管理。
- **登录后自动续期**：登录态保存在宿主凭据库并可自动刷新；面板轮询登录状态，浏览器确认短码后自动进入已登录视图。
- **一键配置**：面板读取模型目录后，模型与搜索两项独立写入、分别报告，一项失败不影响另一项：
  - `llm-pi-ai.providers.gooftoken-anthropic` / `gooftoken-chat` / `gooftoken-response` / `gooftoken-gemini`（按模型族硬编码的协议自动拆分）与 `agentDefaultModel` 默认模型
  - `web.searchProvider = deepseek-official`、`web-search-deepseek.baseURL/apiKeyEnv/model`（`model` 固定 `gt-search`）
- **远控**：保留中继隧道、按 session 共享、宿主级 E2EE、WebUI 全量代理、小程序配对与通知。

## 面板

```text
若智词元
├── 账号      登录 / 账号信息 / 退出
├── 额度      档位 / 周月窗口 / 按量余额
├── 模型      加载目录 → 勾选调用 ID → 保存
├── 搜索服务  启用 GoofToken 网页搜索
└── 远控      总开关 / 自动共享 / 通知 / 标题 / 会话 / 设备
```

远控总开关关闭时宿主会断开中继隧道，手机端无法发现本机；重新打开后隧道自动重连。共享会话仍按 session 管理，空白会话不占额度；已归档会话不会出现在共享列表中。

## 安装

```sh
dsh plugin --profile web add @gooftoken/dsh-gooftoken-plugin
```

本地开发可直接 link 本目录；修改后重新 build 并重启 DSH。

## 使用

1. 打开左侧「若智词元」面板，在「账号」区块登录：点击「登录 GoofToken」，打开授权页并确认短码。
2. 登录后在「额度」查看网关订阅额度与按量余额；额度通过 AI API Key 调 `GET /v1/usage` 读取。
3. 在「模型」区块加载目录（会回显当前配置），勾选模型档位后保存并自动收起；需要网页搜索时在「搜索服务」区块启用。
4. 在「远控」区块管理宿主总开关、自动共享、通知、标题，以及每个会话的共享状态。

不保留 `/gt` 命令，也没有旧配置/旧凭据迁移；旧用户请重新安装、重新登录并重新配对。

## 模型与档位

GoofToken 的调用 ID 是「公开模型 + 档位后缀」，例如 `deepseek-v4-pro-standard`，裸模型 ID 会 404。「模型」区块因此：

1. 读取 `/v1/models`（已按当前账号过滤），按 base model 分组；
2. 按 base model 展示档位，默认勾选每个模型的推荐档位；
3. 按模型族协议把选中的真实调用 ID 写入四个 provider（`gooftoken-anthropic`、`gooftoken-chat`、`gooftoken-response`、`gooftoken-gemini`）；图片输入（`input`）按目录能力推导，推理档位（`reasoningEfforts`）与协议归属都按 base model 前缀在插件内硬编码：图片模型显式关闭档位，未知模型回退 Chat Completions 并声明 low / medium / high / xhigh / max 档位。

四个 provider 都指向同一个网关，只是 `api`/`baseURL` 不同（Anthropic 用根路径，Chat/Responses 用 `/v1`，Gemini 用 `/v1beta`）；旧版单 provider `gooftoken` 会在保存时清理。

协议归属与内置档位（均含 `off`）：

| base model 前缀 | 协议 provider | 内置档位 |
| --- | --- | --- |
| `claude` | `gooftoken-anthropic` | low / medium / high / xhigh / max |
| `deepseek` | `gooftoken-chat` | low / high / max |
| `gemini-4-hydrogen`、`gemini-4-neon` | `gooftoken-response` | low / medium / high / xhigh |
| `gemini` | `gooftoken-response` | low / medium / high |
| `gpt` | `gooftoken-response` | minimal / low / medium / high / xhigh / max |
| `kimi`、`glm` | `gooftoken-chat` | low / high / max |
| `minimax`、`step`、`hy4`、`mimo`、`ling` | `gooftoken-chat` | low / medium / high / xhigh / max |
| `grok` | `gooftoken-chat` | low / medium / high / xhigh |
| `muse` | `gooftoken-response` | low / medium / high / xhigh / max |
| 未知模型 | `gooftoken-chat` | low / medium / high / xhigh / max |

网页搜索固定使用 `gt-search`，与所选模型无关；网关把它当作 DSH 原生 web_search 辅助请求，直接执行搜索并返回原生搜索块，不消耗所选模型的额度。只启用搜索时不会改动模型 provider。

## 配置

bundle 配置只保留部署与默认值；宿主级开关由面板写入凭据库并在运行时覆盖。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 插件总开关 |
| `issuerUrl` / `relayUrl` / `gatewayUrl` | `''`（官方地址） | 仅本地联调：覆盖到 loopback，例如 `http://127.0.0.1:8080`、`ws://127.0.0.1:8090`、`http://127.0.0.1:8082` |
| `clientId` | `''`（`dsh-gooftoken-plugin`） | 本地联调时可覆盖 OIDC client_id |
| `nodeName` | `''` | 宿主默认显示名；面板「宿主标题」可覆盖 |
| `notifyOnTurnEnd` / `notifyOnApproval` | `true` | 通知默认值；面板开关会覆盖 |
| `webuiE2ee` | `true` | WebUI 数据面 E2EE；失败回退明文 |
| `defaultModel` | `''` | 空 = 从用户选中的模型中自动挑 |

面板写入的宿主开关：`remoteEnabled`（远控总开关）、`autoShare`（新会话自动共享）、`notifyOnTurnEnd`、`notifyOnApproval`。

默认连接官方部署：issuer `https://www.gooftoken.cloud`、模型网关 `https://code.gooftoken.cloud`、中继 `wss://mp.goof.com.cn`。为本地联调，`issuerUrl` / `relayUrl` / `gatewayUrl` 可覆盖到 loopback（`localhost` / `127.0.0.1`）；非 loopback 覆盖会被拒绝，不开放自建/任意域名。

## 安全模型

- AI API Key 只由宿主进程接收，写入 `$DSH_HOME/.credentials.yaml` 的 `GOOFTOKEN_API_KEY`；不进入浏览器、不写会话、不写日志。
- 设备授权与模型目录请求都经宿主控制路由；控制路由用 `connection.admit` 校验宿主浏览器会话，手机远控页不注册面板。
- 服务端签发接口只接受 `dsh-gooftoken-plugin` OIDC client，只返回当前用户自己的专用 Key，响应 `no-store`。
- 远控的长期身份密钥、E2EE 私钥与 TOFU pin 存在宿主凭据记录 `dsh-gooftoken-plugin/state`；私钥不出设备。
- 搜索请求经 GoofToken 网关转发，由网关的搜索上游执行；详见 `docs/DSH-GOOFTOKEN.md`。

## 图标

`assets/icon.svg` 是唯一图标源（圆角品牌图标矢量）；`assets/icon.png` 由它导出为 648×648 位图，不要手改。侧栏使用内联的单线 GT 字母，跟随 `currentColor` 和主题色。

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
