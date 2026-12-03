// 로컬 변환 엔진(무거운 부분) — localConverter.ts 가 처음 변환할 때만 불러온다(데스크톱 전용).
import { parse, VERSION as KORDOC_VERSION } from 'kordoc';
import type { ParseFailure, ParseSuccess } from 'kordoc';
import type { MarkerSettings } from '../settings';
import { PdfPageRenderer, imageFileToOcrImages } from './imaging';
import { convertImageWithMacSips, getOcrSupport, recognizePngs } from './ocr';
import { linesToMarkdown } from './ocr/layout';
import { withPdfGlobals } from './pdfGlobals';
import { inspectOle, sniff, type SniffKind } from './sniff';
import { convertHtml } from './textFormats';
import type { LocalConversionResult } from './types';

export { getOcrSupport } from './ocr';
export type { LocalConversionResult } from './types';
export const ENGINE_VERSION = KORDOC_VERSION;

/** 그림 파일 확장자 — heic·heif·tif·tiff 는 브라우저가 못 열어 맥 내장 도구를 거친다 */
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'heif', 'tif', 'tiff'];
const OS_CONVERTED_IMAGE_EXTENSIONS = ['heic', 'heif', 'tif', 'tiff'];
const IMAGE_KINDS: SniffKind[] = ['png', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'tiff', 'heic'];
/** 이름은 오피스 문서인데 속은 웹 문서(HTML)인 파일이 흔한 확장자 — 관공서·학교 사이트의 "엑셀 내려받기" 등 */
const HTML_DISGUISE_EXTENSIONS = ['xls', 'xlsx', 'doc', 'docx'];

const LEGACY_DOC_MESSAGE =
  '옛 워드 형식(.doc)은 로컬 변환을 지원하지 않습니다. 워드에서 .docx 로 다시 저장한 뒤 변환해 주세요.';
const LEGACY_PPT_MESSAGE =
  '옛 파워포인트 형식(.ppt)은 로컬 변환을 지원하지 않습니다. 파워포인트에서 .pptx 로 다시 저장한 뒤 변환해 주세요.';
const ENCRYPTED_MESSAGE =
  '암호가 걸린 문서입니다. 원래 프로그램에서 암호를 풀고 다시 저장한 뒤 변환해 주세요.';

/** OCR 을 한 번에 몇 쪽씩 묶어 돌릴지 — 진행 표시를 위해 나눈다 */
const OCR_CHUNK = 4;
/** 노트에 넣는 스캔 쪽 그림의 긴 변(픽셀) */
const PAGE_IMAGE_LONG_SIDE = 1800;
/** 그림 파일을 변환할 때 노트에 함께 넣는 원본 그림 이름 */
const PHOTO_IMAGE_NAME = 'photo.jpg';

interface OcrPageResult {
  markdown: string;
  /** 노트에 함께 넣을 원본 쪽 그림(JPEG) — 설정에서 켰을 때만 */
  image?: { filename: string; data: Uint8Array };
}

export interface LocalConvertOptions {
  extension: string;
  settings: MarkerSettings;
  onStatus?: (message: string) => void;
}

export async function convertLocally(
  bytes: ArrayBuffer,
  options: LocalConvertOptions
): Promise<LocalConversionResult> {
  if (bytes.byteLength === 0) {
    return { success: false, error: '빈 파일입니다.', notes: [] };
  }
  // 확장자만 믿지 않고 실제 내용을 먼저 본다
  const kind = sniff(bytes);
  const extension = options.extension;

  if (IMAGE_KINDS.includes(kind)) {
    return convertImage(bytes, options, kind);
  }
  if (IMAGE_EXTENSIONS.includes(extension) && kind !== 'pdf' && kind !== 'zip' && kind !== 'ole2') {
    return convertImage(bytes, options, kind);
  }
  if (kind === 'html' && HTML_DISGUISE_EXTENSIONS.includes(extension)) {
    const result = convertHtml(bytes, extension);
    if (result.success) {
      result.notes.push(`이름은 .${extension} 이지만 속은 웹 문서(HTML)여서 그 내용으로 변환했습니다.`);
    }
    return result;
  }
  if (kind === 'rtf') {
    return {
      success: false,
      error: 'RTF 형식은 지원하지 않습니다. 워드에서 .docx 로 다시 저장한 뒤 변환해 주세요.',
      notes: [],
    };
  }
  // 옛 워드·파워포인트(.doc·.ppt) — 이름만 옛 형식이고 속은 새 형식(zip)이면 그대로 변환된다
  if ((extension === 'doc' || extension === 'ppt') && kind === 'ole2') {
    const content = inspectOle(bytes);
    if (content === 'encrypted') return { success: false, error: ENCRYPTED_MESSAGE, notes: [] };
    if (content === 'doc') return { success: false, error: LEGACY_DOC_MESSAGE, notes: [] };
    if (content === 'ppt') return { success: false, error: LEGACY_PPT_MESSAGE, notes: [] };
  }
  return convertDocument(bytes, options, kind);
}

