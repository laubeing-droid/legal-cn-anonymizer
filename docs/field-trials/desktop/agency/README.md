# 收付款文书与复核

五份新编合成文书在首次送入 0a5315e9 前独立标注并[固定摘要](cases.json.sha256)。[五份签署下载和本机还原](first/result.json)全部成功，原件未改。[接收端复开](first/reopened.json)未发现 27 处应遮有残留或 48 项指定保留内容改变。第一份却多遮了两个字，遗漏了收款人与另一方的代理关系。[逐字比对](first/checked.json)也判第一份失败。原先 754 项回归均通过，不能替代实际文书核对。

修正公司起点时要求金额后有代收或代付标志、公司后有相应动作，且模型另有机构起点证据。即使模型只圈到机构尾部，不能因此截短公司。修改后在相同五份材料上复跑，计入已知样本。工程人员在仓库根目录用干净打包目录 KIT 运行以下命令。材料均为虚构，复核脚本只适用于这些固定练习，不能代替律师签署。

```bash
set -e
trial=docs/field-trials/desktop/agency
(cd "$trial" && sha256sum -c cases.json.sha256)
out=$(mktemp -d)
python3 -B "$trial/../queue/batch/roundtrip.py" "$KIT" "$out/received" --agency
python3 -B "$trial/audit.py" "$out/received"
```

[接线方法](../../../../integrations/juscite/README.md) · [远程只读检索](host/mcp-trial.json) · [主链](host/replay.json) · [长附件](host/tool-trial.json) · [编辑器粘贴](host/editor.json) · [真实窗口](host/shell.json)

宿主均为隔离 e02b580，合成数据、本机接收端，接线 0a5315e9。首次工作区缺插件与编译目录，插件端点返回 404。解开同版插件并放入打包的引擎代码后重开，10 个插件启动，9 个客户端生效，已签署文本和 Word 可下载复开。远程检索实收 13 次，包括断线前到达的首次请求。撤销只读、移除工具或改变参数结构时，重连均未再交付。未合入宿主。

[首次 Windows 三批验收](https://github.com/laubeing-droid/legal-cn-anonymizer/actions/runs/52624441168)在第 16 步失败。用 Git 的 core.autocrlf=true 单独检出后，新语料摘要变成 6379b819944c444ccedea68b6b7926ed974f365ef63c507f0a37dbff0eb3bbaa，无法通过原有摘要校验。沿用上一套冻结样本的文件属性关闭这一个文件的换行转换。同一操作已检出原字节，摘要仍为 b64119aa9caa6fd72d426afb30ac4c99c69fb49bf97bc16adcdb9d96941342a3。保留原断言、标签与首测。
