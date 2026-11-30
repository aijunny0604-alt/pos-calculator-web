import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { normalizeLogenTracking } from './logenTracking';

prepareZXingModule({
  overrides: { locateFile: (file, prefix) => file.endsWith('.wasm') ? wasmUrl : prefix + file },
});

self.onmessage = async ({ data }) => {
  try {
    const barcodes = await readBarcodes(data, {
      formats: ['Code128', 'ITF', 'Code39', 'Code93', 'Codabar'],
      tryHarder: true,
      tryRotate: true,
    });
    self.postMessage([...new Set(barcodes.map((barcode) => normalizeLogenTracking(barcode.text)).filter(Boolean))]);
  } catch {
    self.postMessage([]);
  }
};