// ── 문서(HWP·HWPX·PDF·DOCX·PPTX·XLSX) ─────────────────────────────

async function convertDocument(
  bytes: ArrayBuffer,
  options: LocalConvertOptions,
  kind: SniffKind
): Promise<LocalConversionResult> {
  const status = options.onStatus ?? (() => undefined);
  const notes: string[] = [];

  status('문서를 읽는 중…');
  const result = await withPdfGlobals(() =>
    parse(bytes.slice(0), {
      ocr: false, // kordoc 내장 OCR(네이티브 모듈 필요)은 쓰지 않는다 — 스캔 쪽은 아래에서 컴퓨터 내장 OCR 로
      removeHeaderFooter: !!options.settings.removeHeaderFooter,
      onProgress: (current: number, total: number) => {
        if (total > 1) status(`문서를 읽는 중… (${current}/${total})`);
      },
    })
  );

  if (!result.success) {
    // 옛 오피스 통(OLE2)인데 kordoc 이 못 읽었으면 까닭을 더 구체적으로 알려 준다
    if (kind === 'ole2' && result.code !== 'ENCRYPTED' && result.code !== 'DRM_PROTECTED') {
      const content = inspectOle(bytes);
      if (content === 'encrypted') return { success: false, error: ENCRYPTED_MESSAGE, notes };
      if (content === 'doc') return { success: false, error: LEGACY_DOC_MESSAGE, notes };
      if (content === 'ppt') return { success: false, error: LEGACY_PPT_MESSAGE, notes };
    }
    return { success: false, error: describeFailure(result), notes };
  }

  let markdown = result.markdown ?? '';
  let ocrPages = new Map<number, OcrPageResult>();

  if (result.fileType === 'pdf') {
    const need = pagesNeedingOcr(result);
    const total = need.all ? result.pageCount ?? 0 : need.pages.length;
    if (need.all || need.pages.length > 0) {
      if (!options.settings.ocrEnabled) {
        notes.push(
          `스캔된 것으로 보이는 쪽 ${total || '여러'}개는 OCR이 꺼져 있어 글자를 읽지 않았습니다. (설정에서 OCR을 켜 주세요)`
        );
      } else {
        const support = await getOcrSupport();
        if (!support.ok) {
          notes.push(support.message);
        } else {
          // 스캔 쪽 원본 그림도 노트에 넣을지 (텍스트만 추출이면 만들지 않는다)
          const withPageImages =
            (options.settings.ocrPageImages ?? true) && options.settings.extractContent !== 'text';
          ocrPages = await ocrPdfPages(
            bytes,
            need.all ? null : need.pages,
            support.maxSide,
            withPageImages,
            status
          );
          markdown = mergeOcrPages(result, ocrPages, need.all);
          notes.push(
            `스캔 쪽 ${ocrPages.size}개를 ${support.label}로 읽었습니다.` +
              (withPageImages ? ' (원본 쪽 그림도 함께 넣음)' : '')
          );
        }
      }
    }
  }

  // 마크다운에서 실제로 가리키는 그림만 저장한다
  // (스캔 쪽에서 kordoc 이 뽑은 큰 PNG 대신, 설정을 켜면 우리가 만든 가벼운 쪽 그림 JPEG 를 넣는다)
  const images: Record<string, Uint8Array> = {};
  for (const image of result.images ?? []) {
    if (markdown.includes(image.filename)) {
      images[image.filename] = image.data;
    }
  }
  for (const page of ocrPages.values()) {
    if (page.image) images[page.image.filename] = page.image.data;
  }

  return {
    success: true,
    markdown,
    images,
    metadata: {
      filetype: result.fileType,
      page_count: result.pageCount,
      processor: `kordoc ${KORDOC_VERSION}`,
    },
    notes,
  };
}

