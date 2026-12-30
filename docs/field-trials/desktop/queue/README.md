# Windows 桌面 8617ec56 和 Juscite 接线 cfc1aff5

[安装和使用](../../../LOCAL-WORKBENCH.md) · [项目界面](batch/word.png) · [扫描签署副本](copies/copy.pdf) · [换机及低配复验](../machine/README.md) · [宿主接法](../../../../integrations/juscite/README.md)

在 Windows 10/11 x64 安装，或完整解压便携版后打开 LCA.exe。依赖 .NET Framework 4.8 及 WebView2。先选接收方。同一案的多份材料可新建项目后一起拖入。指定必须遮的内容，检查标记、补遮或保留，逐组确认后签署。只发送下载的副本。签署表示人已核对，程序自检也可能遗漏。还原代号请回到正确的原记录，擦除或烧入像素的遮盖不可逆。转移材料用私有备份，别把它混进对外压缩包。

## 实际交付与回归

- [8617ec56 托管 Windows](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52617056724) 的 [24 步](ci/52617056724.json)通过，包括安装、升级、原生 WebView2 窗口、退出卸载和资料保留、离线推理、stdio MCP、DSH 和隔离剪贴板。扫描签署在打包程序的 Chrome 窗口实跑。[回执](ci/162821690152.json)中的三页下载摘要与这里的 PDF 一致。两张原生窗口截图的 [CI 附件](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52617056724/artifacts/18185381776) 在云端取回时返回 403。仓内截图来自云机。
- [安装载荷](receipt-8617ec56.json)在 Linux 云机构建并解开，EXE 334,963,331 字节，ZIP 342,445,368 字节。13,999 个载荷逐一相同。18 个模型及字体均核对，NER 152,835,832 字节。检查了[卸载清单](uninstall-8617ec56.json)。交付文件和托管机构建来自相同产品提交，未证明两个 EXE 字节一致，未做正式发布签名认证。
- [完整回归](regression-8617ec56.json)在带独立历史草稿的云机 751/751，零跳过，源码、规则和测试运行前后摘要一致。原始底稿校验 8,385 字节、120 行，未提交。[托管回归](ci/52617056601.json)仍红，[Windows](ci/162821690615.json) 731/733、[Linux](ci/162821689974.json) 749/751，均仅缺 rules-canon 的 167、181。Windows 的 cli-full 按既有做法在产品任务的独立窗口站执行。

### 在托管 Windows 上追加两批

[009c8b25 的 25 步](ci/52618985706.json)全部通过，[原始任务](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52618985706)和[计时](ci/162828319406.json)。自 8617ec56 起，产品引擎和构建代码未变。安装、原生窗口与卸载另验。下表是该机构建的程序在 Chrome 中运行实测。两批的原件均未变，未观察到页面外部 HTTP 请求。时间从选择文件到逐份签署、下载完毕，含脚本点击，不含恢复与启动。内存为工作台进程树，CPU 为采样值。

|合成材料|首件可核对|全部领取|CPU|峰值|复开与恢复|
|---|---:|---:|---:|---:|---|
|两份 TXT、两份 Markdown、一份 Word|2.308 秒|15.518 秒|11.406 秒|515 MiB|五件复开并检查代号和事实，不含还原测试|
|五份文书含折行公司名与账号|2.312 秒|14.656 秒|12.297 秒|528 MiB|5/5 下载、复开及原文还原|

另测独立启动到签署写出。8617ec56 托管 Windows 的 TXT、DOCX、PDF 为 13.896、13.837、15.489 秒。009c8b25 分别为 21.817、21.643、23.795 秒。不同运行器与系统开销有波动，不作配对提速比较。单件冷启动仍是慢路径。

## 首轮、复开及还原

[冻结的 5 篇虚构文书](frozen/cases.json)由独立编写者在首测前标注。按出现顺序将 [31 处应遮、70 项保留](frozen/normalize.py)换算为字符区间。不靠候选识别结果确定分母。[首测](frozen/first.jsonl) 27/31，无额外多遮字符。5 份都能签署，这暴露了自动检查的局限。2 份有漏遮，分别涉及地区括号公司名、合同括号字段、合同项下编号及付款账号末行。[修后回放](frozen/packed.jsonl) 31/31，未误改指定保留项。已见材料不再是盲测。旧开发集及[上次识别失误](../scan/README.md)也未被这组结果替代。

