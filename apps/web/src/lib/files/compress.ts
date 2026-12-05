import { fitWithin, type UploadLimits } from '@nkps/shared';

export type CompressionPlan = { mime: 'image/webp' | 'image/jpeg'; maxPx: number; quality: number };

/** Decide how a file is compressed before upload. Photos become small WebP, scans small JPEG, the rest is untouched. */
export function planCompression(kind: string, mime: string, limits: UploadLimits): CompressionPlan | null {
  if (!mime.startsWith('image/') || mime === 'image/svg+xml' || mime === 'image/gif') return null;
  if (kind === 'photo') return { mime: 'image/webp', maxPx: limits.photoMaxPx, quality: limits.photoQuality };
  if (kind === 'photo_thumb')
    return { mime: 'image/webp', maxPx: limits.thumbPx, quality: limits.photoQuality };
  if (kind === 'scan') return { mime: 'image/jpeg', maxPx: limits.scanMaxPx, quality: limits.scanQuality };
  return null;
}

async function encode(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  mime: string,
  quality: number,
): Promise<Blob | null> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: mime, quality });
  return new Promise((resolve) => (canvas as HTMLCanvasElement).toBlob(resolve, mime, quality));
}

/** Browser-only: scale down and re-encode. Falls back to JPEG where WebP is not available. */
export async function compressImage(file: Blob, plan: CompressionPlan): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height, plan.maxPx);
    const canvas: HTMLCanvasElement | OffscreenCanvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(width, height)
        : Object.assign(document.createElement('canvas'), { width, height });
    const ctx = canvas.getContext('2d') as
      CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error('Could not prepare the image.');
    ctx.drawImage(bitmap, 0, 0, width, height);
    let out = await encode(canvas, plan.mime, plan.quality);
    if (!out || out.type !== plan.mime) out = await encode(canvas, 'image/jpeg', plan.quality);
    if (!out) throw new Error('Could not prepare the image.');
    return out;
  } finally {
    bitmap.close();
  }
}