function pagesNeedingOcr(result: ParseSuccess): { all: boolean; pages: number[] } {
  const warnings = result.warnings ?? [];
  const all =
    result.isImageBased === true ||
    warnings.some((w) => w.code === 'NEEDS_OCR' && typeof w.page !== 'number');
  const pages = [
    ...new Set(
      warnings
        .filter((w) => w.code === 'NEEDS_OCR' && typeof w.page === 'number')
        .map((w) => w.page as number)
    ),
  ].sort((a, b) => a - b);
  return { all, pages };
}

/** 스캔 쪽을 그림으로 그려 OCR → 쪽 번호별 마크다운(+ 원하면 노트에 넣을 쪽 그림) */
async function ocrPdfPages(
  bytes: ArrayBuffer,
  pages: number[] | null,
  maxSide: number,
  withPageImages: boolean,
  status: (message: string) => void
): Promise<Map<number, OcrPageResult>> {
  return withPdfGlobals(async () => {
    const out = new Map<number, OcrPageResult>();
    const renderer = await PdfPageRenderer.open(bytes);
    try {
      const targets = (pages ?? range(1, renderer.pageCount)).filter(
        (p) => p >= 1 && p <= renderer.pageCount
      );
      const digits = Math.max(3, String(renderer.pageCount).length);
      for (let i = 0; i < targets.length; i += OCR_CHUNK) {
        const chunk = targets.slice(i, i + OCR_CHUNK);
        status(`스캔 쪽 글자 인식 중… (${i + chunk.length}/${targets.length}쪽)`);
        const rendered: { png: Uint8Array; jpeg?: Uint8Array }[] = [];
        for (const page of chunk) {
          rendered.push(
            await renderer.renderPage(page, maxSide, withPageImages ? PAGE_IMAGE_LONG_SIDE : undefined)
          );
        }
        const recognized = await recognizePngs(rendered.map((r) => r.png));
        chunk.forEach((page, idx) => {
          const jpeg = rendered[idx].jpeg;
          out.set(page, {
            markdown: linesToMarkdown(recognized[idx]?.lines ?? []),
            image: jpeg
              ? { filename: `page_${String(page).padStart(digits, '0')}.jpg`, data: jpeg }
              : undefined,
          });
        });
      }
    } finally {
      await renderer.destroy();
    }
    return out;
  });
}

/** OCR 한 쪽의 마크다운 — 쪽 그림이 있으면 그 위에 둔다(원본과 대조하기 쉽게) */
function ocrPageMarkdown(page: OcrPageResult): string {
  const parts: string[] = [];
  if (page.image) parts.push(`![${page.image.filename}](${page.image.filename})`);
  if (page.markdown.trim()) parts.push(page.markdown);
  return parts.join('\n\n');
}

function mergeOcrPages(
  result: ParseSuccess,
  ocrResults: Map<number, OcrPageResult>,
  all: boolean
): string {
  const ocr = new Map([...ocrResults.entries()].map(([n, page]) => [n, ocrPageMarkdown(page)]));
  const ocrInOrder = () =>
    [...ocr.entries()].sort((a, b) => a[0] - b[0]).map(([, md]) => md);

  if (all) {
    return ocrInOrder().filter((md) => md.trim()).join('\n\n');
  }
  if (result.pages && result.pages.length > 0) {
    const byPage = new Map(result.pages.map((p) => [p.pageNumber, p.markdown]));
    const pageNumbers = [...new Set([...byPage.keys(), ...ocr.keys()])].sort((a, b) => a - b);
    return pageNumbers
      .map((n) => (ocr.has(n) ? ocr.get(n) ?? '' : byPage.get(n) ?? ''))
      .filter((md) => md.trim())
      .join('\n\n');
  }
  // 쪽 정보가 없으면 OCR 결과를 끝에 붙인다
  return [result.markdown ?? '', ...ocrInOrder()].filter((md) => md.trim()).join('\n\n');
}

// ── 그림 파일(png·jpg) ───────────────────────────────────────────

