# Runtime dependency notices

Runtime dependencies retain their own copyright and license files in node_modules.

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
