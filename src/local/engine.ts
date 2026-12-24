// 로컬 변환 엔진(무거운 부분) — localConverter.ts 가 처음 변환할 때만 불러온다(데스크톱 전용).
import { parse, VERSION as KORDOC_VERSION } from 'kordoc';
import type { ParseFailure, ParseSuccess } from 'kordoc';
import type { MarkerSettings } from '../settings';
import { convertEpub } from './formats/epub';
import { convertOdt } from './formats/odt';
import { convertRtf } from './formats/rtf';
import { archiveMimetype } from './formats/zipUtil';
import { PdfPageRenderer, imageFileToOcrImages } from './imaging';
import { convertImageWithMacSips, getOcrSupport, recognizePngs } from './ocr';
import { linesToMarkdown } from './ocr/layout';
import { withPdfGlobals } from './pdfGlobals';
import { convertLegacyDoc, describeLegacyDocError } from './legacyDoc';
import { convertLegacyPpt, describeLegacyPptError } from './legacyPpt';
import { inspectOle, sniff, type SniffKind } from './sniff';
import { convertHtml } from './textFormats';
import { formatPageList } from '../utils/pageRange';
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

/** 옛 오피스(97-2003) 확장자 — 속이 OLE2 통이면 무엇인지 먼저 알아본다 */
const LEGACY_OLE_EXTENSIONS = ['doc', 'dot', 'ppt', 'pps', 'pot'];
const ENCRYPTED_MESSAGE =
  '암호가 걸린 문서입니다. 원래 프로그램에서 암호를 풀고 다시 저장한 뒤 변환해 주세요.';

/** OCR 을 한 번에 몇 쪽씩 묶어 돌릴지 — 진행 표시를 위해 나눈다(맥은 한 묶음을 프로세스 넷에 나눠 함께 읽는다) */
const OCR_CHUNK = 8;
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
  /** PDF 일부 쪽만 변환할 때 — 쪽 번호(1부터, 작은 것부터). PDF 가 아니면 쓰지 않는다 */
  pages?: number[];
  /**
   * PDF 쪽이 바뀌는 자리에 적을 쪽 표시(한 줄)를 만드는 함수 — 주면 쪽마다 그 줄을 앞에 넣는다.
   * (설정 「PDF 쪽 번호 표시」를 켰을 때 localConverter 가 넘긴다. PDF 가 아니면 쓰지 않는다)
   */
  pageMarker?: (page: number) => string;
}

/** 한 노트로 합칠 사진·그림 한 장 */
export interface ImageSetPart {
  name: string;
  extension: string;
  read(): Promise<ArrayBuffer>;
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
    const result = convertRtf(bytes);
    if (result.success && extension !== 'rtf') {
      result.notes.push(`이름은 .${extension} 이지만 속은 RTF 문서여서 그 내용으로 변환했습니다.`);
    }
    return result;
  }
  // 압축 묶음 가운데 전자책(epub)·오픈 문서(odt) — kordoc 은 이 둘을 한글(hwpx)로 잘못 알아본다
  if (kind === 'zip') {
    const mimetype = archiveMimetype(bytes);
    const withImages = options.settings.extractContent !== 'text';
    if (mimetype.startsWith('application/epub') || (extension === 'epub' && !mimetype)) {
      return convertEpub(bytes, { withImages, onStatus: options.onStatus });
    }
    // 글 문서 계열(text · text-template · text-web · text-master)
    if (
      mimetype.startsWith('application/vnd.oasis.opendocument.text') ||
      (['odt', 'ott'].includes(extension) && !mimetype)
    ) {
      return convertOdt(bytes, { withImages });
    }
    if (mimetype.startsWith('application/vnd.oasis.opendocument')) {
      return {
        success: false,
        error:
          '오픈 문서의 표 계산·발표 형식은 지원하지 않습니다. 엑셀(.xlsx)·파워포인트(.pptx)로 저장한 뒤 변환해 주세요.',
        notes: [],
      };
    }
  }
  // 옛 워드·파워포인트(.doc·.ppt) — 이름만 옛 형식이고 속은 새 형식(zip)이면 그대로 변환된다
  if (LEGACY_OLE_EXTENSIONS.includes(extension) && kind === 'ole2') {
    const content = inspectOle(bytes);
    if (content === 'encrypted') return { success: false, error: ENCRYPTED_MESSAGE, notes: [] };
    if (content === 'doc') return convertLegacyDocDocument(bytes, options);
    if (content === 'ppt') return convertLegacyPptDocument(bytes, options);
  }
  return convertDocument(bytes, options, kind);
}

