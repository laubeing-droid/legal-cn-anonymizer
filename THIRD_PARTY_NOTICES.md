# Third-party notices

| Project | License | Usage |
|---|---|---|
| fishonbike/vault-engine | Apache-2.0 | Fork history; base skeleton (detection -> pseudonym -> local map -> report) |
| data-privacy-stack/presidio | Apache-2.0 | Recognizer registry / pattern / context / checksum / operator concepts (optional extra) |
| RapidAI/RapidOCR | Apache-2.0 | Local Chinese OCR (ONNX CPU). OCR model files are separately copyrighted; redistribution tracked in `models/manifest.json` |
| PaddlePaddle/PaddleOCR | Apache-2.0 | CTC charset dict `models/ppocrv6_dict.txt` (PaddleOCR upstream `ppocr/utils/dict/ppocrv6_dict.txt`, unmodified) for the PP-OCRv6 rec model; hash-locked in `models/manifest.json → ocr.files` |
| pypdfium2-team/pypdfium2 | Apache-2.0 / BSD-3-Clause | PDF rendering, text extraction, page/attachment inspection |
| microsoft/markitdown | MIT | Post-sanitization AI markdown auxiliary conversion only |
| zhendong/safe-redact | MIT | DOCX/PDF hidden-content cleanup checklist reference (checklist only, not its warn-and-continue behavior) |
| moyupeng0422/legal-doc-redactor | MIT | Chinese legal regex seeds, cross-run DOCX replacement and restore experience |
| rapidfuzz/RapidFuzz | MIT | Alias candidate similarity scoring |
| mhammond/pywin32 | PSF-2.0 | Windows DPAPI (CryptProtectData / CryptUnprotectData) |
| pyca/cryptography | Apache-2.0 / BSD-3-Clause | Ed25519 signatures, Scrypt, AES-256-GCM |
| zxing-cpp/zxing-cpp | Apache-2.0 | QR / DataMatrix / PDF417 decoding |
| Sec-ant/zxing-wasm (zxing-wasm@3.1.8 npm) | MIT (JS/WASM wrapper; the bound zxing-cpp library is Apache-2.0) | TS engine: QR / 1D / 2D barcode detection and redaction kill (station 2 path C, ledger A7) — `packages/engine/src/barcode/`; version pinned by the ticket (npm name `zxing-wasm`; `zxing-cpp` does not exist on npm) |
| Python Software Foundation | PSF-2.0 | Python runtime |
| mozilla/pdf.js (pdfjs-dist) | Apache-2.0 | TS engine: PDF text-layer extraction and page rasterization (station 1 / station 5 raster) |
| Cantoo-Srl/pdf-lib (@cantoo/pdf-lib) | MIT | TS engine: PDF assembly/burn/dual-layer writeback (station 5) |
| Cantoo-Srl/fontkit (@cantoo/fontkit) | MIT | Font parsing/subsetting for CJK embedding |
| napi-rs/canvas (@napi-rs/canvas) | MIT | Node canvas backing the PDF page rasterization (烧黑 jpeg 0.85) |
| lovell/sharp | Apache-2.0 | TS engine: JPG/PNG decode/encode for pixel-level shape masks (station 5, ledger B4) |
| huggingface/tokenizers.js (@huggingface/tokenizers 0.2.0) | Apache-2.0 | Offline tokenizer for the TS independent span-verifier candidate; no Hub fetch or runtime downloads |
| exceljs/exceljs | MIT | TS engine: xlsx workbook model read/edit for the Excel native writeback (station 5, ledger B6); the zip-level sharedStrings fallback runs on jszip and keeps every other package part byte-identical |
| Noto Sans CJK SC (Google) | SIL Open Font License 1.1 | CJK font `models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf`, distributed through the model-release channel (ticket F7 — never inside the npm package), embedded (subset) for page markers/classification stamps/invisible text layer; unmodified upstream file |
| OpenCV Zoo (opencv/opencv_zoo, models/face_detection_yunet) | MIT (upstream directory LICENSE, Copyright (c) 2020 Shiqi Yu; repository overall Apache-2.0; model source ShiqiYu/libfacedetection.train) | TS engine: YuNet face detection models `models/face_detection_yunet_2026may.onnx` / `models/face_detection_yunet_2023mar.onnx` / `models/face_detection_yunet_2023mar_int8bq.onnx` (station 2 path C, ledger A4), unmodified upstream files hash-locked in `models/manifest.json → face.files`; official-channel copies re-verified against the upstream Git-LFS pointer OIDs at intake |
| hustvl/yolos-tiny + mdefrance/yolos-tiny-signature-detection (HF) | Apache-2.0 (both model repos, verified on the HF model cards; training dataset tech4humans/signature-detection) | TS engine: handwritten-signature detection model `models/signature/signature_detection_yolos_tiny.onnx` (station 2 path C, ledger A5) — ticket-18 comparison winner; downloaded safetensors re-verified against the HF Git-LFS OID at intake (revision `b788cf7`), then exported once on the model line to fixed-shape ONNX [1,3,640,640] (opset 17), hash-locked in `models/manifest.json → signature.files`; comparison archive `packages/engine/eval/results/signature-comparison.json`. AGPL-licensed signature-detection candidates are excluded per the workspace asset-ledger license review (2026-11-25) |
| PaddlePaddle/PaddleOCR (PP-OCRv4_mobile_seal_det) | Apache-2.0 (PaddleOCR repository license) | TS engine: seal detection model `models/seal/seal_detection_ppocrv4_mobile.onnx` (station 2 path C, ledger A6) — official model zoo tar (`paddlex/official_inference_model/paddle3.0.0/PP-OCRv4_mobile_seal_det_infer.tar`, tar SHA256 `cc245c1b0ab275dd16ee7a85f10e1d5fae33ad78ddb52d0de58442b4fa2afddc` recorded at intake) converted once on the model line to ONNX opset 17 (paddle2onnx 2.1.0), hash-locked in `models/manifest.json → seal.files`; upstream docs Hmean 96.36% |