[另用打包程序](frozen/result.json)在真实工作台逐组确认默认提议，签署、下载、还原 [5 份副本](frozen/copies)。[首次接收校验](frozen/first-readback.json)误把两个折行代号后的序号算成正文增字。保留第一次失败，对相同文件重新核对，要求代号逐段相同、片段序号和原换行均准确、所有非目标文字一致。5 份本地代号还原与原件逐字相等。没有使用真实案卷。

## 批量处理的实际代价

相同输入、机器及脚本，工作台和子进程固定两个逻辑 CPU，Chromium 和驱动用另外两个。内存不限。计时从选择文件到 5 份全部签署领取，包含脚本逐组点击和等待。CPU 是工作台及其子进程用时。峰值每 50 毫秒采样进程树 RSS 求和，可能重复计共享页，不含浏览器。单位为秒和 MiB。

|版本|打开工作台|第一件就绪|领取全部|CPU|峰值|确认组数|
|---|---:|---:|---:|---:|---:|---:|
|[cd61a7e1](batch/old.json)|0.916|3.560|26.296|23.912|860|28|
|[首版改动](batch/result.json)|0.970|2.804|21.106|15.586|643|28|
|[8617ec56 包内代码](batch/packed.json)|0.796|2.826|21.640|15.490|706|28|

复用本地进程里的模型，每份重新核验模型文件。仅限不超过 1,000,000 字节的纯文本、Markdown，跨材料不复用推理结果、签署或人工确认。工作台退出、换格式、错误、处理中取消或空闲 30 秒后释放。Word 及扫描保留原识别路径。云机单轮最终交付代码少等 17.7%，CPU 少 35.2%，峰值少 17.9%，人工确认次数未降。云机使用包内 JS、模型及本平台运行库。未测真实律师的阅读和修正时间、律所电脑、实际电费和同质量竞品费用。本地推理无外部模型调用费。千倍、费用千分之一、资源降低八成及百万分之一漏率均未证实。

[旧版首次收件](batch/old.json)把“被告为公司职员”中的公司误算成第二名被告。按任职语境独立检查时，[旧版](batch/old-alignment.json)代号一致但确实少 24 个“为”。[新版](batch/packed-alignment.json)对 2 TXT、2 Markdown、1 Word 的 202 处完整目标词、56 项事实和全部其余文字逐一复开比对，同角色跨文件一致，原被告分开。202 处含重复，不能作为独立观察。[暂停](batch/pause.json)时第一件不影响下一件，重启再识别，两件均还原。初次脚本未接受退出确认而超时，修正脚本后完成。

## 十二票现状

均保留开放。Windows 单一桌面形态按最新裁决，旧独立网页和 Linux 发行暂停。全部材料均为合成。云机接线用隔离 Linux Electron 45.5.0，复用同提交的宿主构建依赖、外壳和插件文件，重新从 e02b580 归档、套补丁、编译运行时。真实调用接到本机合成接收端。宿主主线未合并。

