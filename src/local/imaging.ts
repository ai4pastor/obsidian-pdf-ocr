import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** 너무 작은 그림은 키워서 읽어야 글자 인식률이 오른다 */
const SMALL_IMAGE_LONG_SIDE = 1200;
const SMALL_IMAGE_TARGET = 1600;

/**
 * 캔버스를 그림 파일 바이트로 만든다.
 * canvas.toBlob 은 쓰지 않는다 — 크롬은 toBlob 을 「한가할 때」 하는 일로 미루는데, 옵시디언 창이 다른 창에 가려지거나
 * 최소화되면 한가한 때가 오지 않아 그림 한 장마다 4~6초씩 기다린다(16쪽 스캔본 실측: 그림 저장에만 160초 → 고친 뒤 몇 초).
 * toDataURL 은 그 자리에서 바로 만들어 창이 가려져 있어도 늦어지지 않는다. 되돌리지 말 것.
 */
function canvasToBytes(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg', quality?: number): Uint8Array {
  const url = canvas.toDataURL(type, quality);
  const comma = url.indexOf(',');
  // 만들지 못하면 크롬은 "data:," 만 돌려준다
  if (comma < 0 || !url.startsWith(`data:${type}`) || comma === url.length - 1) {
    throw new Error(type === 'image/png' ? '그림을 PNG로 만들지 못했습니다' : '그림을 JPEG로 만들지 못했습니다');
  }
  const decoded = Buffer.from(url.slice(comma + 1), 'base64');
  const bytes = new Uint8Array(decoded.byteLength);
  bytes.set(decoded);
  return bytes;
}

export async function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return canvasToBytes(canvas, 'image/png');
}

function whiteCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(width));
  canvas.height = Math.max(1, Math.floor(height));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('그림 그리기(canvas)를 쓸 수 없습니다');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}

/** 노트에 넣을 그림 — 긴 변을 longSide 이하로 줄인 JPEG(품질 0.85). 스캔 쪽 PNG(수 MB)보다 훨씬 가볍다 */
async function downscaledJpeg(source: HTMLCanvasElement, longSide: number): Promise<Uint8Array> {
  const ratio = Math.min(1, longSide / Math.max(source.width, source.height));
  const { canvas, ctx } = whiteCanvas(source.width * ratio, source.height * ratio);
  try {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvasToBytes(canvas, 'image/jpeg', 0.85);
  } finally {
    releaseCanvas(canvas);
  }
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

/**
 * 그림 파일(png·jpg·webp·gif·bmp)을 OCR 에 알맞은 PNG 로 바꾼다.
 * 휴대폰 사진의 회전 정보(EXIF)를 반영하고, 긴 변을 maxSide 이하로 줄이거나 작은 그림은 키운다.
 */
export async function imageFileToPng(
  bytes: ArrayBuffer,
  extension: string,
  maxSide: number
): Promise<Uint8Array> {
  return (await imageFileToOcrImages(bytes, extension, maxSide)).png;
}

/**
 * 그림 파일을 OCR 용 PNG 로 바꾸고, embedLongSide 를 주면 노트에 넣을 가벼운 JPEG(긴 변 embedLongSide 이하)도 함께 만든다.
 * JPEG 는 원본 그림에서 바로 줄인다(OCR 용으로 키운 그림에서 만들지 않는다).
 */
export async function imageFileToOcrImages(
  bytes: ArrayBuffer,
  extension: string,
  maxSide: number,
  embedLongSide?: number
): Promise<{ png: Uint8Array; jpeg?: Uint8Array }> {
  const blob = new Blob([bytes], { type: IMAGE_MIME[extension] ?? 'application/octet-stream' });
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    const longSide = Math.max(bitmap.width, bitmap.height);
    let scale = Math.min(1, maxSide / longSide);
    if (longSide < SMALL_IMAGE_LONG_SIDE) {
      scale = Math.min(2, SMALL_IMAGE_TARGET / longSide);
    }
    const { canvas, ctx } = whiteCanvas(bitmap.width * scale, bitmap.height * scale);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let png: Uint8Array;
    try {
      png = await canvasToPng(canvas);
    } finally {
      releaseCanvas(canvas);
    }
    if (!embedLongSide) return { png };

    const embedScale = Math.min(1, embedLongSide / longSide);
    const embed = whiteCanvas(bitmap.width * embedScale, bitmap.height * embedScale);
    try {
      embed.ctx.imageSmoothingQuality = 'high';
      embed.ctx.drawImage(bitmap, 0, 0, embed.canvas.width, embed.canvas.height);
      return { png, jpeg: canvasToBytes(embed.canvas, 'image/jpeg', 0.85) };
    } finally {
      releaseCanvas(embed.canvas);
    }
  } finally {
    bitmap.close();
  }
}

/** PDF 쪽을 그림(PNG)으로 그리는 도구 — 스캔 쪽 OCR 용. withPdfGlobals 안에서 써야 한다. */
export class PdfPageRenderer {
  private constructor(private readonly doc: PDFDocumentProxy) {}

  static async open(bytes: ArrayBuffer): Promise<PdfPageRenderer> {
    const task = getDocument({
      data: new Uint8Array(bytes.slice(0)),
      isEvalSupported: false,
      useSystemFonts: true,
      verbosity: 0,
    });
    return new PdfPageRenderer(await task.promise);
  }

  get pageCount(): number {
    return this.doc.numPages;
  }

  /**
   * 쪽을 그려 OCR 용 PNG 를 만든다. embedLongSide 를 주면 노트에 넣을 JPEG(긴 변 embedLongSide)도 같은 그림에서 만든다.
   */
  async renderPage(
    pageNumber: number,
    maxSide: number,
    embedLongSide?: number
  ): Promise<{ png: Uint8Array; jpeg?: Uint8Array }> {
    const page = await this.doc.getPage(pageNumber);
    try {
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(4, maxSide / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const { canvas, ctx } = whiteCanvas(viewport.width, viewport.height);
      try {
        // intent 'print' — pdf.js 는 화면용('display')으로 그릴 때 화면 갱신 신호(requestAnimationFrame)를 기다리는데,
        // 옵시디언 창이 다른 창에 가려지거나 최소화되면 그 신호가 멈춰 변환이 그 자리에서 서 버린다.
        // 인쇄용으로 그리면 그 신호를 쓰지 않아, 창이 가려져 있어도 끝까지 변환된다.
        await page.render({ canvasContext: ctx, viewport, intent: 'print' }).promise;
        const png = await canvasToPng(canvas);
        const jpeg = embedLongSide ? await downscaledJpeg(canvas, embedLongSide) : undefined;
        return { png, jpeg };
      } finally {
        releaseCanvas(canvas);
      }
    } finally {
      page.cleanup();
    }
  }

  async destroy(): Promise<void> {
    await this.doc.destroy();
  }
}