## Model redistribution records (card 05, V42-R1/R2)

No model weights are committed to git or shipped inside the wheel/sdist/onedir;
weights live under `models/ner/` (gitignored), hash-locked per file in
`models/manifest.json → ner.release_models` (revision + sha256). The records
below cover the weights this project redistributes in its offline model pack:

| Model / asset | License | Usage |
|---|---|---|
| uer/roberta-base-finetuned-cluener2020-chinese @ `cddd8fc2` (CLUENER-finetuned RoBERTa) | MIT (model weights by ydli-bgoc/UnionLab; verified on the HF model card) | Production Chinese NER (transformers token-classification engine) |
| urchade/gliner_medium-v2.1 @ `40ec4193` | Apache-2.0 | Heterogeneous independent verifier candidate (zero-shot counterexample check); local ONNX derivation uses the official exporter and a Chinese-character word splitter. The TS candidate is available but explicitly unqualified: current diagnostic recall/false positives do not permit automatic delivery. Derived assets remain outside npm/git, with their local manifest recording source and derived fingerprints. |
| fastino/gliner2-base-v1 @ `79c3a777` | Apache-2.0 | NER race candidate only (lost the race; kept hash-locked for reproduction, not loaded by production) |
| zh_core_web_sm 3.8.0 (spaCy Chinese pipeline) | MIT | Chinese tokenization for the transformers NER engine (via presidio `zh_core_web_sm` tokenizers) |

Governing packages loaded around these weights: `presidio-analyzer` 2.2.x
(MIT), `spacy` 3.8.x (MIT), `transformers` 4.x (Apache-2.0), `gliner` 0.2.x
(MIT), `gliner2` 2.x (Apache-2.0). The `gliner` and `gliner2` packages are
never interchangeable load targets: `gliner` loads only
`urchade/gliner_medium-v2.1`, `gliner2` loads only `fastino/gliner2-base-v1`.

Explicitly excluded from distribution dependencies: PyMuPDF (AGPL) — not vendored,
not bundled. If a future high-fidelity vector PDF engine is added it must go through
a separate license decision (user-installed, separate process adapter, AGPL release,
or commercial license).

Every ported file must keep its MIT/Apache notice and is registered with source
commit, license and modification summary in this ledger and in `upstream.lock.json`.
