## 1.1.1 (2026-12-10)

This was a version bump only for dsh-gooftoken-plugin to align it with other projects, there were no code changes.

## 1.1.0 (2026-12-09)

### 🚀 Features

- **dsh-plugin:** 官方部署地址切换为 gooftoken.cloud ([dd4e961dc](https://github.com/sparkjokerben/gooftoken/commit/dd4e961dc))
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