async function convertImage(
  bytes: ArrayBuffer,
  options: LocalConvertOptions,
  kind: SniffKind
): Promise<LocalConversionResult> {
  const status = options.onStatus ?? (() => undefined);
  if (!options.settings.ocrEnabled) {
    return {
      success: false,
      error: '그림 파일은 OCR로만 변환할 수 있습니다. 설정에서 "스캔본·사진 글자 인식(OCR)"을 켜 주세요.',
      notes: [],
    };
  }
  const support = await getOcrSupport();
  if (!support.ok) {
    return { success: false, error: support.message, notes: [] };
  }

  let data = bytes;
  let extension = options.extension;
  // 아이폰 사진(HEIC)·TIFF 는 브라우저가 못 연다 — 맥은 내장 도구로 JPEG 로 바꿔 읽는다
  const needsOsTool =
    kind === 'heic' ||
    kind === 'tiff' ||
    (kind === 'unknown' && OS_CONVERTED_IMAGE_EXTENSIONS.includes(extension));
  if (needsOsTool) {
    if (process.platform !== 'darwin') {
      return {
        success: false,
        error: '이 컴퓨터(윈도우)에서는 아직 HEIC·TIFF 그림을 읽지 못합니다. JPG나 PNG로 바꿔서 넣어 주세요.',
        notes: [],
      };
    }
    status('그림 형식을 바꾸는 중…');
    try {
      const jpeg = await convertImageWithMacSips(bytes, kind === 'tiff' ? 'tiff' : 'heic');
      data = jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength) as ArrayBuffer;
      extension = 'jpg';
    } catch (error) {
      console.error('[A4P 문서 변환] 그림 형식 바꾸기 실패:', error);
      return {
        success: false,
        error: '그림을 열지 못했습니다(손상됐거나 지원하지 않는 그림입니다).',
        notes: [],
      };
    }
  }

  status('그림에서 글자를 읽는 중…');
  // 원본 그림도 노트에 넣을지 — 스캔 쪽과 같은 설정을 따른다(텍스트만 추출이면 만들지 않는다)
  const withImage =
    (options.settings.ocrPageImages ?? true) && options.settings.extractContent !== 'text';
  let png: Uint8Array;
  let photo: Uint8Array | undefined;
  try {
    const converted = await imageFileToOcrImages(
      data,
      extension,
      support.maxSide,
      withImage ? PAGE_IMAGE_LONG_SIDE : undefined
    );
    png = converted.png;
    photo = converted.jpeg;
  } catch (error) {
    console.error('[A4P 문서 변환] 그림 열기 실패:', error);
    return {
      success: false,
      error: '그림을 열지 못했습니다(손상됐거나 지원하지 않는 그림입니다).',
      notes: [],
    };
  }
  const [page] = await recognizePngs([png]);
  const text = linesToMarkdown(page?.lines ?? []);
  if (!text.trim()) {
    return { success: false, error: '그림에서 글자를 찾지 못했습니다.', notes: [] };
  }
  // 원본 그림을 글 위에 둔다(원본과 대조하기 쉽게) — 스캔 쪽과 같은 방식
  const images: Record<string, Uint8Array> = {};
  let markdown = text;
  if (photo) {
    images[PHOTO_IMAGE_NAME] = photo;
    markdown = `![${PHOTO_IMAGE_NAME}](${PHOTO_IMAGE_NAME})\n\n${text}`;
  }
  return {
    success: true,
    markdown,
    images,
    metadata: { filetype: options.extension, processor: support.label },
    notes: [],
  };
}

// ── 도우미 ─────────────────────────────────────────────────────

function range(from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from; i <= to; i++) out.push(i);
  return out;
}

function describeFailure(result: ParseFailure): string {
  switch (result.code) {
    case 'ENCRYPTED':
      return '암호가 걸린 문서입니다. 원래 프로그램에서 암호를 풀고 다시 저장한 뒤 변환해 주세요.';
    case 'DRM_PROTECTED':
      return '문서 보안(DRM)이 걸린 파일이라 변환할 수 없습니다.';
    case 'CORRUPTED':
      return '파일이 손상되었거나 끝까지 저장되지 않았습니다.';
    case 'UNSUPPORTED_FORMAT':
      return '지원하지 않는 파일 형식입니다.';
    case 'EMPTY_INPUT':
      return '빈 파일입니다.';
    case 'DECOMPRESSION_BOMB':
    case 'ZIP_BOMB':
      return '압축이 비정상적으로 큰 파일이라 안전을 위해 변환하지 않았습니다.';
    default:
      return result.error || '알 수 없는 오류';
  }
}
