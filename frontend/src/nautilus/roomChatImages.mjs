// Screenshot preparation stays in the browser. No extra external image service.
const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_INPUT = 15 * 1024 * 1024;
const MAX_UPLOAD = 1024 * 1024;

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This image could not be opened.')); };
    img.src = url;
  });
}

function dataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('This image could not be read.'));
    reader.readAsDataURL(blob);
  });
}

export async function prepareRoomAttachment(file) {
  if (!file || !TYPES.has(file.type) || file.size <= 0 || file.size > MAX_INPUT) {
    throw new Error('Choose a PNG, JPEG or WebP image under 15 MB.');
  }
  const image = await loadImage(file);
  if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 40_000_000) {
    throw new Error('The screenshot dimensions are too large.');
  }
  const scale = Math.min(1, 1920 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Image preparation is not available on this device.');
  context.fillStyle = '#091821';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.94, 0.86, 0.75, 0.65]) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
    if (blob && TYPES.has(blob.type) && blob.size > 0 && blob.size <= MAX_UPLOAD) {
      return { data: await dataURL(blob), name: file.name || 'Screenshot' };
    }
    const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (jpeg && jpeg.type === 'image/jpeg' && jpeg.size > 0 && jpeg.size <= MAX_UPLOAD) {
      return { data: await dataURL(jpeg), name: file.name || 'Screenshot' };
    }
  }
  throw new Error('This image is too detailed to upload. Try a smaller screenshot.');
}

export function pastedRoomImage(event) {
  for (const item of Array.from(event.clipboardData?.items || [])) {
    if (item.kind === 'file' && String(item.type).startsWith('image/')) {
      return item.getAsFile();
    }
  }
  return null;
}