|票|用户能做什么与证据|仍需注意|
|---|---|---|
|#1|[设计规范](../../../../DESIGN.md)和[原件与候选并列](batch/first.png)，搜索、补遮、逐组确认、撤销、签署、领取。[整批](batch/complete.png)可看进度|有冲突仍需逐项裁定，未重做所有辅助设备的验收|
|#13|[实际 PDF](copies/copy.pdf)的底层文本移除、14 处标注墨迹和 8 项金额日期由[接收端](copies/copy.json)和[边缘检测](copies/strict.json)核验。[Office 对照](../office-next/README.md)为前轮|视觉 PDF 丢失搜索层。特殊嵌入物、修订、同名异人和低清漏字需核对|
|#16|可安装和便携的 Windows x64 程序，内附模型、stdio MCP 和原生 DSH。新批量对照见上，长表和 47 页为[前轮记录](../turns/README.md)|无实际低配机对照，不能保证弱机能接受等待和峰值|
|#5|5 篇含折行代号原样还原。[本机 DSH 文本还原](host/dsh.json)、前轮[模型改稿](../follow-on/README.md)|需要在正确版本选择具体代号，不能从烧入像素、无映射的改稿还原|
|#7|本次同一项目五件、不同角色。另有[项目与接收方](../follow-on/final-project.jsonl)的既有对照|同名不证明同一人，跨案复用需重新核对|
|#8|本次暂停后继续、[附件变更](host/host-swap.json)首次请求后阻断工具读取。[历史与停用](../follow-on/README.md)|无法收回已外发副本，不保证外部存储的删除|
|#14|前轮[换库和备份](../follow-on/README.md)及本次托管安装升级保留数据|未在两台物理办公电脑之间迁移，草稿需另核对|
|#3|[长附件](host/host-long.json)实收 14 次，十轮普通追问零追加确认，另案未核问题不出网。[短 Word](host/host-docx.json)和[纯文本](host/host-text.json)也跑通|限授权单附件，未覆盖所有浏览器、代码、Python、工具和网络出口|
|#4|远程 MCP 从[握手泄露服务别名和原查询](host/mcp-before.json)到[5 次实收核准副本](host/mcp-clean.json)。9 次拒发覆盖重连、换账号、异会话等。[Pi 等路径](host/replay.json)实收 14 次，含 2 次 429 和 1 次断线|只读 Streamable HTTP query 走真实 SDK，未在完整 UI 各跑一次手动及 Pi 发起的远程检索。未验证所有日志服务|
|#15|[真实编辑器粘贴](host/editor.json)回车前正文零请求，3 次实收，图变更受阻。本机预览及存储原样。[两图 IPC](host/electron.json)、[主窗口和知识库](host/runtime.json)也已复跑|专用已标注图和本机模拟模型，不能据此放行任意截图|
|#6|[既有累计披露实证](../scan/disclosure.json)和本次 7,230 字长 Word 连续提问。首轮完成后十轮依次用 122、98、297、272、237、103、99、158、141、152 毫秒，含轮询|同一副本重复发送，仍可能按事实关联。金额和法律日期默认保留，无自动区间策略|
|#2|本次[普通话合成和 OCR](host/replay.json)与[前轮断线换接收方](../../disclosure/stream/reconnect.md)、[视频与音频](../../disclosure/stream/rtc.md)|原屏裁剪仍漏笔迹、二维码和系统声。只发送控件且无音轨的实验不等同连续视听保护，尚未上线|

## 复跑

Windows 用户先看[快速上手](../../../LOCAL-WORKBENCH.md)和[复验工具说明](../machine/README.md)。以下命令给工程验收，从仓库根目录执行。云机按[扫描验收](../scan/README.md)准备 Chromium、Python Playwright、psutil、python-docx 和 Node 26。KIT 指向打包程序目录，在 Linux 只用于测试时以对应平台 node、原生依赖替换运行库，保留 app/dist、app/rules、PORTABLE.json 和 models。使用空输出目录，工作台试验仅为固定合成数据自动点选核对。

```bash
set -e
trial=docs/field-trials/desktop/queue
out=$(mktemp -d)
(cd "$trial/frozen" && sha256sum -c cases.json.sha256)
taskset -c 2,3 python3 -B "$trial/batch/batch.py" "$KIT" "$out/project"
python3 -B "$trial/batch/compare.py" "$out/project"
taskset -c 2,3 python3 -B "$trial/batch/roundtrip.py" "$KIT" "$out/letters"
taskset -c 0,1 python3 -B "$trial/batch/pause.py" "$KIT"
python3 -B "$trial/../scan/strict.py" "$trial/copies/copy.pdf"
```

[宿主复跑环境](../../host/README.md) · [检索调用和附件命令](../../../../integrations/juscite/README.md)。请使用全新隔离资料库、独立显示和剪贴板，勿用日常会话。
