import { App, Notice, TFile, TFolder } from 'obsidian';
import { MarkerSettings } from './settings';
import { ConverterSettingDefinition } from './utils/converterSettingsUtils';
import type { PageRange } from './utils/pageRange';

export interface ConversionResult {
  markdown?: string;
  // 파일명 → base64 문자열(Mistral) 또는 바이트(로컬 엔진)
  images?: { [key: string]: string | Uint8Array };
  metadata?: { [key: string]: any };
  success: boolean;
  error?: string;
}

/**
 * 변환할 대상 하나 — 볼트 안 파일이든 컴퓨터에서 고른 바깥 파일이든 같은 모양으로 다룬다.
 * 변환기는 TFile 대신 이것만 본다.
 */
export interface ConversionSource {
  /** 확장자를 포함한 원래 이름 (예: "강의안.pdf") */
  name: string;
  /** 결과 노트·그림 폴더 이름 (확장자 없음) */
  basename: string;
  /** 소문자 확장자 */
  extension: string;
  /** 바이트 수 */
  size: number;
  /** 결과 노트를 넣을 폴더 — 볼트 맨 위면 '', 아니면 'a/b/' 처럼 끝에 '/' */
  folderPath: string;
  read(): Promise<ArrayBuffer>;
  /** 볼트 안 원본 파일 — 바깥에서 가져온 파일이면 없다(원본 이동·삭제는 이것이 있을 때만) */
  vaultFile?: TFile;
  /** PDF 일부 쪽만 변환할 때의 쪽 범위 — 없으면 전체. 범위를 주면 원본 삭제 설정은 적용하지 않는다 */
  pages?: PageRange;
  /**
   * 여러 사진·그림을 한 노트로 합칠 때의 낱장들(차례대로). 있으면 로컬 엔진이 낱장마다 글자를 읽어 한 노트로 만든다.
   * 이때 name 은 묶음을 부르는 이름, extension 은 첫 장의 확장자, size 는 모두 더한 크기다.
   */
  parts?: SourcePart[];
  /**
   * 같은 이름의 노트를 덮어쓸 때 그 노트의 속성 칸(맨 위 --- … ---)은 그대로 두고 본문만 바꾼다
   * (확인 창에서 「있던 노트의 속성은 그대로 두기」를 골랐을 때).
   */
  keepProperties?: boolean;
  /** 실제로 속성 칸을 살려 두었다 — 노트를 쓴 뒤에 켜진다. 켜지면 템플릿을 다시 적용하지 않는다(속성 칸이 둘이 된다) */
  keptProperties?: boolean;
}

/** 한 노트로 합치는 사진·그림 한 장 */
export interface SourcePart {
  name: string;
  extension: string;
  size: number;
  read(): Promise<ArrayBuffer>;
}

/** 볼트 파일 → 변환 대상 (결과는 원본이 있던 폴더에) */
export function sourceFromVaultFile(app: App, file: TFile): ConversionSource {
  const parentPath = file.parent?.path;
  return {
    name: file.name,
    basename: file.basename,
    extension: file.extension.toLowerCase(),
    size: file.stat.size,
    folderPath: !parentPath || parentPath === '/' ? '' : parentPath + '/',
    read: () => app.vault.readBinary(file),
    vaultFile: file,
  };
}

/** 결과 노트 경로 */
export function targetMdPath(source: ConversionSource): string {
  return source.folderPath + source.basename + '.md';
}

/** 파일 하나의 변환 결과를 호출한 쪽(일괄 변환·가져오기 창)에 돌려주는 기록 */
export interface ConversionReport {
  /** 실패했을 때 사용자에게 보일 이유 */
  error?: string;
  /** 변환은 됐지만 알릴 것(OCR 꺼짐 등) */
  notes: string[];
  /** 같은 이름 노트가 있어 사용자가 덮어쓰지 않기로 함 */
  skipped?: boolean;
}

// 일괄 변환 시 개별 파일 동작 제어
export interface ConvertOptions {
  // 덮어쓰기를 이미 일괄로 확인받았으면 true — 파일별 확인 다이얼로그 생략
  overwriteExisting?: boolean;
  // 변환 후 생성된 노트를 열지 여부 (일괄 변환에서는 false)
  openAfterConversion?: boolean;
  // true 면 파일별 알림(Notice)을 띄우지 않는다 — 일괄 변환·가져오기 창이 진행 상황을 한곳에 보여 줄 때
  quiet?: boolean;
  // 진행 문구를 받을 곳 (quiet 일 때 알림 대신)
  onStatus?: (message: string) => void;
  // 실패 이유·알림을 받아 갈 기록
  report?: ConversionReport;
}

/** 실패 처리 — 이유를 기록에 남기고, quiet 가 아니면 알림도 띄운다 */
export function reportFailure(
  options: ConvertOptions | undefined,
  source: ConversionSource,
  message: string
): false {
  if (options?.report) options.report.error = message;
  if (!options?.quiet) new Notice(`변환 실패: ${source.name} — ${message}`, 8000);
  return false;
}

/** 알림 — quiet 면 띄우지 않는다 */
export function say(options: ConvertOptions | undefined, message: string, duration?: number): void {
  if (options?.quiet) return;
  new Notice(message, duration);
}

export interface Converter {
  convert(
    app: App,
    settings: MarkerSettings,
    source: ConversionSource,
    options?: ConvertOptions
  ): Promise<boolean>;
  testConnection(settings: MarkerSettings, silent?: boolean): Promise<boolean>;
  getConverterSettings(): ConverterSettingDefinition[]; // New method
}

