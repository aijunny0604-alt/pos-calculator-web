const MAX_IMAGE_SIDE = 2400;

function loadPhoto(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = url;
  });
}

function prepareCanvas(image) {
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, width, height);
  return canvas;
}

function rotateCanvas(canvas, angle) {
  const rotated = document.createElement('canvas');
  rotated.width = angle === 180 ? canvas.width : canvas.height;
  rotated.height = angle === 180 ? canvas.height : canvas.width;
  const context = rotated.getContext('2d', { willReadFrequently: true });
  context.translate(rotated.width / 2, rotated.height / 2);
  context.rotate(angle * Math.PI / 180);
  context.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return rotated;
}

function photoThumbnail(canvas) {
  const scale = Math.min(1, 144 / Math.max(canvas.width, canvas.height));
  const thumbnail = document.createElement('canvas');
  thumbnail.width = Math.max(1, Math.round(canvas.width * scale));
  thumbnail.height = Math.max(1, Math.round(canvas.height * scale));
  thumbnail.getContext('2d').drawImage(canvas, 0, 0, thumbnail.width, thumbnail.height);
  return thumbnail.toDataURL('image/jpeg', 0.8);
}

export function createLogenPhotoScanner() {
  let barcodeWorker;
  let cancelBarcode;
  let ocr;
  let closed = false;

  async function barcode(canvas) {
    try {
      barcodeWorker ||= new Worker(new URL('./logenBarcode.worker.js', import.meta.url), { type: 'module' });
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      return await new Promise((resolve) => {
        let timeout;
        const finish = (result) => {
          clearTimeout(timeout);
          cancelBarcode = null;
          resolve(result);
        };
        cancelBarcode = () => finish([]);
        barcodeWorker.onmessage = ({ data }) => finish(data);
        barcodeWorker.onerror = () => {
          barcodeWorker.terminate();
          barcodeWorker = null;
          finish([]);
        };
        timeout = setTimeout(barcodeWorker.onerror, 5000);
        barcodeWorker.postMessage(pixels, [pixels.data.buffer]);
      });
    } catch {
      return [];
    }
  }

  return {
    async read(url) {
      const canvas = prepareCanvas(await loadPhoto(url));
      if (closed) return null;
      const numbers = new Set(await barcode(canvas));
      if (closed) return null;
      const thumbnail = photoThumbnail(canvas);
      if (numbers.size) return { candidates: [...numbers], source: 'barcode', thumbnail };

      ocr ||= import('./logenOcr').then(({ createLogenOcr }) => createLogenOcr());
      try {
        const engine = await ocr;
        if (closed) return null;
        // 세로 사진과 거꾸로 촬영한 사진도 양방향에서 숫자를 확인한다.
        const angles = canvas.height > canvas.width ? [0, -90, 90, 180] : [0, 180, -90, 90];
        for (const angle of angles) {
          if (closed || numbers.size) break;
          for (const number of await engine.read(angle ? rotateCanvas(canvas, angle) : canvas, angle === 0)) numbers.add(number);
        }
        return { candidates: [...numbers], source: 'ocr', thumbnail };
      } catch (error) {
        const previous = ocr;
        ocr = null;
        previous?.then((engine) => engine.close()).catch(() => {});
        throw error;
      }
    },
    close() {
      closed = true;
      cancelBarcode?.();
      barcodeWorker?.terminate();
      ocr?.then((engine) => engine.close()).catch(() => {});
    },
  };
}
