# @gooftoken/dsh-gooftoken-plugin

DeepSeek Harness 插件：在左侧侧栏提供「若智词元」面板，用于登录 GoofToken 账号、查看额度、配置网关模型与网页搜索，并管理宿主级远控。

## 面板

```text
若智词元
├── 账号      登录 / 账号信息 / 退出
├── 额度      档位 / 周月窗口 / 按量余额
├── 模型      加载目录 → 勾选调用 ID → 保存
├── 搜索服务  启用 GoofToken 网页搜索
└── 远控      总开关 / 自动共享 / 通知 / 标题 / 会话 / 设备
```

- **账号**：RFC 8628 设备授权登录；显示头像、名称、邮箱、账号 ID、档位与令牌到期时间；登录态存于宿主凭据库并自动续期。
- **额度**：订阅档位、周/月窗口已用百分比与重置倒计时、按量余额与今日、累计消费，按浏览器时区显示。
- **模型**：从网关目录加载当前账号可调用的模型与档位，回显现有配置，勾选后保存并收起，可同时设为默认模型；也可手动填写 AI API Key。
- **搜索服务**：把网页搜索切到 GoofToken 网关（`deepseek-official` + `gt-search`）。
- **远控**：宿主级总开关、新会话自动共享、回合结束与审批通知、宿主标题、共享会话、待批准与已配对设备。

远控总开关关闭后宿主断开中继隧道，手机端无法发现本机；重新打开后自动重连。空白会话不占额度；归档会自动取消共享，取消归档后需手动重新开启。

不提供 `/gt` 命令，也不迁移旧配置与旧凭据；旧版本需重新安装、登录并配对。

## 安装

```sh
dsh plugin --profile web add @gooftoken/dsh-gooftoken-plugin
```

本地开发可 link 本目录，改代码后重新 build 并重启 DSH。

## 模型与档位

调用 ID 为「公开模型 + 档位后缀」，例如 `deepseek-v4-pro-standard`；裸模型 ID 返回 404。插件按 base model 分组展示档位，默认勾选推荐档位，并按模型族协议写入四个 provider：

| base model 前缀 | provider | 内置档位（均含 `off`） |
| --- | --- | --- |
| `claude` | `gooftoken-anthropic` | low / medium / high / xhigh / max |
| `deepseek` | `gooftoken-anthropic` | low / high / max |
| `kimi`、`glm` | `gooftoken-chat` | low / high / max |
| `gemini-4-hydrogen`、`gemini-4-neon` | `gooftoken-response` | low / medium / high / xhigh |
| `gemini` | `gooftoken-response` | low / medium / high |
| `gpt` | `gooftoken-response` | minimal / low / medium / high / xhigh / max |
| `minimax`、`step`、`hy4`、`mimo`、`ling` | `gooftoken-chat` | low / medium / high / xhigh / max |
| `grok` | `gooftoken-chat` | low / medium / high / xhigh |
| `muse` | `gooftoken-response` | low / medium / high / xhigh / max |
| 其他 | `gooftoken-chat` | low / medium / high / xhigh / max |

四个 provider 指向同一网关，仅 `api` 与 `baseURL` 不同：Anthropic 用根路径，Chat 与 Responses 用 `/v1`，Gemini 用 `/v1beta`。图片输入按目录能力推导；保存时清理旧版的单 provider `gooftoken`。

四个 provider 的推理请求都会携带当前 DSH 会话 id 的协议会话头（Anthropic `X-Claude-Code-Session-Id`、Chat `session_id`、Responses `session-id`、Gemini `X-Session-Id`），同一会话内保持稳定。

网页搜索固定使用 `gt-search`，与所选模型无关，不消耗所选模型额度；只启用搜索时不改动模型 provider。

## 配置

bundle 配置只保留部署与默认值，宿主级开关由面板写入凭据库并在运行时覆盖。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 插件总开关 |
| `issuerUrl` / `relayUrl` / `gatewayUrl` | 官方地址 | 本地联调可覆盖到 loopback |
| `clientId` | `dsh-gooftoken-plugin` | 本地联调可覆盖 OIDC client_id |
| `nodeName` | `''` | 宿主默认显示名，面板「宿主标题」可覆盖 |
| `notifyOnTurnEnd` / `notifyOnApproval` | `true` | 通知默认值 |
| `webuiE2ee` | `true` | WebUI 数据面 E2EE，失败回退明文 |
| `defaultModel` | `''` | 空则从用户选中的模型自动挑 |

默认连接官方部署：issuer `https://www.gooftoken.cloud`、模型网关 `https://code.gooftoken.cloud`、中继 `wss://mp.goof.com.cn`。非 loopback 的覆盖会被拒绝。

## 安全

- AI API Key 只由宿主进程接收，写入 `$DSH_HOME/.credentials.yaml` 的 `GOOFTOKEN_API_KEY`，不进入浏览器与日志。
- 设备授权与模型目录请求经宿主控制路由，由 WebServer 准入并校验 owner Peer（旧版 Host 回退 `connection.admit`）；手机远控页不注册面板。
- 签发接口接受官方 Harness 的 OIDC client；DSH 使用 `dsh-gooftoken-plugin`，只返回当前用户自己的同名专用 Key，响应 `no-store`。
- 远控身份密钥、E2EE 私钥与 TOFU pin 存于宿主凭据记录 `dsh-gooftoken-plugin/state`，私钥不出设备。

## 维护

图标源为 `assets/icon.svg`，`assets/icon.png` 由其导出，不要手改；构建与测试见仓库 `docs/DEVELOPMENT.md`。

Apache-2.0
