# 把脱敏接到 Juscite 的模型请求上

对应 LCA #3、#4、#15 和 Juscite [#232](https://github.com/laubeing-droid/juscite/issues/232)、[#233](https://github.com/laubeing-droid/juscite/issues/233)。宿主取 [e02b580](https://github.com/laubeing-droid/juscite/tree/e02b580828ccc4905f5ae89376ff9e1311b0d3dc)，使用其锁定的 Pi 1.7.0 及宿主自己的 SDK 补丁。

**已在隔离副本实际接线，未合到 Juscite。** [最小补丁](outbound.patch)面向有权访问宿主源码的集成人员。律师不用改工作区、文件夹或聊天时的显示方式。模型收到的材料、工具引用和会话标识使用单独的临时副本。宿主原有的身份、文件访问和联网授权继续执行。

[桌面接驳实测与复跑说明](../../docs/field-trials/host/README.md)覆盖真实 Electron、DSH、复核及签署文件领取。另应用 [桌面补丁](desktop.patch) 修复主窗口点复核无响应及签署后停在等待的问题。两份补丁都只交给宿主维护者。

[桌面模型接驳回执](../../docs/field-trials/host/runtime.json)取自[独立启动脚本](runtime-trial.mjs)。隔离 Electron 走主进程 IPC、startReviewedRuntime、真实 Pi 对话和 KS 后台数据库任务。三次会话请求、两次知识库请求由回环 HTTP 服务实收。修复首轮能发、后续带 SDK 诊断字段被拒的问题。授权来源和待保护内容由测试预先指定，仍需宿主维护者接入正式的本机授权与资料选择。[复跑步骤及限制](../../docs/field-trials/host/README.md#桌面模型接驳)。

## 复验

在 LCA 根目录使用 Node 26，先安装 packages/engine 的锁定依赖。指定 Juscite 该提交的干净检出目录。脚本只复制所需的已跟踪文件到临时目录，核对补丁，安装宿主依赖，运行宿主构建和 [replay.mjs](replay.mjs)，退出时删除临时目录。不要在正在合入其他功能的主线直接应用补丁。

```sh
bash integrations/juscite/verify-isolated.sh /path/to/juscite > /tmp/juscite-replay.json
```

云机直接取 SheetJS 的 CDN 压缩包返回 403。下面的命令改用同一宿主已跟踪的 0.20.3 源码目录，校验 Git 树后在临时目录打包并改临时锁，未跳过表格。未证明与 CDN 压缩包逐字节一致。只在隔离环境编译 runtime 和加载所列模块，未启动完整桌面或连接真实模型。

```sh
JUSCITE_OFFICE_PYTHON=$(python3 -c 'import sys; print(sys.executable)') JUSCITE_REVISION=e02b580828ccc4905f5ae89376ff9e1311b0d3dc bash integrations/juscite/verify-isolated.sh /path/to/juscite --host-xlsx > /tmp/juscite-replay.json
```

指定 JUSCITE_OFFICE_PYTHON 会增跑 OCR 实验，该 Python 在 -I 模式下需要 Pillow 和 pypdfium2。未指定则不运行 OCR，不可把结果当作验过上传。已有构建好的隔离副本也可执行 `node integrations/juscite/replay.mjs /path/to/patched-juscite`。安装依赖需要软件源。业务验证不需任何真实凭证，HTTP 接收端仅监听 127.0.0.1，模型回复为合成流。材料阅读器和媒体面板通过原有 fetchExternal 注入点在本机接收，未请求外部地址。

[旧版](results.json)共 13 次请求，11 个阻断反例。[新一轮](host-results.json)主测试记录 14 次实际 HTTP 请求。11 次返回 200，两次收到 429，一次接收端读完整包后断线。首次限流与断线均以相同副本重试成功，最后一次限流后撤销，未再收到第二包。检查完整请求体、路径、请求头、可解码的图片和已知合成标记，没有发现本轮指定的原值或原图。18 个反例按预期停止。工具 ID 配对正确，接收端请求体和本地记录的哈希一致。

25 次成功的 prepareOutbound 回调合计 235.0 毫秒，单次最长 126.2 毫秒，主测试进程峰值 229 MiB。本轮首次使用每一对已核图片时要再解码，检查副本是否不透明、大小相同、像素确有变化且没有其他文本块或尾随数据。此检查只说明字节和画面有变化，不证明该遮的位置全部遮住。只测本机查找和复验，未计首轮识别、准备对照资料和人工核图。未产生模型服务费。样本只覆盖已列出的任务和协议，不能推断真实外发未脱率。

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
|runtime/src/cli/serve-entry.ts，delegate/pi/live-turn.ts|给模型、决策列和工具传入类型化回调，移除空闲回收日志中的真实会话号|由受信入口调用 startReviewedRuntime(delivery) 向 initDelegate 传两项绑定，以当前已登录身份、事项、工作区权限及使用目的选取本机资料。尚未配置回调时外发会暂停，不能直接拿此补丁替换日用版|
|delegate/pi/models.ts、outbound.ts|streamFn 在占用模型并发名额前生成副本。SDK 完成原生搜索、结构化格式、历史及自定义 onPayload 处理后再次检查。API Key 由提供方添加，去掉用户头、额外元数据和会话遥测。校验目标来源及最终请求体，重试重新检查。保留流式响应|核对真正的服务商、完整端点、API、模型和账号。不要把 127.0.0.1 转发地址直接当成安全的本机模型。Codex OAuth 改用 SSE 的分支及其他供应商还需授权实测|
|delegate/pi-delegate.ts、pi/projection-text.ts|Decision 单独检查 input 和全部题目、选项、描述，禁止变更目标和静默忽略出站拒绝。摘要和插件文本经 Pi 同一路径|摘要、后台、插件文本可能没有 sessionId，必须在任务发起时绑定本机上文，禁止挑选最近打开的案件|
|delegate/pi/tool-wrapper.ts|原身份检查后把当前工具许可的参数映射到本机真实值。工具结果和报错随下轮模型请求再检查|绑定当前模型、会话和调用，按工具声明逐字段处理。read.path 示例及单份已核附件 read_document_attachment.attachmentId 已接通，其他工具保留原有参数校验，严禁全局查找替换或将任意路径当作已授权引用|
|plugins/dsh-engine/knowledge/retrieval-plan.mjs|重排依旧先核准预览。预览与发送使用同一副本，复查正文、受众、时效和原访问权限|knowledge/index.js 将宿主的 resolveKnowledge 绑定到 reviewedRetrieval。保留用户现有预览确认，本地检索可继续|
|workspace/materials-lib/mj-vision.js、ocr-runner.js 及 workspace/video/adapters.js|远程识图检查实际请求中的图和文字。OCR 在远程上传前选择核准 PNG，拒绝跳到未核验上传来源|在阅读器、OCR 上下文及影片上下文注入同一策略。已实测阅读器及媒体面板的静态图。createMaterialOcrService 传入 resolveOutbound。自定义 OCR 端点实测见下。跨域对象存储需另核收件方|
|knowledge/ks-host.mjs 与 ks/outbound-gate.mjs|独立子进程通过 IPC 向宿主索取指定目标的副本|knowledge/index.js 创建 KsHost 时传入第三参 ctx.connection.resolveKnowledge。保留原 assertOutbound。已用真实数据库跑通空知识库的合成首件分析及建页，其他知识库模板、供应商和非 fetch 路径仍需接入验证|
|cases/interviews.js、lib/interviews/tts.js、supplement-service.js 和 utils.js|题干和指定短语共用案件插件的 reviewSpeech，先取已核文字，再查对应音频。密钥读取后重新核对，凭证只进入发送端，不进副本处理器|传入对应身份、会话、版本、题目和语音设置的精确绑定。本机逐字朗读仍需本机语音服务|

[可执行绑定](binding.mjs)由本机受信代码创建。示例中的值必须取自当前授权、实际端点及下文建立的 session。不要从聊天参数推断目标。

```js
const delivery = bindJuscite([{
  route: {threadId, provider, api, model, baseUrl}, session, turnId,
  channels: ["pi", "pi-payload"]
}])
startReviewedRuntime(delivery)
```

这是单轮绑定示例。按实际路由的全部字段匹配，切换或结束时调用 delivery.revoke()。长驻宿主需在受信任务开始和结束时更新绑定，按线程和任务隔离并处理并发。replay.mjs 调用真实 initDelegate 和单独的工具包装器。runtime-trial.mjs 另跑完整入口，后者不启用对话工具。SheetJS 分别读回合成 XLS 和 XLSX 并核对金额，内置 knowledge/text-extractor 仅成功提取 XLSX，向接收端单发核准金额。未测试任意工作簿自动提取。

### 访谈朗读和知识库单独复验

[本轮实测](host-continuation.json)沿用 e02b580 和前述接收端。取该提交的干净文件，复用已按 Pi SDK 补丁安装的依赖，重新编译 runtime。主回放 14 次请求的路径、状态、长度以及 18 个停止项、工作簿和 OCR 结果与[上一轮](host-results.json)一致。补丁也通过 7fde0b33 的 git apply --check。仅在 e02b580 上做这轮运行试验。

复跑时在前述带 --host-xlsx 的命令前加 `LCA_SPEECH_TRIAL=1`，需要可执行的 FFmpeg 和含普通话的 eSpeak NG。自定义安装可用 `ESPEAK_BIN` 和 `ESPEAK_ROOT` 指定程序和数据父目录。未启用时不跑朗读对照。两项试验均通过编译后的 DshPluginHost 创建指定插件的服务上下文，消息来自合成数据，未运行整个插件市场或完整案件客户端。

- [朗读](speech-trial.mjs)调用原宿主的 /interviews/speak 处理器与 speakQuestion 服务，使用内存 SQLite、合成身份及测试密钥。只把传输目的地改为本机接收端。原版两次表单都含应遮机构名，题号相同但短语改变时还会播放旧内容。候选收三份已核文字，逐一对照完整题干或短语、日期和金额，均未见指定机构名、会话和本机身份。接收端按收到的文本离线合成普通话，返回的三段 MP3 均独立解码，缓存复用不再请求。测试的七种错误均未增加实收包，包含读密钥时撤权、题干变化、端点报错和身份不符。本机原题干不因脱敏改写。未连接 VoiceRSS，不代表服务商实际音质、可用性或实时音轨保护。
- [知识库](ks-trial.mjs)使用 KsHost、独立 Node 子进程及其真实 fetch 包装器。原宿主把指向 127.0.0.1 的自配模型视为本机请求，实收原文及内部跟踪头。补丁对配置的回环模型来源也要求主进程发回处理好的副本。测试外部域名转入本机、直接配置本机代理两条路，各发一包，保留金额、去除原名和跟踪头。路径错误、模型变更、新内容和撤权每条路均停止。其他未配置为模型的本机地址不受此处保护。该子进程试验未启动数据库。新桌面试验另验 SQLite 和实际知识库插件，其他传输库仍未验。
- 两条路由经 startReviewedRuntime 传至 DshPluginHost。只有案件插件获得 reviewSpeech，只有知识库插件获得 resolveKnowledge。朗读沿用 pi-payload 检查单字段 `{text}`，保留原网络许可。路由按 `provider: 'voicerss'`、`api: 'tts'`、`baseUrl: 'https://api.voicerss.org/'`、model（default 或 voice. 加音色名）、sessionId、caseId（存在时）、真实 revision、principalId、language、purpose（stem 或 phrase）、subject（题目 ID 或短语版本键）精确匹配。历史音频原样保留，旧缓存名不再命中。KS 绑定按 provider 为 ks、api 为 openai 或 anthropic、实际模型和完整请求 URL，允许 pi-payload。重排仅允许 rerank。隔离试验未模拟多用户并行授权。KS 请求本身缺案件字段，同一模型同时服务不同任务时要按授权任务隔离宿主，禁止按最后打开的案件推断。

[OCR 上传实测](ocr-trial.mjs)通过 material-ocr.js 配置自定义端点，跑原有队列、Python 计页和转图、申请、上传、轮询和取结果。接收端在本机，回复为合成文字，不测供应商识别率。路由按 caseId、revision、page、baseUrl、provider 为 ocr、api 为 ocr、model 为 user-endpoint 匹配，channel 为 vision。事先用相同渲染器取得原页，绑定人工指定的遮盖图。成功一件，四次 HTTP 中唯一一次上传的字节和指定副本完全相同。错案零请求。跨域上传、申请后撤权各只收到一份含页序、总页数、语种和格式的申请，均未收到图片。切换后端或重试需重新授权。Google 备用请求、不同服务商、回环地址后再转发的本机代理未作此项验证。

**最小契约**在 [LCA 的 outbound.ts](../../packages/engine/src/outbound.ts) 和补丁内的 delegate/pi/outbound.ts。宿主提供本地函数 `resolveOutbound(route)`，返回绑定实际接收方的 `session.prepareOutbound`。对每个要发的 JSON 调用 `await prepareOutbound({channel, request, signal})`，只向原 SDK 交回返回对象。出错、失效和取消均不得重发原请求。文件引用在本机工具的 `session.resolveTool({threadId, tool, args})` 中按字段查回。生命周期结束立即 `revoke()`。

会话至少按使用者、事项、材料版本、规则、目的、线程和实际接收方隔离。每次回调都重新核实 isCurrent。复用已核原文到副本的精确配对和已核图片字节，不能把本轮待发文字加入 constants 来冒充已审。已签署的工作台文本和 PNG 可从 createStudioOutboundSession 取得。接收方、规则、原件或来源授权变动时废止旧会话。普通工具、模型会话和后台作业不能共用一张全局表。

## 律师看到什么，模型收到什么

|日常动作|本机|独立接收端|
|---|---|---|
|粘贴两张收款截图，再让助手读文件|FileAttachmentStore 保存原始字节、原名及真实路径，历史与本轮附件一起解析|两张核准的 PNG。逐张解码比对全部像素，保留日期与 618.70，身份区域已替换|
|打开或核对某一份材料|本机工具按原身份及权限解析 read.path，可以直接读文件，不必调用模型|需要模型参与时只给限会话引用。接收端看到的工具调用 ID 与相应结果成对，均不同于内部 ID|
|继续追问，压缩历史或生成文书|工具返回带真实路径，历史未改。重排仍显示当前保护副本供核准|重新处理返回、摘要、结构化说明、搜索参数。请求体变动或来源失效时只暂停该次外发|
|图片替换、回退到纯文字 Base64 或重试中撤销|可保留本机材料，另选已核版本|未知图片与未审的编码后备内容不发送。服务商已收首包返回 429 后撤销授权，第二次传输不发生|

上表早期截图证据始于真实宿主的附件暂存和组合，未启动 Electron 剪贴板或模拟真人按键。图片为 380×104 和 380×2048 的合成样本，提前指定了应遮位置。实测的是成品选择和传输，未测自动头像检测、二维码召回或 OCR 准确率。业务界面不增加人工输入步骤，图片预核工作仍需另计。历史附件会被 effectiveAttachmentIds 合并，宿主应先移除已撤销引用，不能只删输入框缩略图。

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

- KS 已验证上述 IPC 路径，未覆盖所有供应商。核对 e02b580 的 [ima-auth-manager.ts](https://github.com/laubeing-droid/juscite/blob/e02b580828ccc4905f5ae89376ff9e1311b0d3dc/shell-source/src/main/ima-auth-manager.ts)，内置 verifiedContract 仍为空。ima-source.mjs 要求只读两工具及 libraryIds，随包 ima-mcp-server.py 还列出其他工具，问答参数是 knowledge_base_id，不能当作已启用的宿主链路。ima_mcp_qa.py 自有 conn.request，需另接，未放宽原准入。独立 MCP、knowledge/branding.py 的 urllib、工作区工具返回的图像和 worker-runner.js、media-generation/worker.py 各自需要在调用前只取已核副本。workspace/voice.js、xfyun-standard.js 的音轨未接入。
- video/adapters.js 的 transcriptionFetch 走音轨、分块及签名上传。静态图保护无法保护原声。云转写和持续媒体尚未接入，此处不能声称保护。请参阅[连续披露与媒体实验](../../docs/field-trials/disclosure/README.md)。
- [Legal Harness 公共合同](https://github.com/laubeing-droid/legal-harness-repo/blob/98d4c4d855cfded8a22e4729a3820a537ec23e19/README.md)把原件限定在本机。签名 SanitizedBundle 经注册链才能进入可出域的 CAS，当前请求副本不能代替该签名。技能正文可经 Pi 处理，技能自带外联工具仍须单查。
- [Juris Calculus 集成合同](https://github.com/laubeing-droid/juris-calculus/blob/df3fa396df9fb5acd1cb1d037fa745df496544aa/docs/contracts/HARNESS_INTEGRATION.md)要求按案件和争点提交核验事实及规则。request_ref、run_ref、case_scope 和[审计包](https://github.com/laubeing-droid/juris-calculus/blob/df3fa396df9fb5acd1cb1d037fa745df496544aa/docs/contracts/AUDIT_BUNDLE.md)的运行摘要用于本机证据重放，不交外部模型。未改消费者代码，未向其发送案卷、映射或真实请求。


[桌面截图与重启复验](../../docs/field-trials/host/README.md#剪贴板截图同时附图与重启追问)进一步走通真实剪贴板 IPC、附件上传和线程入口。模型支持图片且所有附件均对应图片时，Pi 不再把本机文件信息重复拼入用户问题。两张核准图、文字追问、再次主动附图、应用重启共四次请求由本机接收方实收。新图未经核对时没有发送。正式授权、用户按键、自动识别和混合附件仍需另验。

### 从实际聊天框粘贴

[Ctrl+V、发送、重启和换图实测](../../docs/field-trials/host/README.md#在真实对话框按-ctrlv)补上前面的预加载试验缺口。[仅处理截图的候选接口](screenshot.mjs)复用宿主提供的 LCA OcrSession。调用 `await maskScreenshot(ocr, original, required, signal)` 返回候选 PNG、遮盖框和写回报告。未命中、取消或复验残留时不得发送原图。候选始终要经过独立核准，再在当前外发会话中绑定准确的原件与副本。实际试验的自动核准仅接受指定合成图，以独立的字形对照检查结果。

对明确无需模型工具的任务，使用 `withoutModelTools(context)` 取得不含工具声明的副本，仍要逐项验证其余消息和最终请求体。该函数不能代替宿主的工具权限检查。试验拒绝回调工具。需要调用工具的任务继续使用正常的本地工具映射和授权。

### 按模型请求读取一份已核附件

[实际运行回执与命令](../../docs/field-trials/host/README.md#模型要求读取本机附件) · [适配代码](attachment-read.mjs) · [完整接线示例](tool-trial.mjs)

对本次任务只需读取一份已核文书的情况，使用 `createAttachmentReadSession(scope, selection)`，将会话按当前线程、模型、接收方和实际 turnId 交给 `bindJuscite`，限定 `pi` 和 `pi-payload` 两条通道。必须同时提供 `resolveOutbound` 和 `resolveTool`。文件代号仅能用于 `read_document_attachment.attachmentId`。不能据此授权读取任意路径。

- 由本机在原有权限下调用 `FileAttachmentStore.resolveContent` 和 `resolveTurnAttachments`。传入已核原件摘要、相符的完整提取文本、准许该接收方取得的副本及核准问句。模板函数和输出长度处理函数直接取自同一版 runtime。文件名、目录、附件 ID 和本机工具详情留在本机。
- `isCurrent` 要同时确认授权、所选版本和原件仍有效。工具执行和最终请求都检查。真实版本更新或撤销时废止绑定，不能给下一事项复用。试验脚本串行控制授权，并且每次重读小夹具比对摘要。正式宿主应使用不可变版本和现有的失效通知，勿照搬试验用临时文件作为授权来源。
- 这个会话只向模型声明上述读取工具。其他工具、无法证明完整的提取、无法匹配的结果或额外材料需按各自任务重新处理。常规任务仍用原有会话。不能将模型传回的文字或引用直接登记成可信常量。

### 附件连续追问与拒绝后继续

用本目录新版 outbound.patch 套用到干净的 e02b580，按[附件接驳实测](../../docs/field-trials/host/README.md#模型要求读取本机附件)设置 LCA_HOST 和 LCA。运行以下命令，不连接真实提供方。

```bash
LCA_TRIAL_LONG=1 node "$LCA/integrations/juscite/tool-trial.mjs"
```

[第一次失败](../../docs/field-trials/desktop/turns/host-before.json) · [修正后 14 次实收](../../docs/field-trials/desktop/turns/host-long.json) · [短 Word](../../docs/field-trials/desktop/turns/host-docx.json) · [TXT](../../docs/field-trials/desktop/turns/host-text.json) · [同名改稿](../../docs/field-trials/desktop/turns/host-swap.json)

初版把允许的问句与宿主附加的材料清单整体比对，未预填的追问会失败。现在只剥离本次所选原件的完整清单后缀，包括该版宿主首次提取和再次引用的两种模板。其余问句须单独通过正常检查。不得把用户输入追加到受信常量或 prompts。

7,230 字合成 Word 已有本机核准副本。起始两次请求完成附件调用，随后十轮普通追问各一次请求，未另行登记这些问题。下一条未经复核的别案问题被拒，查询本机原会话仍看得到原句。再问一句成功到达，收件端未见被拒原句。跨线程与撤销各零次请求。另一次允许的请求收到无效附件代号，本机拒绝调用。回环 HTTP 记录 14 份正文共 209,583 字节，包含反例的那一次请求。仍重复传输已核历史，模型用量并未随本地检查一起减少。

只改数据库回放时，Pi 仍保留失败请求。现在遇到 outbound_review_new_text 时让该线程下次重建模型上下文。仅外发投影排除该错误码、状态失败、恰好仅有一条用户问题和一条错误的回合。含工具操作、答复、其他错误或额外事件时不丢弃，仍须核准。没有删改本机记录。宿主合入时同时更新补丁和附件适配器。这个试验覆盖已核单附件、已知指令和固定合成回复，不代表自由对话或所有工具已接通。

## 远程 MCP 只读检索

[旧版对照](../../docs/field-trials/desktop/queue/host/mcp-before.json)中，远程端收到原检索词，初始化的客户端名也含本地服务别名。[上轮隔离实收](../../docs/field-trials/desktop/queue/host/mcp-clean.json)使用 e02b580 的 McpToolProvider、锁定的 MCP SDK 和本机 HTTP 接收端。5 次工具调用均收到指定副本，金额未变。两次断线中，一次重连成功，一次撤销后没有再次提交。9 项拒发含并发异会话、换账号、空会话、额外路径、未知内容和写工具。只在本机使用合成数据。

本轮已在相同宿主验证以下变更。

- 注册时比对 LCA 授权的接收方及路由中可用的线程、材料、版本与用途，同一会话不能切到另一条路由。首次核定服务、账号及其权限仍由宿主负责。
- 重连后先重读工具清单。工具撤回只读属性、标为可破坏、下线、重名或参数结构发生变化时禁止重发。仍只允许单个 query 字段。首次已送达的请求不能撤回。
- 同一已核短句里只有一家指定中文机构时，机构名内部的排版空隙和句末空白可复用同一个已核副本。仅当其他文字完全一致、角色代号可识别且唯一时，后续单独查该机构可沿用代号。不同角色有冲突时需明确指代。新增案情和金额更改需另行核定。

将本版 outbound.patch 一次应用于干净的 e02b580。与主对话共用 startReviewedRuntime 的 resolveOutbound 和 resolveTool。Pi 声明和运行时路由分别传递已验证会话，原有工具审批仍看原参数。仅在启用接线的运行时，远程初始化使用固定客户端名。每次 SDK 组装 HTTP POST 后，按线程、服务、工具、地址及有值时的 principalId 重新绑定。调用方需在可信宿主中为目标检索工具登记独立的接收方和会话，例如

```js
const route = {threadId, provider:serverId, api:"mcp-streamable-http",
  baseUrl:new URL(serviceUrl).href, model:toolName, ...(principalId ? {principalId} : {})};
const entry = {route, session:reviewedSearchSession, channels:["pi-payload"]};
```

此处 pi-payload 表示复用已有最终 JSON 检查器。用本机核定的只读服务、查询工具名和账户建立登记，禁止从传入的调用临时批准接收方。session 的 isCurrent 必须随撤销、材料或接收方变更即时失效。不要给检索服务复用聊天模型的允许列表。运行以下命令核对实收。旧版对照仅限本机、未应用此轮 MCP 变更的隔离副本。

```sh
node integrations/juscite/mcp-trial.mjs "$LCA_HOST"
node integrations/juscite/mcp-trial.mjs "$LCA_OLD_HOST" --control
```

试验对 Provider 调用和正式 SDK 传输做了实测。手动路由和 Pi 两个上游入口已编译，未在完整 Electron 界面各跑一次。范围只含已授权、带 readOnlyHint 的 Streamable HTTP 单字段 query。受保护模式下，其他远程调用需另行核定，暂不转交。服务地址、认证头和工具名称须预先核准，不能含案件信息。本地 stdio、任意 Python 子进程自发联网、服务端自行转发和第三方追踪均不在这次证明范围内。

### 远程检索的请求头与工具入口

在启用审核的远程传输上，SDK 初始化和重新发送都会合并用户配置的请求头。接线补丁从发给 SDK 的配置副本中除去常见的本地链路、请求、会话、工作区和文件追踪头。识别时忽略大小写、连字符、下划线。服务认证和服务端分配的 MCP-Session-Id 仍交给协议处理，本地配置与本机工具参数不改。

用 e02b580 的干净副本应用一次本版 outbound.patch，按上文编译 runtime。在 LCA 包根目录执行以下命令，第二个参数指向带有 packages/engine/dist 和本平台依赖的接线包根目录。

```sh
node integrations/juscite/mcp-routes.mjs "$LCA_HOST" "$PWD"
```

实际使用宿主路由、事件总线、SQLite、审批机制、Pi 工具声明和 SDK。手动调用通过试验 HTTP 监听器进入宿主注册的处理函数。Pi 直接调用和工具代理以合成参数执行。服务在回环地址，未让外部大模型决策，也没在 Electron 里点击这些入口。对比[旧接线](../../docs/field-trials/desktop/inspection/packaged/paths-before.json)与[本版实收](../../docs/field-trials/desktop/inspection/packaged/paths-after.json)。前者在 9 个 POST 和 1 个非 POST 请求中带出了配置的追踪头，后者均未带出。两边 9 个 POST 的合成认证均有效，初始化后的 8 个 POST 均携带服务分配的会话号。

受测范围为只读 Streamable HTTP 单字段检索。服务地址、授权凭据和自定义业务头由宿主确认，不能在未识别的自定义头、服务 URL 或凭据里放案件材料。未验证任意 OAuth 服务、任意元数据和第三方工具内部网络。

### 工作区生成图片时的提示词

适用路径为 `plugins/dsh-engine/workspace/images.js` 中的 `generateImageJob`。在 e02b580 中，这个请求只有模型、提示词和数量，另在请求头发送本地任务编号。它不发送参考图片像素。不要用本项结果推断已保护工具返回的图片、独立媒体生成或知识库徽标。

工作区仍按原提示词核对授权，先检查导出权限和域名。只有工作区插件能取得 `ctx.connection.reviewImagePrompt`。宿主将当前案件、线程、操作者、服务地址、模型、用途和原提示词摘要绑定到核准副本。外发前沿用 `resolveOutbound` 和 `pi-payload` 的文字字段检查，取回核准文本，复查一次性授权仍有效，再发给原服务。外部请求使用新编号，工作区 SQLite 按本地原编号查询，重查不重发。未绑定只影响本次生成。本机读图、抠色及其他工作不需要生图权限。

实际接线时由宿主在已有授权步骤建立绑定并在撤销或换案时更新有效性。勿根据模型返回或提示词自行添加授权。[完整调用](image-trial.mjs)中用合成数据预先声明已核副本。测试使用冻结源码、真实 DSH 注入、任务库和 Python 图片处理，接收端仅监听本机。需在包含工作区完整依赖的隔离宿主上应用补丁并编译 runtime，设置 JUSCITE_OFFICE_PYTHON 为已安装 Pillow 的 Python 绝对路径。分别用接线前后的目录运行。

```sh
node integrations/juscite/image-trial.mjs "$BEFORE" --control
node integrations/juscite/image-trial.mjs "$PATCHED"
```

[接线前](../../docs/field-trials/desktop/drain/image-before.json)接收端可读商户名和本地任务编号。[接线后](../../docs/field-trials/desktop/drain/image-after.json)两者均未收到，金额保留，PNG 可读取，查回执不重发。未授权、改金额、换线程、换案、换人、过期和撤销七种请求均未发出。这里以本机 HTTP 接收端代替外部供应商，没有连接付费模型，也未在宿主主线部署。
