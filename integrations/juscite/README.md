# 把脱敏接到 Juscite 的模型请求上

对应 LCA #3、#4、#15 和 Juscite [#232](https://github.com/laubeing-droid/juscite/issues/232)、[#233](https://github.com/laubeing-droid/juscite/issues/233)。宿主取 [7fde0b3](https://github.com/laubeing-droid/juscite/tree/7fde0b338104dcc597436daf77afc1e5c78a8905)，使用其锁定的 Pi 1.7.0 及宿主自己的 SDK 补丁。

**已在隔离副本实际接线，未合到 Juscite。** [最小补丁](outbound.patch)面向有权访问宿主源码的集成人员。律师不用改工作区、文件夹或聊天时的显示方式。模型收到的材料、工具引用和会话标识使用单独的临时副本。宿主原有的身份、文件访问和联网授权继续执行。

## 复验

在 LCA 根目录使用 Node 26，先安装 packages/engine 的锁定依赖。指定 Juscite 该提交的干净检出目录。脚本只复制所需的已跟踪文件到临时目录，核对补丁，安装宿主依赖，运行宿主构建和 [replay.mjs](replay.mjs)，退出时删除临时目录。不要在正在合入其他功能的主线直接应用补丁。

```sh
bash integrations/juscite/verify-isolated.sh /path/to/juscite > /tmp/juscite-replay.json
```

云机取 SheetJS 的 CDN 压缩包时得到 HTTP 403。实测使用下面的命令，**仅临时测试目录**不安装未被这些测试使用的 xlsx。保留原检出和 Pi 锁定版本。官方运行时构建以及下列出站路径通过，不代表整套宿主可安装或表格功能已经验收。

```sh
bash integrations/juscite/verify-isolated.sh /path/to/juscite --omit-xlsx > /tmp/juscite-replay.json
```

已有构建好的隔离副本也可执行 `node integrations/juscite/replay.mjs /path/to/patched-juscite`。安装依赖需要软件源。业务验证不需任何真实凭证，HTTP 接收端仅监听 127.0.0.1，模型回复为合成流。材料阅读器和媒体面板通过原有 fetchExternal 注入点在本机接收，未请求外部地址。

本轮 [结果](results.json) 记录 13 次实际 HTTP 请求。10 次返回 200，两次收到 429，一次接收端读完整包后断线。首次限流与断线均以相同副本重试成功，最后一次限流后撤销，未再收到第二包。检查完整请求体、路径、请求头、可解码的图片和已知合成标记，没有发现本轮指定的原值或原图。11 个反例按预期停止。工具 ID 配对正确，接收端请求体和本地记录的哈希一致。

23 次成功的 prepareOutbound 回调合计 189.5 毫秒，单次最长 100.5 毫秒，整场进程峰值 257 MiB。本轮首次使用每一对已核图片时要再解码，检查副本是否不透明、大小相同、像素确有变化且没有其他文本块或尾随数据。此检查只说明字节和画面有变化，不证明该遮的位置全部遮住。只测本机查找和复验，未计首轮识别、准备对照资料和人工核图。未产生模型服务费。样本只覆盖已列出的任务和协议，不能推断真实外发未脱率。

## 接入已签工作台副本

在受信任的本机宿主中从 `legal-cn-anonymizer` 导入 `createStudioOutboundSession`。传入本机库、明确选择的工作台版本 ID 和宿主作用范围。仅限在用、已签给 AI 的 TXT、Markdown、PNG 或 JPEG 版本。校验原件与输出的签署、收件方和规则，使用期间检查停用或移除标记、文件状态及宿主传入的 `isCurrent()`。回调应核对当前用户、材料、案件、任务、实际接收方、规则与授权代次。外部接口、代理地址、模型、身份、会话或权限改变后撤销原会话。每次重试在实际发送前重新核验。不能把回调写成固定真值接到产品中。

```ts
const session = createStudioOutboundSession(vaultRoot, selectedEditionId, {
  matter, rules, recipient, task, threadId, required, isCurrent,
  tools: [{tool: "read", field: "path", value: selectedLocalPath}],
  constants: trustedProtocolConstants
})
const copy = await session.prepareOutbound({channel: "pi", request, signal})
// Pi 完成最终组装后还要检查 pi-payload。按补丁注册发送前回调。
const local = session.resolveTool({threadId, tool: "read", args: returnedArgs})
// local 只交给现有权限检查和本地工具。工具输出再次经过外发处理。
session.revoke()
```

宿主已持有其他已核片段时，使用底层 `createOutboundSession`。它信任本地调用方对 `reviewed`、`images` 和常量来源作出的决定，不能接受模型或用户请求提交的策略。未见过的自由文字只暂停这一份请求，回到本机核对新增片段后重新绑定。未识别出口、工具参数及未核附件不传原文兜底。工作台不需要配置外部模型。

