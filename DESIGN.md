---
version: alpha
name: 文书脱敏
description: Juscite v3 的本机工作台与复核界面。案件信息仅用作本地内容，不进入命令、通用提示或主题。
sources:
  - https://github.com/laubeing-droid/juscite/blob/4d341101851aa389a02102045b2a74b9c7745f24/docs/design.md
  - https://github.com/laubeing-droid/juscite/blob/4d341101851aa389a02102045b2a74b9c7745f24/docs/ui-assets-dsh/DESIGN.md
colors:
  primary: "#171717"
  background: "#FFFFFF"
  surface: "#F8F8F8"
  secondary: "#555555"
  border: "#DDDDDD"
  focus: "#0066DD"
  success: "#166B32"
  warning: "#914E00"
  error: "#B42020"
  darkPrimary: "#FAFAFA"
  darkBackground: "#202020"
  darkSurface: "#161616"
  darkSecondary: "#C1C1C1"
  darkBorder: "#484848"
  darkFocus: "#83BFFF"
  darkSuccess: "#93DFA4"
  darkWarning: "#FFC27A"
  darkError: "#FFA6A6"
typography:
  body:
    fontFamily: 'MiSans, "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", system-ui, sans-serif'
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.625
  document:
    fontSize: 16px
    lineHeight: 2
  heading:
    fontSize: 18px
    fontWeight: 600
  subheading:
    fontSize: 16px
    fontWeight: 600
rounded:
  control: 8px
  panel: 12px
spacing:
  unit: 4px
  controlGap: 8px
  panelInset: 16px
  desktopGutter: 24px
---

# 文书脱敏

## 使用场合

普通律师从工作台粘贴文字和截图，或者批量选取文书。第一屏要说明原件去哪、是否收费、关闭页面会丢掉什么。标题栏只放低频通用操作。每份材料保留名字、接收方和状态，错误只影响该份。Windows 安装版与便携版使用同一工作台。项目名仅在本机辨认材料，导入和打包时并列显示项目、接收方。批量领取前列出各份版本。另存为使用系统对话框，成功后显示路径。DSH 使用宿主侧栏和本机复核页，不在宿主内复制完整工作台。

## 颜色与文字

独立页用 `packages/engine/src/review/family.ts`。先跟随系统，命令面板允许当页切换。主操作用正文色作底，背景色作字。嵌入卡片将前景、表面、边线映射到宿主 `--ds-text`、`--ds-surface-card`、`--ds-border`。保留宿主字体、焦点和全局快捷键。字体缺失时用本机回退，禁止联网取字体。小字 13px 用于辅助信息。

原件上用暖色描出范围，文本副本用浅绿强调处理结果，状态同时显示文字。图像、印章和实际导出像素始终保留本色。不要用 CSS 浮层代表最终遮盖。不要给深色界面的文书加反色滤镜。

## 操作顺序

1. **导入**　普通按钮与拖放并存。文字和图片可直接粘贴。先列文件，再逐份显示本机识别进度和失败恢复入口。
2. **核对**　原件在左，副本在右。窄屏提供切换或上下对照。长文件名折行，长文书在固定阅读区内滚动。页码、已核数量、接收对象和核对状态要能找到。点击具体疑点应能定位，蓝色虚线只提示疑点，实际结果栏呈现即将写出的像素。开关和展开项要有文字或可读状态。
3. **修正**　表达作用范围，例如“只确认这一处”“补遮全部同写法”。补框同时提供坐标输入。撤销或改动后使旧核对状态失效。切换接收方另建版本。不要在识别中抢焦点。
4. **签署与领取**　签署前说明对象、文件格式及不可逆后果。成功后提供下载和回执，错误就近说明如何继续。本机映射、备份、还原稿与对外副本分开。移除可找回，彻底清理需要再次确认。

## 键盘、读屏与升级

独立页 Ctrl / ⌘ + K 打开命令，方向键选择，回车执行，Esc 返回。命令只收录静态操作名。输入框保留系统编辑快捷键。焦点环至少 2px。采用原生按钮、标签、对话框和状态区。选择器、书签、页码不能画进图像。密码字段默认遮罩，密钥不回显。危险确认默认聚焦取消。尊重系统减少动画偏好。

升级先比对两个来源的变量和语义，随后以同一份合成材料检查亮暗、窄屏、长名、纯键盘、读屏名称、返回焦点和导出实物。回归入口见 `packages/engine/tools/desktop/smoke.ps1`、`packages/engine/tools/verify-studio.ts`、`verify-editions.ts` 和 `verify-dsh-browser.ts`。用实测记录标明未覆盖的设备或宿主。
