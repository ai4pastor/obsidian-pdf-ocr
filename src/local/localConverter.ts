import { App, Notice, Platform } from 'obsidian';
import {
  BaseConverter,
  ConversionSource,
  ConvertOptions,
  reportFailure,
  say,
} from '../converter';
import { MarkerSettings } from '../settings';
import { ConverterSettingDefinition } from '../utils/converterSettingsUtils';
import { checkForExistingFiles } from '../utils/fileUtils';
import { checkSettings } from '../utils/settingsUtils';
import { yieldToUi } from '../utils/yield';
import { captureGlobals, restoreGlobals } from './globalsGuard';
import type { OcrSupport } from './ocr/types';
import { TEXT_EXTENSIONS, convertTextFormat } from './textFormats';
import type { LocalConversionResult } from './types';

/**
 * 로컬 엔진(kordoc)이 변환하는 문서 형식.
 * kordoc 은 확장자가 아니라 파일 내용으로 형식을 알아보므로, 속이 같은 변형(매크로 문서·서식 파일·쇼)도 함께 받는다.
 */
export const LOCAL_DOCUMENT_EXTENSIONS = [
  'pdf',
  // 한글
  'hwp', 'hwpx', 'hml', 'hwt',
  // 워드
  'docx', 'docm', 'dotx', 'dotm',
  // 파워포인트
  'pptx', 'pptm', 'ppsx', 'ppsm', 'potx', 'potm',
  // 엑셀
  'xlsx', 'xlsm', 'xltx', 'xltm', 'xls',
  // 전자책 · 오픈 문서 · 서식 있는 글 (0.10.0, 직접 작성한 변환기 — src/local/formats/)
  'epub', 'odt', 'ott', 'rtf',
];
/** 그림(OCR) — heic·heif·tif·tiff 는 맥에서만 */
export const LOCAL_IMAGE_EXTENSIONS = [
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'heif', 'tif', 'tiff',
];
/** 글자 파일 — 무거운 엔진 없이 변환 */
export const LOCAL_TEXT_EXTENSIONS = TEXT_EXTENSIONS;
/**
 * 옛 오피스 형식(97-2003) — 새 형식으로 바꿔 변환한다(0.10.0, 이음오피스 doc2docx·ppt2pptx 이식).
 * 이름만 옛 형식이고 속이 새 형식(zip)이면 그대로 변환된다.
 */
export const LEGACY_OFFICE_EXTENSIONS = ['doc', 'dot', 'ppt', 'pps', 'pot'];
/** 이보다 큰 파일은 변환 전에 "시간이 걸린다"고 알린다 */
const LARGE_FILE_MB = 30;
/** 이보다 큰 파일은 변환하지 않는다 — 옵시디언이 멈추거나 메모리가 모자랄 수 있다 */
const MAX_FILE_MB = 300;
/** 글자 파일 상한 — 이보다 크면 노트로 열기 어렵다 */
const MAX_TEXT_FILE_MB = 10;

type EngineModule = typeof import('./engine');
let enginePromise: Promise<EngineModule> | null = null;

/**
 * 무거운 엔진(kordoc·pdf.js·OCR)은 처음 변환할 때 한 번만 불러온다.
 * 번들한 pdf.js 가 불러오는 순간 덮어쓰는 전역(pdfjsLib·pdfjsWorker)은 곧바로 원래대로 돌려놓는다.
 */
export function loadLocalEngine(): Promise<EngineModule> {
  if (!enginePromise) {
    enginePromise = (async () => {
      const saved = captureGlobals();
      try {
        return await import('./engine');
      } finally {
        restoreGlobals(saved);
      }
    })();
    enginePromise.catch(() => {
      enginePromise = null;
    });
  }
  return enginePromise;
}

/** 설정 화면의 "OCR 점검" 단추용 */
export async function checkLocalOcr(): Promise<OcrSupport> {
  const engine = await loadLocalEngine();
  return engine.getOcrSupport(true);
}


/**
 * PDF 쪽 표시 줄을 만드는 함수. 원본 PDF 가 볼트에 남아 있으면 그 쪽으로 가는 링크(눌러서 원본 쪽을 본다),
 * 아니면(컴퓨터에서 가져온 파일·변환 뒤 원본을 지우는 설정) 글자만.
 */
