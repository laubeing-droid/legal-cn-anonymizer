# @legal-cn-anonymizer/dsh-bundle

这是一个本地文本复核插件：提交文本，在本机核对并签署，再领取脱敏稿；还原稿通过本地链接查看。

逐字替换容易漏改，也容易把原值放进工具结果。插件将识别、人工复核和签署交付连在一起，映射与还原原值保留在引擎的私有目录中。

## 开始使用

需要 Node.js 26、已安装的引擎依赖、本地模型和提供 tools/connection/slots 的 DSH 宿主。从仓库根构建：

```sh
node packages/engine/node_modules/typescript/bin/tsc -p packages/engine/tsconfig.json
node packages/engine/tools/build-dsh-bundle.ts
```

将本目录作为 bundle 装载，配置 `anonymizerRoot` 为这个仓库的绝对路径。`vaultDir` 应为应用专用目录，勿与原件或其他材料混放。可通过 `JUSCITE_ANONYMIZER_ROOT`、`JUSCITE_ANONYMIZER_VAULT` 提供相同配置；`policy` 默认为 `balanced`，另有 `light` 和 `max`。

插件提供 2 个工具：

1. `pii_scrub_text({text})` 提交材料，返回 `review_required`、`jobId` 和本地 `reviewUrl`，此时没有可领取文本。打开链接完成逐项复核与签署后，再调用 `pii_scrub_text({jobId})` 领取脱敏稿和映射句柄。`text` 与 `jobId` 必须二选一。
2. `pii_rehydrate_text({text,mapHandle})` 返回 `restoreUrl` 和计数；原值仅在引擎所在电脑打开该链接时显示，工具卡与模型均不接收还原原文。

## 实现与边界

引擎仅从配置仓库的 `packages/engine/dist/index.js` 加载。缺少构建产物、导入失败、缺模型或验证失败时拒绝交付。自动识别质量和发布状态以[项目状态](../docs/construction/S0-S12-STATUS.md)为准，工具可调用不代表生产验收已经完成。

Host 使用 `tools` 与 `connection` 注入，注册工具及 `/api/legal-cn-anonymizer/{state,scrub,rehydrate}`；Client 保留侧栏与工具卡的 `slots` 注入。服务提供异步 `close()`，宿主卸载时须完成相应资源回收。

[Host 源码](index.ts)和[Client 源码](client/client.ts)是维护入口；构建脚本确定性生成既有 `index.js`、`client/client.js`，不要手改生成文件。核心复核与还原合同见[引擎服务](../packages/engine/src/compat/dsh-service.ts)。
