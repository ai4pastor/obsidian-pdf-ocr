import { App, Notice, TFile, TFolder, base64ToArrayBuffer, normalizePath } from 'obsidian';
import { MarkerSettings } from '../settings';
import { ExistingNoteChoice, ExistingNoteDialog } from '../modals';
import { ConversionSource, targetMdPath } from '../converter';
import { convertBibleReferences, unwrapLinksFromUnderline } from './bibleLinks';
import { splitFrontmatter, tidyMarkdown } from './markdownTidy';
import { markSelfWrite } from './selfWrites';

/** 폴더가 없으면 만든다 — 여러 단계('a/b/c')도 위에서부터 차례로 */
export async function ensureFolder(app: App, folderPath: string): Promise<void> {
  const cleanPath = folderPath.replace(/\/+$/, '');
  if (!cleanPath) return; // 볼트 맨 위
  if (app.vault.getAbstractFileByPath(cleanPath) instanceof TFolder) return;
  let current = '';
  for (const part of cleanPath.split('/')) {
    current = current ? `${current}/${part}` : part;
    const existing = app.vault.getAbstractFileByPath(current);
    if (existing instanceof TFolder) continue;
    if (existing) throw new Error(`"${current}"은(는) 폴더가 아니라 파일입니다`);
    try {
      await app.vault.createFolder(current);
    } catch (error) {
      // 다른 작업이 방금 만들었으면 괜찮다
      if (!(app.vault.getAbstractFileByPath(current) instanceof TFolder)) throw error;
    }
  }
}

export async function createConversionFolder(
  app: App,
  folderPath: string
): Promise<string> {
  await ensureFolder(app, folderPath);
  return folderPath;
}

/** 이름 비교용 — 맥의 풀린 한글(NFD)·대소문자 차이를 같은 것으로 본다 */
const nameKey = (path: string) => path.normalize('NFC').toLowerCase();

/**
 * 「이름 2」, 「이름 3」… 가운데 아직 안 쓰인 첫 이름. 같은 이름의 노트뿐 아니라
 * 같은 이름의 폴더(그림 폴더가 그 이름을 쓴다)가 있어도 건너뛴다.
 * taken 을 주면 그 안의 이름(folderPath + basename 의 nameKey)도 쓰인 것으로 본다.
 */
export function nextFreeBasename(
  app: App,
  folderPath: string,
  basename: string,
  taken?: Set<string>
): string {
  for (let n = 2; ; n++) {
    const candidate = `${basename} ${n}`;
    if (taken?.has(nameKey(folderPath + candidate))) continue;
    if (app.vault.getAbstractFileByPath(folderPath + candidate + '.md')) continue;
    if (app.vault.getAbstractFileByPath(folderPath + candidate)) continue;
    return candidate;
  }
}

/** 이 변환 대상의 결과 노트가 이미 있는가 */
export function noteExists(app: App, source: ConversionSource): boolean {
  return app.vault.getAbstractFileByPath(targetMdPath(source)) instanceof TFile;
}

/**
 * 한 묶음에서 같은 이름의 노트가 이미 있는 것들에 새 이름을 붙인다(「새 이름으로 만들기」).
 * source.basename 을 바꾸므로 그림 폴더 이름도 따라간다. 묶음 안의 다른 이름과도 겹치지 않게 한다.
 */
export function renameCollidingSources(app: App, sources: ConversionSource[]): void {
  const taken = new Set(sources.map((source) => nameKey(source.folderPath + source.basename)));
  for (const source of sources) {
    if (!noteExists(app, source)) continue;
    source.basename = nextFreeBasename(app, source.folderPath, source.basename, taken);
    taken.add(nameKey(source.folderPath + source.basename));
  }
}

/**
 * 이 변환 대상의 결과 노트가 이미 있고, 그 노트에 속성 칸(맨 위 --- … ---)이 있는가.
 * 색인(metadataCache)만 보지 않고 파일을 읽어 본다 — 속성 칸의 형식이 깨진 노트는 색인에 속성이 없지만,
 * 그런 노트도 덮어쓸 때 속성 칸을 지킬 수 있어야 한다.
 */
export async function existingNoteHasProperties(app: App, source: ConversionSource): Promise<boolean> {
  const note = app.vault.getAbstractFileByPath(targetMdPath(source));
  if (!(note instanceof TFile)) return false;
  const frontmatter = app.metadataCache.getFileCache(note)?.frontmatter;
  if (frontmatter && Object.keys(frontmatter).length > 0) return true;
  try {
    // 속성 칸에 글이 한 줄이라도 있어야 지킬 것이 있다
    return /[^\s-]/.test(splitFrontmatter(await app.vault.cachedRead(note)).frontmatter);
  } catch {
    return false;
  }
}