export function pageMarkerFor(
  settings: MarkerSettings,
  source: ConversionSource
): (page: number) => string {
  const original = source.vaultFile;
  const keepsOriginal = !!original && (!settings.deleteOriginal || !!source.pages);
  // 링크를 끊는 글자(# | ^ [ ])가 이름에 든 파일은 링크로 적을 수 없어 글자만 적는다
  const linkable = !!original && !/[#|^[\]]/.test(original.path);
  if (original && keepsOriginal && linkable) {
    return (page) => `[[${original.path}#page=${page}|— ${page}쪽 —]]`;
  }
  return (page) => `— ${page}쪽 —`;
}

export class LocalConverter extends BaseConverter {
  async convert(
    app: App,
    settings: MarkerSettings,
    source: ConversionSource,
    options?: ConvertOptions
  ): Promise<boolean> {
    const extension = source.extension;
    const isTextFormat = LOCAL_TEXT_EXTENSIONS.includes(extension);

    // 글자 파일은 어느 기기에서나 되고, 나머지는 PC 전용(엔진이 Node 를 쓴다)
    if (!isTextFormat && !Platform.isDesktopApp) {
      return reportFailure(
        options,
        source,
        '로컬 변환은 PC(맥·윈도우)에서만 됩니다. 휴대폰·태블릿에서는 설정에서 Mistral 엔진을 고르거나 PC에서 변환해 주세요.'
      );
    }

    if (!checkSettings(settings)) return false;

    const sizeMB = source.size / 1024 / 1024;
    const limitMB = isTextFormat ? MAX_TEXT_FILE_MB : MAX_FILE_MB;
    // 여러 장을 합칠 때는 한 장씩 읽으므로 낱장 크기로 본다
    const largest = source.parts
      ? Math.max(0, ...source.parts.map((part) => part.size)) / 1024 / 1024
      : sizeMB;
    if (largest > limitMB) {
      return reportFailure(
        options,
        source,
        `파일이 너무 큽니다(${Math.round(largest)}MB). 이 형식은 ${limitMB}MB까지 변환할 수 있습니다.`
      );
    }

    const folderPath = source.folderPath;

    // 일괄 변환에서 덮어쓰기를 이미 확인받았으면 파일별 다이얼로그 생략
    if (!options?.overwriteExisting) {
      if (!(await checkForExistingFiles(app, source, settings))) {
        if (options?.report) options.report.skipped = true;
        return true;
      }
    }

    // 큰 파일은 컴퓨터 안에서 처리하는 동안 옵시디언이 잠깐씩 멈출 수 있다(225쪽·144MB 책 PDF 실측 약 20초)
    if (sizeMB > LARGE_FILE_MB) {
      say(
        options,
        `${source.name}: 큰 파일(${Math.round(sizeMB)}MB)이라 변환에 시간이 걸리고, 그동안 옵시디언이 잠깐씩 멈출 수 있습니다.`,
        8000
      );
    }

    const status = options?.quiet ? null : new Notice(`${source.name} 변환 준비 중…`, 0);
    const setStatus = (message: string) => {
      status?.setMessage(`${source.name} — ${message}`);
      options?.onStatus?.(message);
    };
    try {
      setStatus('변환 준비 중…');
      await yieldToUi(); // 안내 문구가 먼저 그려지게
      let result: LocalConversionResult;
      if (source.parts) {
        // 여러 사진·그림을 한 노트로 — 낱장은 엔진이 차례로 읽는다
        const engine = await loadLocalEngine();
        result = await engine.convertImageSet(source.parts, { settings, onStatus: setStatus });
      } else if (isTextFormat) {
        result = convertTextFormat(await source.read(), extension);
      } else {
        const bytes = await source.read();
        const engine = await loadLocalEngine();
        result = await engine.convertLocally(bytes, {
          extension,
          settings,
          onStatus: setStatus,
          pages: source.pages?.pages,
          pageMarker: settings.pdfPageMarkers ? pageMarkerFor(settings, source) : undefined,
        });
      }

      if (!result.success) {
        return reportFailure(options, source, result.error || '알 수 없는 오류');
      }

      setStatus('노트를 만드는 중…');
      const ok = await this.processConversionResult(app, settings, result, folderPath, source, options);
      if (!ok) return false;

      for (const note of result.notes) {
        options?.report?.notes.push(note);
        say(options, note, 8000);
      }

      await this.finishNote(app, settings, result, source, options);
      return true;
    } catch (error) {
      console.error(`[A4P 문서 변환] ${source.name} 로컬 변환 오류:`, error);
      const message = error instanceof Error ? error.message : String(error);
      return reportFailure(options, source, message);
    } finally {
      status?.hide();
    }
  }

  async testConnection(): Promise<boolean> {
    return true; // 로컬 엔진은 연결할 서버가 없다
  }

  getConverterSettings(): ConverterSettingDefinition[] {
    return [];
  }
}
