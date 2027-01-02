## 1.3.1 (2027-01-02)

### 🩹 Fixes

- **dsh:** 放宽 schemastery 依赖以兼容 DSH 0.4.1-alpha.2 ([f36dbe7e9c](https://github.com/sparkjokerben/gooftoken/commit/f36dbe7e9c))

### ❤️ Thank You

- sparkjokerben

## 1.3.0 (2027-01-01)

### 🩹 Fixes

- **dsh-gooftoken-plugin:** 模型目录过滤非文本模型 ([c4f7f19e21](https://github.com/sparkjokerben/gooftoken/commit/c4f7f19e21))
- **dsh-gooftoken-plugin:** 面板错误警告改用 WebUI 原生展示 ([83713af225](https://github.com/sparkjokerben/gooftoken/commit/83713af225))
- **dsh-gooftoken-plugin:** 宿主不再返回额外的成功提示文本 ([42c5a9de50](https://github.com/sparkjokerben/gooftoken/commit/42c5a9de50))
- **dsh-gooftoken-plugin:** 移除面板所有绿色成功报告 ([1317eb8228](https://github.com/sparkjokerben/gooftoken/commit/1317eb8228))
- **dsh-gooftoken-plugin:** 移除模型配置成功后的绿色提示 ([d9fb2cf2d2](https://github.com/sparkjokerben/gooftoken/commit/d9fb2cf2d2))

### ❤️ Thank You

- sparkjokerben

## 1.2.16 (2027-01-01)

This was a version bump only for dsh-gooftoken-plugin to align it with other projects, there were no code changes.

## 1.2.15 (2027-01-01)

### 🩹 Fixes

- **code:** 保留空 catch 中的忽略说明注释 ([285bcdb9b6](https://github.com/sparkjokerben/gooftoken/commit/285bcdb9b6))

### ❤️ Thank You

- sparkjokerben

## 1.2.14 (2026-12-31)

This was a version bump only for dsh-gooftoken-plugin to align it with other projects, there were no code changes.

## 1.2.13 (2026-12-30)

This was a version bump only for dsh-gooftoken-plugin to align it with other projects, there were no code changes.

## 1.2.12 (2026-12-27)

This was a version bump only for dsh-gooftoken-plugin to align it with other projects, there were no code changes.

## 1.2.11 (2026-12-24)

### 🩹 Fixes

- **dsh:** 放宽 schemastery 依赖以兼容 DSH 0.4 ([eb7628ea49](https://github.com/sparkjokerben/gooftoken/commit/eb7628ea49))

### ❤️ Thank You

- sparkjokerben

## 1.2.10 (2026-12-24)

### 🚀 Features

- **dsh:** 适配 DSH 0.4.0-alpha.1 并解除兼容上界 ([be37738f8d](https://github.com/sparkjokerben/gooftoken/commit/be37738f8d))

### ❤️ Thank You

- sparkjokerben

## 1.2.9 (2026-12-24)

### 🩹 Fixes

- **dsh:** 允许模型请求按网关提示等待 60 秒后重试并保留自定义策略 ([27e810acba](https://github.com/sparkjokerben/gooftoken/commit/27e810acba))

### ❤️ Thank You

- sparkjokerben

## 1.2.8 (2026-12-20)

### 🚀 Features

- **plugin:** 各协议推理请求携带稳定会话标识 ([d8e79ad246](https://github.com/sparkjokerben/gooftoken/commit/d8e79ad246))
- **plugin:** DeepSeek 模型改用 Anthropic Messages 协议 ([02879c6a21](https://github.com/sparkjokerben/gooftoken/commit/02879c6a21))

### ❤️ Thank You

- sparkjokerben

## 1.2.7 (2026-12-18)

This was a version bump only for dsh-gooftoken-plugin to align it with other projects, there were no code changes.

## 1.2.6 (2026-12-17)

### 🩹 Fixes

- **gooftoken-plugin:** 修复归档与开启共享之间的竞态 ([5959983be](https://github.com/sparkjokerben/gooftoken/commit/5959983be))
- **gooftoken-plugin:** 自动共享失败重试并清理已归档会话 ([76069df0d](https://github.com/sparkjokerben/gooftoken/commit/76069df0d))

### ❤️ Thank You

- sparkjokerben

## 1.2.5 (2026-12-17)

### 🩹 Fixes

- **client:** 退出登录后清理模型目录错误状态 ([5d33ad0e2f](https://github.com/sparkjokerben/gooftoken/commit/5d33ad0e2f))
- **gooftoken-plugin:** 账号状态确认会话可用性 ([2909c876c4](https://github.com/sparkjokerben/gooftoken/commit/2909c876c4))
- **gooftoken-plugin:** 通过凭据记录锁串行化 OIDC 刷新 ([4c3e6d4514](https://github.com/sparkjokerben/gooftoken/commit/4c3e6d4514))

### ❤️ Thank You

- sparkjokerben

## 1.2.4 (2026-12-17)

This was a version bump only for dsh-gooftoken-plugin to align it with other projects, there were no code changes.

## 1.2.3 (2026-12-15)

### 🚀 Features

- **publishing:** 新增 Harness 插件公开仓发布工作流 ([aeb4d9ae00](https://github.com/sparkjokerben/gooftoken/commit/aeb4d9ae00))

### 🩹 Fixes

- **gooftoken-plugin:** 复用 WebServer 准入的 owner Peer ([b18ecddbe4](https://github.com/sparkjokerben/gooftoken/commit/b18ecddbe4))
- **dsh:** 从宿主 profileContext 读取 DSH 版本 ([222e5a4826](https://github.com/sparkjokerben/gooftoken/commit/222e5a4826))
- **dsh:** 避免 Windows 授权页命令注入 ([fa824fac21](https://github.com/sparkjokerben/gooftoken/commit/fa824fac21))

### ❤️ Thank You

- sparkjokerben

## 1.2.2 (2026-12-14)

### 🩹 Fixes

- **gooftoken-plugin:** 修复插件重载测试的 lint 报错 ([f48dbaf924](https://github.com/sparkjokerben/gooftoken/commit/f48dbaf924))
- **gooftoken-plugin:** 修正 0.2.3 预发布版插件图传输选择 ([03c7583751](https://github.com/sparkjokerben/gooftoken/commit/03c7583751))
- **gooftoken-plugin:** 兼容旧版插件图 SSE 监听 ([5d986fa6f4](https://github.com/sparkjokerben/gooftoken/commit/5d986fa6f4))
- **gooftoken-plugin:** 兼容旧版 owner 认证 URL ([ec388bf1d2](https://github.com/sparkjokerben/gooftoken/commit/ec388bf1d2))
- **gooftoken-plugin:** 改用 pluginEvents Remote 流监听插件图 ([327b61ca13](https://github.com/sparkjokerben/gooftoken/commit/327b61ca13))
- **gooftoken-plugin:** 改用入口 URL 事件获取 owner 认证 ([1d43a7020b](https://github.com/sparkjokerben/gooftoken/commit/1d43a7020b))

### ❤️ Thank You

- sparkjokerben

## 1.2.1 (2026-12-12)

### 🚀 Features

- **plugin:** 未知模型回退 chat 并声明思考档位 ([2855cff5b](https://github.com/sparkjokerben/gooftoken/commit/2855cff5b))
- **plugin:** 模型按协议拆分到四个 provider ([4ca99725f](https://github.com/sparkjokerben/gooftoken/commit/4ca99725f))

### 🩹 Fixes

- **plugin:** Gemini provider baseURL 恢复 /v1beta ([e529d75fd](https://github.com/sparkjokerben/gooftoken/commit/e529d75fd))
- **plugin:** 保持默认模型时不再覆盖账号默认记录 ([48eb91ec6](https://github.com/sparkjokerben/gooftoken/commit/48eb91ec6))

### ❤️ Thank You

- sparkjokerben

## 1.2.0 (2026-12-11)

### 🚀 Features

- **dsh-gooftoken-plugin:** Gemini 思考档位支持 xhigh ([2344e5d7d8](https://github.com/sparkjokerben/gooftoken/commit/2344e5d7d8))
- **dsh-gooftoken-plugin:** 思考档位改为插件内置模型族映射 ([8320fc9c3c](https://github.com/sparkjokerben/gooftoken/commit/8320fc9c3c))
- **plugin:** 图标改用圆角矢量版本 ([8141558062](https://github.com/sparkjokerben/gooftoken/commit/8141558062))
- **plugin:** 图标改用 SVG 源并新增主题色线稿 ([85e582d99e](https://github.com/sparkjokerben/gooftoken/commit/85e582d99e))
- **plugin:** 使用 GoofToken 品牌图标 ([d8d8426dc5](https://github.com/sparkjokerben/gooftoken/commit/d8d8426dc5))
- **plugin:** 额度块对齐主站布局 ([b425e6113d](https://github.com/sparkjokerben/gooftoken/commit/b425e6113d))
- ⚠️  **plugin:** 额度改读网关并回显模型配置 ([cccc8c76fa](https://github.com/sparkjokerben/gooftoken/commit/cccc8c76fa))
- **client:** 搜索服务支持手动 Key ([c71652c5be](https://github.com/sparkjokerben/gooftoken/commit/c71652c5be))
- ⚠️  **client:** 新增「若智词元」侧栏面板 ([a8de164a6a](https://github.com/sparkjokerben/gooftoken/commit/a8de164a6a))
- ⚠️  **plugin:** 用面板控制路由替换 /gt 命令 ([7682d1a951](https://github.com/sparkjokerben/gooftoken/commit/7682d1a951))
- **plugin:** 持久化宿主级远控开关 ([5b83dcdbea](https://github.com/sparkjokerben/gooftoken/commit/5b83dcdbea))

### 🩹 Fixes

- **plugin:** 对齐侧栏图标槽位 ([9d33ecb3c3](https://github.com/sparkjokerben/gooftoken/commit/9d33ecb3c3))
- **plugin:** 侧栏线稿改为细线描边 ([91dcb0d2c1](https://github.com/sparkjokerben/gooftoken/commit/91dcb0d2c1))
- **plugin:** 额度窗口改为按系统时区显示 ([1bd92b77c3](https://github.com/sparkjokerben/gooftoken/commit/1bd92b77c3))
- **client:** 远控关闭时仍可取消会话共享 ([60d5c23f36](https://github.com/sparkjokerben/gooftoken/commit/60d5c23f36))
- **client:** 面板动作后只刷新一次状态 ([1b4ab7c7e7](https://github.com/sparkjokerben/gooftoken/commit/1b4ab7c7e7))
- **client:** 面板字段不再用 label 包裹按钮 ([992e2bbfd4](https://github.com/sparkjokerben/gooftoken/commit/992e2bbfd4))
- **plugin:** 面板会话列表排除子代理并去重待批准设备 ([c5880c79a2](https://github.com/sparkjokerben/gooftoken/commit/c5880c79a2))
- **client:** 手动 Key 模式下重新加载模型目录 ([b30589b735](https://github.com/sparkjokerben/gooftoken/commit/b30589b735))
- **plugin:** 退出登录时保留宿主级开关 ([1bb79dc79a](https://github.com/sparkjokerben/gooftoken/commit/1bb79dc79a))
- **dsh-gooftoken-plugin:** WebView 内弹层与可见性垫片 ([a9a5846d27](https://github.com/sparkjokerben/gooftoken/commit/a9a5846d27))

### ⚠️  Breaking Changes

- **plugin:** 额度改读网关并回显模型配置  ([cccc8c76fa](https://github.com/sparkjokerben/gooftoken/commit/cccc8c76fa))
- **client:** 新增「若智词元」侧栏面板  ([a8de164a6a](https://github.com/sparkjokerben/gooftoken/commit/a8de164a6a))
- **plugin:** 用面板控制路由替换 /gt 命令  ([7682d1a951](https://github.com/sparkjokerben/gooftoken/commit/7682d1a951))

### ❤️ Thank You

- sparkjokerben

## 1.1.1 (2026-12-10)

This was a version bump only for dsh-gooftoken-plugin to align it with other projects, there were no code changes.

## 1.1.0 (2026-12-09)

### 🚀 Features

- **dsh-plugin:** 官方部署地址切换为 gooftoken.com ([dd4e961dc](https://github.com/sparkjokerben/gooftoken/commit/dd4e961dc))
- **lint:** 用 @nx/eslint 接管并铺到全部 TS 项目 ([93dadaf54](https://github.com/sparkjokerben/gooftoken/commit/93dadaf54))
- **ts:** 用 @nx/vitest 推断 test 目标 ([f901f2998](https://github.com/sparkjokerben/gooftoken/commit/f901f2998))
- **ts:** 用 @nx/js/typescript 推断 typecheck 目标 ([e1e6ef589](https://github.com/sparkjokerben/gooftoken/commit/e1e6ef589))
- **dsh-gooftoken-plugin:** 固定网页搜索 model 为 gt-search，并分离 setup 配置目标 ([a24738efb](https://github.com/sparkjokerben/gooftoken/commit/a24738efb))

### 🩹 Fixes

- **dsh-gooftoken-plugin:** 弱网下登录轮询、刷新与签发改为可重试 ([9e7ab79e1](https://github.com/sparkjokerben/gooftoken/commit/9e7ab79e1))
- **dsh-gooftoken-plugin:** npm 发布加 --provenance 以启用 OIDC ([1dc6e37fa](https://github.com/sparkjokerben/gooftoken/commit/1dc6e37fa))

### 🔥 Performance

- **dsh-gooftoken-plugin:** 静态资源走 gzip，shim 插到 base 之后 ([9a43c9036](https://github.com/sparkjokerben/gooftoken/commit/9a43c9036))

### ❤️ Thank You

- sparkjokerben