/**
 * 같은 이름의 노트가 이미 있으면 「덮어쓰기 / 새 이름으로 만들기 / 취소」를 묻는다.
 * 없거나 덮어쓰기·새 이름을 골랐으면 true(새 이름이면 source.basename 을 바꿔 둔다), 취소면 false.
 * 있던 노트에 속성 칸이 있으면 「속성은 그대로 두기」도 함께 묻고, 고른 값은 설정에 기억한다.
 */
export async function checkForExistingFiles(
  app: App,
  source: ConversionSource,
  settings?: MarkerSettings
): Promise<boolean> {
  if (!noteExists(app, source)) return true;
  const mdPath = targetMdPath(source);
  const newName = nextFreeBasename(app, source.folderPath, source.basename);
  const hasProperties = await existingNoteHasProperties(app, source);
  let keepProperties = false;
  const choice = await new Promise<ExistingNoteChoice>((resolve) =>
    // 버튼 없이 닫아도(X·ESC) 창이 'cancel' 을 돌려준다 — 기다리던 변환이 멈춰 서지 않는다
    new ExistingNoteDialog(
      app,
      mdPath,
      newName,
      (picked, keep) => {
        keepProperties = keep;
        resolve(picked);
      },
      hasProperties ? settings?.keepPropertiesOnOverwrite ?? true : undefined
    ).open()
  );
  if (choice === 'cancel') return false;
  if (choice === 'overwrite' && hasProperties) {
    source.keepProperties = keepProperties;
    if (settings) settings.keepPropertiesOnOverwrite = keepProperties;
  }
  if (choice === 'rename') {
    // 묻는 사이에 그 이름이 쓰였을 수 있으므로 한 번 더 고른다
    source.basename = nextFreeBasename(app, source.folderPath, source.basename);
  }
  return true;
}

/**
 * 여러 파일을 한꺼번에 변환할 때 「모두 덮어쓰기」를 골랐으면, 속성 칸이 있는 노트를 덮어쓰는 대상에 「속성은 그대로 두기」를 건다.
 * 고른 값은 설정에 기억한다(저장은 부르는 쪽이).
 */
export async function applyKeepProperties(
  app: App,
  sources: ConversionSource[],
  keepProperties: boolean,
  settings: MarkerSettings
): Promise<void> {
  let any = false;
  for (const source of sources) {
    if (!(await existingNoteHasProperties(app, source))) continue;
    any = true;
    source.keepProperties = keepProperties;
  }
  if (any) settings.keepPropertiesOnOverwrite = keepProperties;
}

/** 마크다운 링크 주소에 쓸 수 있게 — 공백·괄호는 링크를 끊으므로 퍼센트 인코딩(한글은 그대로 둬 읽기 쉽게) */
export function encodeLinkPath(path: string): string {
  return path.replace(/\s+/g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/**
 * 이미지 하위 폴더를 쓰지 않을 때: 그림 이름이 문서마다 같아서(image_001.png·page_001.jpg·photo.jpg …)
 * 같은 폴더의 다른 노트 그림을 덮어쓴다. 그림 이름 앞에 노트 이름을 붙이고 마크다운의 링크도 함께 바꾼다.
 */
export function prefixImageNames(
  markdown: string | undefined,
  images: { [key: string]: string | Uint8Array },
  basename: string
): { markdown: string | undefined; images: { [key: string]: string | Uint8Array } } {
  const renamed: { [key: string]: string | Uint8Array } = {};
  const map = new Map<string, string>();
  for (const [name, data] of Object.entries(images)) {
    const newName = `${basename}_${name}`;
    map.set(name, newName);
    renamed[newName] = data;
  }
  const rewritten = markdown?.replace(
    /!\[[^\]\n]*\]\(([^)\s]+)\)/g,
    (match: string, target: string) => {
      const newName = map.get(target);
      return newName ? `![${newName}](${encodeLinkPath(newName)})` : match;
    }
  );
  return { markdown: rewritten, images: renamed };
}

// 이미지 데이터(base64 문자열 또는 바이트)를 정확한 길이의 ArrayBuffer 로
function toImageArrayBuffer(data: string | Uint8Array): ArrayBuffer {
  if (typeof data === 'string') return base64ToArrayBuffer(data);
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy.buffer;
}