### 连续追问的实测

在 `packages/engine` 编译后，用 `LCA_BROWSER_DEPS=../browser LCA_CHROMIUM=/usr/bin/chromium node tools/verify-editions.ts`。浏览器签署含折行的合成文书，随后以原件构造 #233 的十句提问，回环 HTTP 接收端核对每一份收到的正文都和实际下载稿相同。十次追加确认均为零。另有一句新歧义被留在本机核对，更换原件后旧会话失效。[逐次数据](studio-trial.json)含签署后绑定、每次处理与本机网络时间。此项使用封闭指令和同一份已核文书，不涵盖任意问题、远程响应时间或人工判断耗时。未把这十轮当作独立盲测。

## 接线位置和职责

|位置|本次改动|合入时还需要的宿主动作|
|---|---|---|
|runtime/src/cli/serve-entry.ts，delegate/pi/live-turn.ts|给模型、决策列和工具传入类型化回调，移除空闲回收日志中的真实会话号|在 main 创建 initDelegate 时绑定 resolveOutbound 和 resolveTool，以当前已登录身份、事项、工作区权限及使用目的选取本机资料。尚未配置回调时外发会暂停，不能直接拿此补丁替换日用版|
|delegate/pi/models.ts、outbound.ts|streamFn 在占用模型并发名额前生成副本。SDK 完成原生搜索、结构化格式、历史及自定义 onPayload 处理后再次检查。API Key 由提供方添加，去掉用户头、额外元数据和会话遥测。校验目标来源及最终请求体，重试重新检查。保留流式响应|核对真正的服务商、完整端点、API、模型和账号。不要把 127.0.0.1 转发地址直接当成安全的本机模型。Codex OAuth 改用 SSE 的分支及其他供应商还需授权实测|
|delegate/pi-delegate.ts、pi/projection-text.ts|Decision 单独检查 input 和全部题目、选项、描述，禁止变更目标和静默忽略出站拒绝。摘要和插件文本经 Pi 同一路径|摘要、后台、插件文本可能没有 sessionId，必须在任务发起时绑定本机上文，禁止挑选最近打开的案件|
|delegate/pi/tool-wrapper.ts|原身份检查后把当前工具许可的参数映射到本机真实值。工具结果和报错随下轮模型请求再检查|绑定当前模型、会话和调用，按工具声明逐字段处理。仅 read.path 示例已接通，其他工具保留原有参数校验，严禁全局查找替换或将任意路径当作已授权引用|
|plugins/dsh-engine/knowledge/retrieval-plan.mjs|重排依旧先核准预览。预览与发送使用同一副本，复查正文、受众、时效和原访问权限|在 reviewedRetrieval 注入同一回调。保留用户现有预览确认，本地检索可继续|
|workspace/materials-lib/mj-vision.js、ocr-runner.js 及 workspace/video/adapters.js|远程识图检查实际请求中的图和文字。OCR 在远程上传前选择核准 PNG，拒绝跳到未核验上传来源|在阅读器、OCR 上下文及影片上下文注入同一策略。已实测阅读器及媒体面板的静态图。OCR 上传代码只做过语法和补丁检查，跨域对象存储需另核收件方|

**最小契约**在 [LCA 的 outbound.ts](../../packages/engine/src/outbound.ts) 和补丁内的 delegate/pi/outbound.ts。宿主提供本地函数 `resolveOutbound(route)`，返回绑定实际接收方的 `session.prepareOutbound`。对每个要发的 JSON 调用 `await prepareOutbound({channel, request, signal})`，只向原 SDK 交回返回对象。出错、失效和取消均不得重发原请求。文件引用在本机工具的 `session.resolveTool({threadId, tool, args})` 中按字段查回。生命周期结束立即 `revoke()`。

会话至少按使用者、事项、材料版本、规则、目的、线程和实际接收方隔离。每次回调都重新核实 isCurrent。复用已核原文到副本的精确配对和已核图片字节，不能把本轮待发文字加入 constants 来冒充已审。已签署的工作台文本和 PNG 可从 createStudioOutboundSession 取得。接收方、规则、原件或来源授权变动时废止旧会话。普通工具、模型会话和后台作业不能共用一张全局表。

## 律师看到什么，模型收到什么

|日常动作|本机|独立接收端|
|---|---|---|
|粘贴两张收款截图，再让助手读文件|FileAttachmentStore 保存原始字节、原名及真实路径，历史与本轮附件一起解析|两张核准的 PNG。逐张解码比对全部像素，保留日期与 618.70，身份区域已替换|
|打开或核对某一份材料|本机工具按原身份及权限解析 read.path，可以直接读文件，不必调用模型|需要模型参与时只给限会话引用。接收端看到的工具调用 ID 与相应结果成对，均不同于内部 ID|
|继续追问，压缩历史或生成文书|工具返回带真实路径，历史未改。重排仍显示当前保护副本供核准|重新处理返回、摘要、结构化说明、搜索参数。请求体变动或来源失效时只暂停该次外发|
|图片替换、回退到纯文字 Base64 或重试中撤销|可保留本机材料，另选已核版本|未知图片与未审的编码后备内容不发送。服务商已收首包返回 429 后撤销授权，第二次传输不发生|

