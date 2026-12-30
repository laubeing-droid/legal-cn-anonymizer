// Generate synthetic test barcodes offline with the locked npm package.
import { prepareZXingModule, ZXING_WASM_SHA256 } from "zxing-wasm/writer";
import { localWasm } from "../src/barcode/local-wasm.ts";
prepareZXingModule({ overrides: { wasmBinary: localWasm("writer", ZXING_WASM_SHA256) } });
export { writeBarcode } from "zxing-wasm/writer";