/** 추출한 그림을 저장한다. 저장하지 못한 그림 수를 돌려준다 */
export async function createImageFiles(
  app: App,
  images: { [key: string]: string | Uint8Array },
  folderPath: string,
  quiet = false
): Promise<number> {
  const totalImages = Object.keys(images).length;
  let processedImages = 0;

  for (const [imageName, imageData] of Object.entries(images)) {
    try {
      const imagePath = normalizePath(folderPath + imageName);
      const imageArrayBuffer = toImageArrayBuffer(imageData);
      // 감시 폴더가 이 그림을 새 파일로 보고 다시 변환하지 않게 먼저 표시해 둔다
      markSelfWrite(imagePath);
      const existing = app.vault.getAbstractFileByPath(imagePath);
      if (existing instanceof TFile) {
        await app.vault.modifyBinary(existing, imageArrayBuffer);
      } else {
        await app.vault.createBinary(imagePath, imageArrayBuffer);
      }
      processedImages++;
    } catch (error) {
      console.error(
        `Failed to process image ${imageName}:`,
        error.message,
        error.stack
      );
    }
  }

  if (!quiet) {
    if (processedImages === totalImages) {
      new Notice(`이미지 ${totalImages}개 생성 완료`);
    } else {
      new Notice(
        `이미지 ${totalImages}개 중 ${processedImages}개 생성 (일부 실패)`
      );
    }
  }
  return totalImages - processedImages;
}

export async function createMarkdownFile(
  app: App,
  settings: MarkerSettings,
  markdown: string,
  folderPath: string,
  source: ConversionSource,
  openAfterConversion = true,
  quiet = false
) {
  // basename 사용 — 파일명에 점이 있어도(예: "2026.07.07 설교.pdf") 이름이 잘리지 않음
  const fileName = source.basename + '.md';
  const filePath = folderPath + fileName;
  let file: TFile;

  // 이미지 하위 폴더 사용 시: 마크다운 이미지 링크를 "원본이름/이미지파일명" 형식으로 교체
  // (한 줄에 그림이 여럿이어도 각각 바꾸고, 웹 주소·data URI·이미 경로가 붙은 링크는 그대로 둔다)
  if (settings.createAssetSubfolder) {
    const folderName = encodeLinkPath(source.basename);
    markdown = markdown.replace(
      /!\[[^\]\n]*\]\(([^)\s]+)\)/g,
      (match: string, target: string) =>
        /^(https?:|data:|app:|file:)/i.test(target) || target.includes('/')
          ? match
          : `![${target}](${folderName}/${target})`
    );
  }
  // remove images when only text is extracted
  if (settings.extractContent === 'text') {
    markdown = markdown.replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, '');
  }

  // 성경 구절 자동 wikilink 변환
  if (settings.bibleLinkConvert ?? true) {
    // 방금 변환한 글에는 속성 칸이 없다 — 맨 위 가로줄(---)을 속성 칸으로 잘못 보지 않게 보호를 끈다
    markdown = convertBibleReferences(markdown, { frontmatter: false });
  }
  // 링크가 든 밑줄 태그는 벗긴다 — 그대로 두면 편집 화면(Live Preview)에서 링크가 눌리지 않음
  markdown = unwrapLinksFromUnderline(markdown);
  // 길게 이어진 점선·빈 줄 정리
  markdown = tidyMarkdown(markdown);

  source.keptProperties = false;
  const existingFile = app.vault.getAbstractFileByPath(filePath);
  if (existingFile instanceof TFile) {
    file = existingFile;
    if (source.keepProperties) {
      // 있던 노트의 속성 칸은 그대로 두고 본문만 바꾼다(열려 있는 편집 화면의 저장 전 내용도 먼저 적는다)
      await flushOpenEditors(app, file);
      const { frontmatter } = splitFrontmatter(await app.vault.read(file));
      if (frontmatter) {
        markdown = (frontmatter.endsWith('\n') ? frontmatter : frontmatter + '\n') + markdown;
        source.keptProperties = true;
      }
    }
    await app.vault.modify(file, markdown);
  } else {
    file = await app.vault.create(filePath, markdown);
  }
  if (!quiet) new Notice(`마크다운 파일 생성: ${fileName}`);
  // 일괄 변환 시에는 파일마다 새 탭을 열지 않음
  if (openAfterConversion) {
    // 끝까지 기다린다 — 뒤이어 템플릿을 적용할 때 이 탭을 찾아 쓴다
    await app.workspace.openLinkText(file.path, '', true);
  }
}