截图证据始于真实宿主的附件暂存和组合，未启动 Electron 剪贴板或模拟真人按键。图片为 380×104 和 380×2048 的合成样本，提前指定了应遮位置。实测的是成品选择和传输，未测自动头像检测、二维码召回或 OCR 准确率。业务界面不增加人工输入步骤，图片预核工作仍需另计。历史附件会被 effectiveAttachmentIds 合并，宿主应先移除已撤销引用，不能只删输入框缩略图。

## 会话与诊断

|数据|本地权威来源及配对|对外或支持包|
|---|---|---|
|threadId、turnId、父子调用|TurnManager → PiDelegate → Agent.sessionId。delegation-runtime.ts 按 parentTurnId 与 callId 查子任务|需要串联时提供按作用域随机生成的短期 ID。SDK 可能使用 prompt_cache_key 及会话请求头。不要原样复用内部会话号|
|历史工具调用、结果、附件引用|projection-text.ts 根据 callId 重建 toolCall 与 toolResult，必要时回查文件。技能经 settings-prompts.ts 注入指令和资源|同一作用域内保持 ID 配对，未知对象不得推断。跨接收方、线程和工具重放已拒绝|
|凭证、trace、异常及用量|网关 discovery 文件中的 sessionSecret 仅用于本机握手，与模型 ID 无关|认证只交指定服务端。请求头、路径、原文、映射及调用栈不进示例报告。SDK 的本机用量占位归零，避免恢复旧账单或破坏历史回放|
|排障|有权限的宿主按本机事件顺序、重试号和接收方查问题，保留原始签署证据|[合成诊断样例](results.json)只给出顺序、固定路由、HTTP 结果、字节数和处理时间。真实对外支持包宜再聚合时间和长度，以免组合识别|

不记录可减少留痕，但丢失重试线索。逐请求随机编号适合无状态问答。需要配对时使用受限的短期映射，由本机授权用户查回，失效后销毁。全局固定号、原值摘要或稀有操作组合仍可关联。测试未验证真实设备的崩溃转储、调试工具、第三方 SDK 日志、备份、过期清理或人工排障速度。没有把临时编号宣称为匿名。

本机 MCP 网关另跑以下 4 项，覆盖跨进程拒绝、密钥轮换、新旧会话、断线重连和发现文件以外的泄漏检查，4 项通过。

```sh
cd packages/engine
node --test --test-force-exit --test-concurrency=1 --test-name-pattern='secret hygiene|key rotation over the pipe|reconnect: gateway restart|cross-process mismatch and wrong secret' test/gateway.test.ts test/gateway-mcp.test.ts
```

## 不能从 Pi 一处保证的范围

- KS 的 ks-host.mjs 启动独立进程，llm-iPdBoifi.mjs 自行发请求。可优先把文本提炼交回已绑定受众的 completeText。IMA 经 ima-research.mjs、外部 MCP 和 ima_mcp_qa.py 发出的请求，及生成图片的 branding.py、media-generation/worker.py 必须各自在调用前处理或只接收已核副本。本补丁不控制这些进程。
- video/adapters.js 的 transcriptionFetch 走音轨、分块及签名上传。静态图保护无法保护原声。云转写和持续媒体尚未接入，此处不能声称保护。请参阅[连续披露与媒体实验](../../docs/field-trials/disclosure/README.md)。
- [Legal Harness 公共合同](https://github.com/laubeing-droid/legal-harness-repo/blob/98d4c4d855cfded8a22e4729a3820a537ec23e19/README.md)把原件限定在本机。签名 SanitizedBundle 经注册链才能进入可出域的 CAS，当前请求副本不能代替该签名。技能正文可经 Pi 处理，技能自带外联工具仍须单查。
- [Juris Calculus 集成合同](https://github.com/laubeing-droid/juris-calculus/blob/df3fa396df9fb5acd1cb1d037fa745df496544aa/docs/contracts/HARNESS_INTEGRATION.md)要求按案件和争点提交核验事实及规则。request_ref、run_ref、case_scope 和[审计包](https://github.com/laubeing-droid/juris-calculus/blob/df3fa396df9fb5acd1cb1d037fa745df496544aa/docs/contracts/AUDIT_BUNDLE.md)的运行摘要用于本机证据重放，不交外部模型。未改消费者代码，未向其发送案卷、映射或真实请求。
