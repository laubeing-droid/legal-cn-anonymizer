# Runtime dependency notices

Runtime dependencies retain their supplied copyright and license files in node_modules.

## Windows 桌面候选的附加说明

项目的 Apache-2.0 正文及署名在 app/LICENSE 和 app/NOTICE，项目引用清单在 app/PROJECT-THIRD-PARTY-NOTICES.md。本文件按实际随包组件补充。独立 DSH 连接插件使用同一项目许可。宿主 SDK、React 和 Cordis 由宿主提供。发布目录的 DEPENDENCIES.json 记录 npm 安装项，原生库还有自己的依赖。

### 模型及图像处理

- 本包的中文实体识别权重为 ner-cn-v3/model_int8pc.onnx，152,835,832 字节，SHA-256 为 22182b3d3b7230ddd0a52eb4762a091466ca0493caa6e4547b465d43fde0546f。2026-11-25 的历史清单保留当时授权待核的判断。2026-12-29 业主确认此权重为自训、具有公开再分发权并授权随施工分支以 Git LFS 公开。记录见源码 docs/CLOUD-HANDOFF.md。当前候选供业主试用。另行分发前应核实该渠道权利链，不能由旧版模型表中的 MIT 条目或本仓 Apache-2.0 推定权重许可。
- OpenCV Zoo 的 YuNet 2023mar、2023mar_int8bq、2026may 及从 2023mar_int8bq 经 dequantize-block-fold-v1 折叠的本地衍生文件均附 [MIT 原文](licenses/windows/YuNet-MIT.txt)。变更见源码 packages/engine/src/face/int8fold.ts。[上游许可](https://github.com/opencv/opencv_zoo/blob/main/models/face_detection_yunet/LICENSE)。
- sharp 0.35.5 使用 @img/sharp-win32-x64 的 libvips 8.18.7。请同时阅读 [组件声明](node_modules/@img/sharp-win32-x64/README.md)、[各库版本](node_modules/@img/sharp-win32-x64/versions.json)、[LGPLv3](licenses/windows/LGPL-3.txt)、[GPLv3](licenses/windows/GPL-3.txt) 及 Cairo 的 [MPL 1.1](licenses/windows/MPL-1.1.txt)。LGPL 涵盖 libvips、fribidi、glib、libexif、libheif、librsvg、pango 和 proxy-libintl。应用不限制为自用修改这些库或为调试该等修改而进行的逆向工程。动态库位于 app/node_modules/@img/sharp-win32-x64/lib。请仅在独立副本上测试接口兼容的替换。
- [sharp-libvips 构建项目](https://github.com/lovell/sharp-libvips)和 [libvips 8.18.7 上游](https://github.com/libvips/libvips/tree/v8.18.7)供查找来源。尚未随候选提供与这些预编译库逐一对应的完整源码及构建补丁，也未完成兼容重链接验证。对外分发前仍需补证。
- @napi-rs/canvas-win32-x64-msvc 1.2.1 的 [原生清单](node_modules/@napi-rs/canvas-win32-x64-msvc/sbom.cdx.json)列有 [MPL 2.0](licenses/windows/MPL-2.0.txt) 组件。上游源码可从 crates.io 查阅 [cssparser](https://crates.io/crates/cssparser/0.38.0)、[cssparser-macros](https://crates.io/crates/cssparser-macros/0.7.1)、[dtoa-short](https://crates.io/crates/dtoa-short/0.3.5) 和 [selectors](https://crates.io/crates/selectors/0.43.0)。[Unicode 和 ICU 声明](licenses/windows/ICU.txt)来自 [Unicode ICU](https://github.com/unicode-org/icu/blob/main/LICENSE)。原生清单仅用于识别需核对的组件，尚未独立确认全部链接内容和修改情况。

### npm 补充署名

[saxes 5.0.1 及源项目许可](licenses/windows/saxes-5.0.1.txt)来自[同版本上游](https://github.com/lddubeau/saxes/blob/v5.0.1/LICENSE)。下列四个包的作者和条款依据随包 package.json 整理，MIT 正文见下。此处为补充署名，未取得四份独立的原版许可文件。

- binary 0.3.0 (MIT), chainsaw 0.1.0 (MIT/X11) — Copyright (c) James Halliday
- brotli 1.3.3, dfa 1.2.0 (MIT) — Copyright (c) Devon Govett

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the
following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO
EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
USE OR OTHER DEALINGS IN THE SOFTWARE.


## onnxruntime-node 1.24.3: Windows native components

Additional upstream license texts and notices are shipped in `licenses/native-runtime/`.
`provenance.json` records each source URL, archive entry and exact copied bytes.

- ONNX Runtime: the npm package declares MIT. The complete MIT text and third-party notices are from official same-version Microsoft NuGet archives. The npm native ORT build differs from those NuGet binaries; completeness of the notice list for that precise build remains unverified.
- DirectML 1.15.4: retain its binary software terms, separate code license and third-party notices. The code MIT license is not the sole license for the binary.
- DXC 1.8.2502.8: retain LLVM, MIT and Microsoft license sidecars and the upstream release notes assigning licenses to individual files. The DLLs are assigned the LLVM license in that table.
- node-addon-api 6.x: conservatively retain the complete MIT notice, copyright Node.js API collaborators. Actual onnxruntime-node 1.24.3 declares build dependency `^6.0.0`; versions 6.0.0 and 6.1.0 have identical license bytes. The exact resolved headers in the native binding are unverified.

The DirectML and DXC DLL payloads match the corresponding official archives after excluding PE checksum and signing fields. Whole-file identity and certificate trust-chain validation are not claimed. These materials do not certify production release readiness.

## Noto Sans CJK SC Regular 2.004

The portable package includes NotoSansSC-Regular.otf, an unmodified copy of NotoSansCJKsc-Regular.otf from [official Sans2.004](https://github.com/notofonts/noto-cjk/tree/Sans2.004/Sans/OTF/SimplifiedChinese), SHA-256 `2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b`.

The complete upstream SIL Open Font License 1.1 is retained byte-for-byte in `licenses/fonts/NotoSansCJKsc-2.004-OFL.txt` ([official license](https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/LICENSE)). `licenses/fonts/NotoSansCJKsc-2.004-NOTICE.txt` is a locally generated attribution and font-identity notice, not an upstream original; its copyright and trademark lines come from the actual font name table. `licenses/fonts/provenance.json` binds both notice files to their source and exact bytes. This covers the local portable package carrying the app and font together; independent model-release channels have not been verified here.

## buffers 0.1.1

The published npm archive omits its license metadata. The original author James Halliday declared MIT/X11 in upstream commit 1b745ee35d33eb166e15ef1866073a07c6d7de87.

Source: https://github.com/bitpay/node-buffers/commit/1b745ee35d33eb166e15ef1866073a07c6d7de87

The installed index.js is byte-identical to that licensed upstream revision: SHA-256 97801e296ba5f3c32242f647e1daac5917e300367fed7935ab1e62f40adb1b8a. The declaration is retained as MIT/X11; no replacement dependency is used.

MIT License

Copyright (c) James Halliday

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the
following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO
EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
USE OR OTHER DEALINGS IN THE SOFTWARE.