/** 메타데이터 기록이 쓰는 속성 이름 — 템플릿의 키와 겹치지 않게 한글로 */
export const METADATA_KEYS = {
  file: '원본 파일',
  format: '원본 형식',
  pages: '쪽수',
  pageRange: '쪽 범위',
  date: '변환일',
  engine: '변환 엔진',
  title: '책 제목',
  author: '지은이',
} as const;

/** 오늘 날짜(이 컴퓨터 시간) — YYYY-MM-DD */
function localDate(): string {
  const now = new Date();
  const two = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** 이 노트가 열려 있고 아직 저장 전인 편집 내용이 있으면 먼저 파일에 적는다(속성을 쓸 때 그 내용을 잃지 않게) */
async function flushOpenEditors(app: App, file: TFile): Promise<void> {
  for (const leaf of app.workspace.getLeavesOfType('markdown')) {
    const view = leaf.view as any;
    if (view?.file?.path !== file.path || typeof view.save !== 'function') continue;
    try {
      await view.save();
    } catch (error) {
      console.error('[A4P 문서 변환] 속성 기록 전 저장 오류:', error);
    }
  }
}

/**
 * 변환한 노트의 속성(프런트매터)에 원본 정보를 적는다. 이 플러그인의 키(METADATA_KEYS)만 고쳐 쓰고
 * 템플릿이 넣은 다른 속성은 그대로 둔다(같은 이름의 키도 값이 있을 때만 고쳐 쓰고, 지우지는 않는다). 적었으면 true.
 * file 은 템플릿 적용 전에 잡아 둔 노트 — 템플릿이 노트를 옮겼어도 따라간다.
 */
export async function addMetadataToMarkdownFile(
  app: App,
  metadata: { [key: string]: any },
  file: TFile,
  source: ConversionSource
): Promise<boolean> {
  // 템플릿이 노트를 지웠으면 적을 곳이 없다 — 실패로 치지 않는다
  if (!(app.vault.getAbstractFileByPath(file.path) instanceof TFile)) return true;
  const text = (value: unknown) => String(value ?? '').trim();
  try {
    await flushOpenEditors(app, file);
    await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      const parts = source.parts;
      fm[METADATA_KEYS.file] =
        parts && parts.length > 1 ? `${parts[0].name} 외 ${parts.length - 1}장` : source.name;
      fm[METADATA_KEYS.format] = text(metadata.filetype) || source.extension;
      const pageCount = Number(metadata.page_count);
      if (Number.isFinite(pageCount) && pageCount > 0) fm[METADATA_KEYS.pages] = pageCount;
      // 일부 쪽만 변환했을 때만
      if (text(metadata.page_range)) fm[METADATA_KEYS.pageRange] = text(metadata.page_range);
      fm[METADATA_KEYS.date] = localDate();
      if (text(metadata.processor)) fm[METADATA_KEYS.engine] = text(metadata.processor);
      if (text(metadata.title)) fm[METADATA_KEYS.title] = text(metadata.title);
      if (text(metadata.author)) fm[METADATA_KEYS.author] = text(metadata.author);
    });
    return true;
  } catch (error) {
    console.error('[A4P 문서 변환] 속성(메타데이터) 기록 오류:', error);
    return false;
  }
}

export async function deleteOriginalFile(app: App, file: TFile, quiet = false) {
  try {
    await app.fileManager.trashFile(file);
    if (!quiet) new Notice('원본 파일 삭제 완료');
  } catch (error) {
    console.error('Error deleting original file:', error);
  }
}

/**
 * 컴퓨터에서 가져온 원본 파일을 볼트 폴더에 그대로 넣는다(사용자가 고른 경우에만).
 * 같은 이름이 이미 있으면 덮어쓰지 않고 "이름 (2).pdf" 처럼 새 이름으로 넣는다. 넣은 경로를 돌려준다.
 */
export async function copyOriginalIntoVault(
  app: App,
  folderPath: string,
  fileName: string,
  bytes: ArrayBuffer
): Promise<string> {
  await ensureFolder(app, folderPath);
  const dot = fileName.lastIndexOf('.');
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : '';
  let path = normalizePath(folderPath + fileName);
  for (let n = 2; app.vault.getAbstractFileByPath(path); n++) {
    path = normalizePath(`${folderPath}${stem} (${n})${ext}`);
  }
  markSelfWrite(path);
  await app.vault.createBinary(path, bytes);
  return path;
}