// ── 옛 워드(.doc) ───────────────────────────────────────────────

/** 옛 워드를 새 형식(.docx) 바이트로 바꾼 뒤 같은 길(kordoc)로 변환한다 */
async function convertLegacyDocDocument(
  bytes: ArrayBuffer,
  options: LocalConvertOptions
): Promise<LocalConversionResult> {
  const status = options.onStatus ?? (() => undefined);
  status('옛 워드 문서를 새 형식으로 바꾸는 중…');
  let legacy: Awaited<ReturnType<typeof convertLegacyDoc>>;
  try {
    legacy = await convertLegacyDoc(bytes);
  } catch (error) {
    console.error('[A4P 문서 변환] 옛 워드 변환 오류:', error);
    return { success: false, error: describeLegacyDocError(error), notes: [] };
  }
  const result = await convertDocument(legacy.docx, options, 'zip');
  if (result.success) {
    result.metadata = { ...result.metadata, filetype: 'doc' };
    result.notes.push('옛 워드(.doc)를 새 형식으로 바꿔 변환했습니다.');
  }
  return result;
}

// ── 옛 파워포인트(.ppt) ─────────────────────────────────────────

/** 옛 파워포인트를 새 형식(.pptx) 바이트로 바꾼 뒤 같은 길(kordoc)로 변환하고, 발표자 노트를 슬라이드마다 붙인다 */
async function convertLegacyPptDocument(
  bytes: ArrayBuffer,
  options: LocalConvertOptions
): Promise<LocalConversionResult> {
  const status = options.onStatus ?? (() => undefined);
  status('옛 파워포인트를 새 형식으로 바꾸는 중…');
  let legacy: Awaited<ReturnType<typeof convertLegacyPpt>>;
  try {
    legacy = await convertLegacyPpt(bytes);
  } catch (error) {
    console.error('[A4P 문서 변환] 옛 파워포인트 변환 오류:', error);
    return { success: false, error: describeLegacyPptError(error), notes: [] };
  }
  const result = await convertDocument(legacy.pptx, options, 'zip', legacy.notes);
  if (result.success) {
    result.metadata = { ...result.metadata, filetype: 'ppt' };
    result.notes.push(
      '옛 파워포인트(.ppt)를 새 형식으로 바꿔 변환했습니다. 애니메이션·링크는 옮겨지지 않습니다.'
    );
    if (legacy.warnings.length > 0) {
      result.notes.push(`그림 일부(${legacy.warnings.length}건)는 옛 형식이라 옮기지 못했습니다.`);
    }
  }
  return result;
}

/** 슬라이드별 마크다운 뒤에 발표자 노트를 붙인다(kordoc 이 새 형식 pptx 에서 내는 꼴과 같게) */
function mergeSlideNotes(result: ParseSuccess, markdown: string, slideNotes: string[]): string {
  const oneLine = (text: string) => text.replace(/\s*\n\s*/g, ' ').trim();
  if (!slideNotes.some((note) => note.trim())) return markdown;
  const pages = result.pages ?? [];
  if (pages.length === slideNotes.length && pages.length > 0) {
    return pages
      .map((page, index) => {
        const note = oneLine(slideNotes[index] ?? '');
        return note ? `${page.markdown.trimEnd()}\n\n> 발표자 노트: ${note}` : page.markdown.trimEnd();
      })
      .filter((text) => text.trim())
      .join('\n\n\n');
  }
  // 슬라이드 수가 맞지 않으면 끝에 모아 붙인다
  const list = slideNotes
    .map((note, index) => (note.trim() ? `- 슬라이드 ${index + 1}: ${oneLine(note)}` : ''))
    .filter(Boolean);
  return `${markdown.trimEnd()}\n\n## 발표자 노트\n\n${list.join('\n')}`;
}

// ── 문서(HWP·HWPX·PDF·DOCX·PPTX·XLSX) ─────────────────────────────

