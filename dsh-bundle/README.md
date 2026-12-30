# @legal-cn-anonymizer/dsh-bundle

这是一个本地文本复核插件：提交文本，在本机核对并签署，再领取脱敏稿；还原稿通过本地链接查看。

逐字替换容易漏改，也容易把原值放进工具结果。插件将识别、人工复核和签署交付连在一起，映射与还原原值保留在引擎的私有目录中。

## 开始使用

请在本机的 DSH 宿主中装载本目录。宿主需支持 Node.js 26，提供 tools、connection、slots 和 React。请勿在远程宿主粘贴材料。

- 使用便携包时，将 `anonymizerRoot` 设为包含 `PORTABLE.json` 的绝对目录。引擎、模型和依赖均已随包提供。
- 使用源码时，先取回 Git LFS 权重、在 `packages/engine` 执行 `npm ci`，再从仓库根执行下列命令。此时 `anonymizerRoot` 设为仓库的绝对目录。

```sh
node packages/engine/node_modules/typescript/bin/tsc -p packages/engine/tsconfig.json
node packages/engine/tools/build-dsh-bundle.ts
```

`vaultDir` 应为应用专用目录，勿与原件或其他材料混放。可通过 `JUSCITE_ANONYMIZER_ROOT`、`JUSCITE_ANONYMIZER_VAULT` 提供相同配置；`policy` 默认为 `balanced`，另有 `light` 和 `max`。

## 在侧栏使用

打开“隐私脱敏”，粘贴文书，选择“开始识别”。本机识别后会显示任务编号和复核入口。编号会自动填入。不关闭侧栏时无需手抄。打开本地复核页，逐项确认，检查金额、日期和遗漏并签署。回到侧栏选择“领取签署稿”。若需要中途关闭侧栏，请先另存编号，重开后选“继续任务”并粘贴编号。一个任务只能领取一次，请选择“保存签署稿”下载签署时的副本，并另存映射文件名。

选择“还原代号”，输入带代号的文本和本机映射文件名。还原链接仅在本机打开，15 分钟后或卸载插件后失效。可再次生成。遮盖与删除不可逆。请保管私有库，勿分享链接。升级时保留同一个 `vaultDir`，勿将私有库打包。

## 工具接口

插件提供两个工具。

1. `pii_scrub_text({text})` 提交材料，返回 `review_required`、`jobId` 和本地 `reviewUrl`，此时没有可领取文本。打开链接完成逐项复核与签署后，再调用 `pii_scrub_text({jobId})` 领取脱敏稿和映射句柄。`text` 与 `jobId` 必须二选一。
2. `pii_rehydrate_text({text,mapHandle})` 返回 `restoreUrl` 和计数；原值仅在引擎所在电脑打开该链接时显示，工具卡与模型均不接收还原原文。

## 实现与边界

源码引擎从配置仓库的 `packages/engine/dist/index.js` 加载。便携包使用 `app/dist/index.js`。缺少构建产物、导入失败、缺模型或验证失败时拒绝交付。识别结果须逐项人工核对。

Host 使用 `tools` 与 `connection` 注入，注册工具及 `/api/legal-cn-anonymizer/{state,scrub,rehydrate}`；Client 保留侧栏与工具卡的 `slots` 注入。服务提供异步 `close()`，宿主卸载时须完成相应资源回收。

源码仓中的 `index.ts`、`client/client.ts` 是维护入口。构建脚本生成 `index.js`、`client/client.js`。引擎服务位于 `packages/engine/src/compat/dsh-service.ts`。
