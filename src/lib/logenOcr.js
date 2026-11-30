import { createWorker, OEM, PSM } from 'tesseract.js';
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import corePath from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import modelPath from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url';
import { extractLogenTracking } from './logenTracking';

// 확대 사진에서 상단 하이픈 번호와 하단 괄호 번호를 각각 읽는다.
const printedBands = [
  [0, 0.035, 0.72, 0.07],
  [0.18, 0.902, 0.51, 0.053],
];

function cropPrintBand(canvas, [x, y, width, height]) {
  const sourceWidth = canvas.width * width;
  const sourceHeight = canvas.height * height;
  const scale = Math.min(2, 1100 / sourceWidth);
  const band = document.createElement('canvas');
  band.width = Math.ceil(sourceWidth * scale) + 32;
  band.height = Math.ceil(sourceHeight * scale) + 32;
  const context = band.getContext('2d', { willReadFrequently: true });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, band.width, band.height);
  context.drawImage(canvas, canvas.width * x, canvas.height * y, sourceWidth, sourceHeight, 16, 16, band.width - 32, band.height - 32);
  const pixels = context.getImageData(0, 0, band.width, band.height);
  const data = pixels.data;
  for (let i = 0; i < data.length; i += 4) {
    const red = data[i];
    // 송장 위에 그은 빨간 확인 표시가 검은 인쇄 글자 인식을 방해하지 않도록 한다.
    if (red > 130 && red > data[i + 1] + 38 && red > data[i + 2] + 38) data[i] = data[i + 1] = data[i + 2] = 255;
  }
  context.putImageData(pixels, 0, 0);
  return band;
}

export async function createLogenOcr() {
  let rejectWorker;
  const workerError = new Promise((_, reject) => { rejectWorker = reject; });
  const worker = await Promise.race([
    createWorker('eng', OEM.LSTM_ONLY, {
      workerPath, corePath, langPath: new URL('.', new URL(modelPath, location.href)).href,
      workerBlobURL: false, errorHandler: rejectWorker,
    }),
    workerError,
  ]);
  async function read(canvas, parameters) {
    const result = await Promise.race([worker.recognize(canvas, parameters), workerError]);
    return extractLogenTracking(result.data.text);
  }
  return {
    async read(canvas, checkPrintBands) {
      if (checkPrintBands) {
        const numbers = [];
        for (const band of printedBands) {
          numbers.push(...await read(cropPrintBand(canvas, band), {
            tessedit_pageseg_mode: PSM.SINGLE_LINE,
            tessedit_char_whitelist: '0123456789-[] ',
          }));
        }
        if (numbers.length) return numbers;
      }
      return read(canvas, { tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    },
    close() { return worker.terminate(); },
  };
}