async function convertDocument(
  bytes: ArrayBuffer,
  options: LocalConvertOptions,
  kind: SniffKind,
  slideNotes?: string[]
): Promise<LocalConversionResult> {
  const status = options.onStatus ?? (() => undefined);
  const notes: string[] = [];
  // 쪽 범위는 PDF 에만 — 다른 형식은 쪽 경계가 어림값이라 쓰지 않는다
  const wanted = options.pages && options.pages.length > 0 ? options.pages : undefined;
  let pageFilter = kind === 'pdf' ? wanted : undefined;
  if (wanted && !pageFilter) {
    notes.push('PDF가 아니어서 쪽 범위는 적용하지 않고 전체를 변환했습니다.');
  }

  status('문서를 읽는 중…');
  const result = await withPdfGlobals(() =>
    parse(bytes.slice(0), {
      pages: pageFilter,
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
      // 이름은 다른 형식인데 속이 옛 워드·옛 파워포인트인 파일
      if (content === 'doc') return convertLegacyDocDocument(bytes, options);
      if (content === 'ppt') return convertLegacyPptDocument(bytes, options);
    }
    return { success: false, error: describeFailure(result), notes };
  }

  let markdown = result.markdown ?? '';
  if (slideNotes && slideNotes.length > 0) markdown = mergeSlideNotes(result, markdown, slideNotes);
  let ocrPages = new Map<number, OcrPageResult>();

  if (result.fileType === 'pdf') {
    // 고른 쪽이 문서 쪽수를 넘는지 — 하나도 안 걸리면 빈 노트 대신 까닭을 알린다
    const pageCount = result.pageCount ?? 0;
    if (pageFilter && pageCount > 0) {
      const inRange = pageFilter.filter((page) => page <= pageCount);
      if (inRange.length === 0) {
        return {
          success: false,
          error: `이 PDF는 모두 ${pageCount}쪽입니다. 쪽 범위(${formatPageList(pageFilter)})를 다시 확인해 주세요.`,
          notes: [],
        };
      }
      if (inRange.length < pageFilter.length) {
        notes.push(`이 PDF는 모두 ${pageCount}쪽이라 ${formatPageList(inRange)}쪽만 변환했습니다.`);
        pageFilter = inRange;
      }
    }
    const picked = pageFilter;
    const found = pagesNeedingOcr(result);
    // 일부 쪽만 변환할 때는 고른 쪽만 글자 인식한다
    const need = {
      all: found.all,
      pages: picked ? found.pages.filter((page) => picked.includes(page)) : found.pages,
    };
    const total = need.all ? picked?.length ?? pageCount : need.pages.length;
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
            need.all ? picked ?? null : need.pages,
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

  // 쪽 번호 표시 — 쪽마다 나눈 글 앞에 표시 줄을 넣는다(쪽 정보가 없는 PDF 는 그대로 두고 알린다)
  if (options.pageMarker && result.fileType === 'pdf' && markdown.trim()) {
    const marked = withPageMarkers(result, markdown, ocrPages, pageFilter, options.pageMarker);
    if (marked) markdown = marked;
    else notes.push('이 PDF는 쪽 경계를 알 수 없어 쪽 번호를 넣지 못했습니다.');
  }

  if (!markdown.trim()) {
    // 글도 그림도 없으면 빈 노트를 만들지 않고 까닭을 알린다
    return {
      success: false,
      error: notes.length > 0 ? `문서에서 글을 찾지 못했습니다. ${notes.join(' ')}` : '문서에서 글을 찾지 못했습니다.',
      notes: [],
    };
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
      // 쪽수는 PDF 만 실제 쪽이다(한글은 구역 수, 엑셀은 시트 수라 속성에 적으면 헷갈린다)
      page_count:
        result.fileType === 'pdf' ? (pageFilter ? pageFilter.length : result.pageCount) : undefined,
      page_range: pageFilter ? formatPageList(pageFilter) : undefined,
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
      const chunks: number[][] = [];
      for (let i = 0; i < targets.length; i += OCR_CHUNK) chunks.push(targets.slice(i, i + OCR_CHUNK));
      let done = 0;
      await overlapped(
        chunks,
        // 쪽 그리기(이 창에서) — 앞 묶음의 글자 인식(바깥 프로그램)이 도는 동안 다음 묶음을 그려 둔다
        async (chunk, index) => {
          if (index === 0) status(`스캔 쪽을 읽을 준비를 하는 중… (모두 ${targets.length}쪽)`);
          const rendered: { png: Uint8Array; jpeg?: Uint8Array }[] = [];
          for (const page of chunk) {
            rendered.push(
              await renderer.renderPage(page, maxSide, withPageImages ? PAGE_IMAGE_LONG_SIDE : undefined)
            );
          }
          return rendered;
        },
        async (rendered, chunk) => {
          status(`스캔 쪽 글자 인식 중… (${done + chunk.length}/${targets.length}쪽)`);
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
          done += chunk.length;
        }
      );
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

/** 마크다운 속 그림 링크의 파일 이름들 */
function imageTargets(markdown: string): string[] {
  return [...markdown.matchAll(/!\[[^\]\n]*\]\(([^)\s]+)\)/g)].map((match) => match[1]);
}

/**
 * 쪽마다 「쪽 표시 줄 + 그 쪽의 글」로 다시 엮는다. 쪽 정보가 없으면 null.
 * 쪽에 속하지 않고 문서 끝에 모여 있던 그림(kordoc 은 PDF 속 그림을 끝에 모은다)은 그대로 끝에 붙인다.
 */
function withPageMarkers(
  result: ParseSuccess,
  markdown: string,
  ocrPages: Map<number, OcrPageResult>,
  picked: number[] | undefined,
  marker: (page: number) => string
): string | null {
  const byPage = new Map((result.pages ?? []).map((page) => [page.pageNumber, page.markdown]));
  const ocr = new Map([...ocrPages.entries()].map(([n, page]) => [n, ocrPageMarkdown(page)]));
  const numbers = [...new Set([...byPage.keys(), ...ocr.keys()])]
    .filter((n) => !picked || picked.includes(n))
    .sort((a, b) => a - b);
  const sections = numbers
    .map((n) => ({ n, body: (ocr.has(n) ? ocr.get(n) ?? '' : byPage.get(n) ?? '').trim() }))
    .filter((section) => section.body);
  if (sections.length === 0) return null;
  let out = sections.map((section) => `${marker(section.n)}\n\n${section.body}`).join('\n\n');
  const kept = new Set(imageTargets(out));
  const leftover = imageTargets(markdown).filter((name) => !kept.has(name));
  if (leftover.length > 0) {
    out += '\n\n' + [...new Set(leftover)].map((name) => `![${name}](${name})`).join('\n\n');
  }
  return out;
}

// ── 그림 파일(png·jpg) ───────────────────────────────────────────

const IMAGE_OPEN_ERROR = '그림을 열지 못했습니다(손상됐거나 지원하지 않는 그림입니다).';
const OCR_OFF_ERROR =
  '그림 파일은 OCR로만 변환할 수 있습니다. 설정에서 "스캔본·사진 글자 인식(OCR)"을 켜 주세요.';

/** 원본 그림도 노트에 넣을지 — 스캔 쪽과 같은 설정을 따른다(텍스트만 추출이면 만들지 않는다) */
function wantsEmbeddedImage(settings: MarkerSettings): boolean {
  return (settings.ocrPageImages ?? true) && settings.extractContent !== 'text';
}

/**
 * 그림 한 장을 글자 인식용 PNG(+ 노트에 넣을 JPEG)로 준비한다.
 * 아이폰 사진(HEIC)·TIFF 는 브라우저가 못 열어 맥 내장 도구로 JPEG 로 바꿔 읽는다.
 */
async function prepareImage(
  bytes: ArrayBuffer,
  extension: string,
  kind: SniffKind,
  maxSide: number,
  withImage: boolean,
  status?: (message: string) => void
): Promise<{ png: Uint8Array; jpeg?: Uint8Array } | { error: string }> {
  let data = bytes;
  let ext = extension;
  const needsOsTool =
    kind === 'heic' ||
    kind === 'tiff' ||
    (kind === 'unknown' && OS_CONVERTED_IMAGE_EXTENSIONS.includes(extension));
  if (needsOsTool) {
    if (process.platform !== 'darwin') {
      return {
        error: '이 컴퓨터(윈도우)에서는 아직 HEIC·TIFF 그림을 읽지 못합니다. JPG나 PNG로 바꿔서 넣어 주세요.',
      };
    }
    status?.('그림 형식을 바꾸는 중…');
    try {
      const jpeg = await convertImageWithMacSips(bytes, kind === 'tiff' ? 'tiff' : 'heic');
      data = jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength) as ArrayBuffer;
      ext = 'jpg';
    } catch (error) {
      console.error('[A4P 문서 변환] 그림 형식 바꾸기 실패:', error);
      return { error: IMAGE_OPEN_ERROR };
    }
  }
  try {
    return await imageFileToOcrImages(data, ext, maxSide, withImage ? PAGE_IMAGE_LONG_SIDE : undefined);
  } catch (error) {
    console.error('[A4P 문서 변환] 그림 열기 실패:', error);
    return { error: IMAGE_OPEN_ERROR };
  }
}

async function convertImage(
  bytes: ArrayBuffer,
  options: LocalConvertOptions,
  kind: SniffKind
): Promise<LocalConversionResult> {
  const status = options.onStatus ?? (() => undefined);
  if (!options.settings.ocrEnabled) {
    return { success: false, error: OCR_OFF_ERROR, notes: [] };
  }
  const support = await getOcrSupport();
  if (!support.ok) {
    return { success: false, error: support.message, notes: [] };
  }

  const prepared = await prepareImage(
    bytes,
    options.extension,
    kind,
    support.maxSide,
    wantsEmbeddedImage(options.settings),
    status
  );
  if ('error' in prepared) return { success: false, error: prepared.error, notes: [] };

  status('그림에서 글자를 읽는 중…');
  const [page] = await recognizePngs([prepared.png]);
  const text = linesToMarkdown(page?.lines ?? []);
  if (!text.trim()) {
    return { success: false, error: '그림에서 글자를 찾지 못했습니다.', notes: [] };
  }
  // 원본 그림을 글 위에 둔다(원본과 대조하기 쉽게) — 스캔 쪽과 같은 방식
  const images: Record<string, Uint8Array> = {};
  let markdown = text;
  if (prepared.jpeg) {
    images[PHOTO_IMAGE_NAME] = prepared.jpeg;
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

/**
 * 그림 한 장의 글자만 읽어 돌려준다(노트·그림 파일은 만들지 않는다) — 「클립보드 그림의 글자 읽기」·「이 줄의 그림 글자 읽기」 명령용.
 * 글자를 못 찾으면 text 가 빈 글이다.
 */
export async function recognizeImageText(
  bytes: ArrayBuffer,
  extension: string,
  onStatus?: (message: string) => void
): Promise<{ ok: true; text: string; engine: string } | { ok: false; error: string }> {
  if (bytes.byteLength === 0) return { ok: false, error: '빈 그림입니다.' };
  const support = await getOcrSupport();
  if (!support.ok) return { ok: false, error: support.message };
  const prepared = await prepareImage(bytes, extension, sniff(bytes), support.maxSide, false, onStatus);
  if ('error' in prepared) return { ok: false, error: prepared.error };
  onStatus?.('그림에서 글자를 읽는 중…');
  const [page] = await recognizePngs([prepared.png]);
  return { ok: true, text: linesToMarkdown(page?.lines ?? []), engine: support.label };
}

/** 알림에 넣을 이름 목록 — 많으면 앞의 몇 개만 */
function nameList(names: string[], limit = 5): string {
  const shown = names.slice(0, limit).join(', ');
  return names.length > limit ? `${shown} 외 ${names.length - limit}장` : shown;
}

/**
 * 사진·그림 여러 장을 차례대로 읽어 한 노트로 합친다 — 장마다 「원본 그림 + 읽은 글」.
 * 글자를 못 찾은 장은 그림만 넣고, 열지 못한 장은 빼고 알린다.
 */
export async function convertImageSet(
  parts: ImageSetPart[],
  options: { settings: MarkerSettings; onStatus?: (message: string) => void }
): Promise<LocalConversionResult> {
  const status = options.onStatus ?? (() => undefined);
  if (parts.length === 0) return { success: false, error: '합칠 그림이 없습니다.', notes: [] };
  if (!options.settings.ocrEnabled) {
    return { success: false, error: OCR_OFF_ERROR, notes: [] };
  }
  const support = await getOcrSupport();
  if (!support.ok) {
    return { success: false, error: support.message, notes: [] };
  }

  const withImage = wantsEmbeddedImage(options.settings);
  const digits = Math.max(3, String(parts.length).length);
  const sections: string[] = [];
  const images: Record<string, Uint8Array> = {};
  const unreadable: string[] = [];
  const noText: string[] = [];
  let firstError = '';
  let withText = 0;

  type Prepared = { png: Uint8Array; jpeg?: Uint8Array } | null;
  const chunks: { start: number; parts: ImageSetPart[] }[] = [];
  for (let start = 0; start < parts.length; start += OCR_CHUNK) {
    chunks.push({ start, parts: parts.slice(start, start + OCR_CHUNK) });
  }
  await overlapped(
    chunks,
    // 사진 열기·크기 맞추기 — 앞 묶음의 글자 인식이 도는 동안 다음 묶음을 준비한다
    async (chunk) => {
      const prepared: Prepared[] = [];
      for (const part of chunk.parts) {
        let ready: { png: Uint8Array; jpeg?: Uint8Array } | { error: string };
        try {
          const bytes = await part.read();
          ready =
            bytes.byteLength === 0
              ? { error: '빈 파일입니다.' }
              : await prepareImage(bytes, part.extension, sniff(bytes), support.maxSide, withImage);
        } catch (error) {
          console.error(`[A4P 문서 변환] ${part.name} 읽기 실패:`, error);
          ready = { error: IMAGE_OPEN_ERROR };
        }
        if ('error' in ready) {
          unreadable.push(part.name);
          firstError = firstError || ready.error;
          prepared.push(null);
        } else {
          prepared.push(ready);
        }
      }
      return prepared;
    },
    async (prepared, chunk) => {
      status(`사진에서 글자를 읽는 중… (${chunk.start + chunk.parts.length}/${parts.length}장)`);
      const usable = prepared.filter((item): item is { png: Uint8Array; jpeg?: Uint8Array } => !!item);
      const recognized = usable.length > 0 ? await recognizePngs(usable.map((item) => item.png)) : [];
      let cursor = 0;
      chunk.parts.forEach((part, index) => {
        const item = prepared[index];
        if (!item) return;
        const text = linesToMarkdown(recognized[cursor++]?.lines ?? []);
        const pieces: string[] = [];
        if (item.jpeg) {
          const filename = `photo_${String(chunk.start + index + 1).padStart(digits, '0')}.jpg`;
          images[filename] = item.jpeg;
          pieces.push(`![${filename}](${filename})`);
        }
        if (text.trim()) {
          pieces.push(text);
          withText++;
        } else {
          noText.push(part.name);
        }
        if (pieces.length > 0) sections.push(pieces.join('\n\n'));
      });
    }
  );

  if (unreadable.length === parts.length) {
    return { success: false, error: firstError || IMAGE_OPEN_ERROR, notes: [] };
  }
  if (withText === 0) {
    return { success: false, error: `사진 ${parts.length - unreadable.length}장에서 글자를 찾지 못했습니다.`, notes: [] };
  }

  const notes = [`사진 ${parts.length - unreadable.length}장을 ${support.label}로 읽어 한 노트로 합쳤습니다.`];
  if (noText.length > 0) {
    notes.push(
      `글자를 찾지 못한 ${noText.length}장은 ${withImage ? '그림만 넣었습니다' : '넣지 않았습니다'}: ${nameList(noText)}`
    );
  }
  if (unreadable.length > 0) {
    notes.push(`열지 못한 ${unreadable.length}장은 뺐습니다: ${nameList(unreadable)}`);
  }
  const extensions = [...new Set(parts.map((part) => part.extension).filter(Boolean))];
  return {
    success: true,
    markdown: sections.join('\n\n'),
    images,
    metadata: {
      filetype: extensions.join('·') || '그림',
      page_count: parts.length - unreadable.length,
      processor: support.label,
    },
    notes,
  };
}

// ── 도우미 ─────────────────────────────────────────────────────

/**
 * 묶음마다 「준비(prepare) → 처리(process)」를 하되, 한 묶음을 처리하는 동안 다음 묶음을 미리 준비한다.
 * 글자 인식은 바깥 프로그램(맥 Vision·윈도우 OCR)이 하므로 그동안 이 창은 다음 쪽을 그릴 수 있다 — 스캔본이 그만큼 빨리 끝난다.
 * 처리는 늘 한 번에 하나, 차례대로다(결과 순서·진행 표시가 뒤섞이지 않는다). 메모리에는 많아야 두 묶음만 올라간다.
 */
async function overlapped<T, P>(
  chunks: T[],
  prepare: (chunk: T, index: number) => Promise<P>,
  process: (prepared: P, chunk: T, index: number) => Promise<void>
): Promise<void> {
  let running: Promise<void> | null = null;
  try {
    for (let index = 0; index < chunks.length; index++) {
      const prepared = await prepare(chunks[index], index);
      if (running) await running;
      running = process(prepared, chunks[index], index);
      // 다음 묶음을 준비하는 사이에 실패해도 「처리되지 않은 오류」로 새지 않게 — 실제 오류는 위·아래의 await 가 받는다
      running.catch(() => undefined);
    }
    if (running) await running;
  } catch (error) {
    // 준비가 실패했으면 돌고 있던 처리가 끝나기를 기다렸다가(임시 파일 정리) 오류를 넘긴다
    if (running) await running.catch(() => undefined);
    throw error;
  }
}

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