import {
  addMetadataToMarkdownFile,
  createConversionFolder,
  createImageFiles,
  createMarkdownFile,
  deleteOriginalFile,
  ensureFolder,
  prefixImageNames,
} from './utils/fileUtils';
import { checkSettings } from './utils/settingsUtils';
import { applyTemplaterTemplate } from './utils/templater';

export abstract class BaseConverter implements Converter {
  abstract convert(
    app: App,
    settings: MarkerSettings,
    source: ConversionSource,
    options?: ConvertOptions
  ): Promise<boolean>;

  abstract testConnection(
    settings: MarkerSettings,
    silent?: boolean
  ): Promise<boolean>;

  abstract getConverterSettings(): ConverterSettingDefinition[];

  protected async prepareConversion(
    settings: MarkerSettings,
    source: ConversionSource
  ): Promise<string | null> {
    if (!checkSettings(settings)) {
      return null;
    }

    const connectionResult = await this.testConnection(settings, true);
    if (!connectionResult) {
      return null;
    }

    return source.folderPath;
  }

  protected async processConversionResult(
    app: App,
    settings: MarkerSettings,
    data: ConversionResult,
    folderPath: string,
    source: ConversionSource,
    options?: ConvertOptions
  ): Promise<boolean> {
    try {
      if (!data || !data.success) {
        return reportFailure(options, source, data?.error || '알 수 없는 오류');
      }

      await createConversionFolder(app, folderPath);

      // 이미지 하위 폴더를 끈 경우: 그림이 노트와 같은 폴더에 섞이므로 이름 앞에 노트 이름을 붙인다
      if (
        !settings.createAssetSubfolder &&
        settings.extractContent !== 'text' &&
        data.images &&
        Object.keys(data.images).length > 0
      ) {
        const prefixed = prefixImageNames(data.markdown, data.images, source.basename);
        data = { ...data, markdown: prefixed.markdown, images: prefixed.images };
      }

      // Process content based on settings
      if (settings.extractContent !== 'images' && data.markdown) {
        await createMarkdownFile(
          app,
          settings,
          data.markdown,
          folderPath,
          source,
          options?.openAfterConversion ?? true,
          options?.quiet
        );
      }

      if (
        settings.extractContent !== 'text' &&
        data.images &&
        Object.keys(data.images).length > 0
      ) {
        let imageFolderPath = folderPath;
        if (settings.createAssetSubfolder) {
          const subfolderPath = folderPath + source.basename;
          if (
            !(app.vault.getAbstractFileByPath(subfolderPath) instanceof TFolder)
          ) {
            await ensureFolder(app, subfolderPath);
          }
          imageFolderPath = subfolderPath + '/';
        }
        const failedImages = await createImageFiles(
          app,
          data.images,
          imageFolderPath,
          options?.quiet
        );
        if (failedImages > 0) {
          options?.report?.notes.push(`그림 ${failedImages}개를 저장하지 못했습니다.`);
        }
      }

      // 원본 삭제는 볼트 안 파일일 때만 — 컴퓨터에서 가져온 바깥 파일은 절대 건드리지 않는다.
      // 일부 쪽만 변환했거나 여러 장을 합친 경우에도 지우지 않는다(변환하지 않은 내용이 원본에 남아 있다)
      const originalFile = source.vaultFile;
      if (originalFile && settings.deleteOriginal && !source.pages && !source.parts) {
        await deleteOriginalFile(app, originalFile, options?.quiet);
      }
      return true;
    } catch (error) {
      console.error(
        'Failed to process conversion result:',
        error.message,
        error.stack
      );
      return reportFailure(
        options,
        source,
        `변환 결과를 저장하지 못했습니다 — ${error.message || '알 수 없는 오류'}`
      );
    }
  }

  /**
   * 노트를 만든 뒤의 마무리 — Templater 템플릿 적용, 그다음 메타데이터(속성) 기록.
   * 순서가 중요하다: 템플릿이 속성 블록(---)으로 시작하는 경우가 많아, 속성을 먼저 적어 두면
   * 템플릿의 속성 블록이 그 앞에 끼어들어 둘 다 깨진다. 템플릿을 먼저 적용하고 속성은 거기에 합친다.
   */
  protected async finishNote(
    app: App,
    settings: MarkerSettings,
    data: ConversionResult,
    source: ConversionSource,
    options?: ConvertOptions
  ): Promise<void> {
    // 「이미지만 추출」이면 노트를 만들지 않는다
    if (settings.extractContent === 'images') return;

    // 템플릿이 노트를 옮기거나 이름을 바꿀 수 있으므로(tp.file.move·rename) 노트를 먼저 잡아 둔다
    const note = app.vault.getAbstractFileByPath(targetMdPath(source));

    if (settings.templaterTemplate && source.keptProperties) {
      // 있던 속성을 살려 덮어쓴 노트 — 템플릿을 또 적용하면 속성 칸이 둘이 되어 깨진다
      options?.report?.notes.push('있던 노트의 속성을 그대로 두어 템플릿은 다시 적용하지 않았습니다.');
    } else if (settings.templaterTemplate) {
      await applyTemplaterTemplate(
        app,
        settings.templaterTemplate,
        targetMdPath(source),
        options?.openAfterConversion ?? true
      );
    }
    if (settings.writeMetadata && data.metadata && note instanceof TFile) {
      const written = await addMetadataToMarkdownFile(app, data.metadata, note, source);
      if (!written) {
        const message = '노트 속성(메타데이터)은 적지 못했습니다 — 노트 맨 위 속성 칸의 형식을 확인해 주세요.';
        options?.report?.notes.push(message);
        say(options, `${source.name}: ${message}`, 8000);
      }
    }
  }
}
