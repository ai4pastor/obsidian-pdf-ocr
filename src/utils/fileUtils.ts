import { App, Notice, TFile, TFolder, base64ToArrayBuffer, normalizePath } from 'obsidian';
import { MarkerSettings } from '../settings';
import { MarkerOkayCancelDialog } from '../modals';
import { ConversionSource, targetMdPath } from '../converter';
import { convertBibleReferences, unwrapLinksFromUnderline } from './bibleLinks';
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

/** 같은 이름의 노트가 이미 있으면 덮어쓸지 묻는다 — 없거나 덮어쓰기로 했으면 true */
export async function checkForExistingFiles(
  app: App,
  source: ConversionSource
): Promise<boolean> {
  const mdPath = targetMdPath(source);
  const existing = app.vault.getAbstractFileByPath(mdPath);
  if (!(existing instanceof TFile)) return true;
  return new Promise((resolve) => {
    let answered = false;
    const dialog = new MarkerOkayCancelDialog(
      app,
      '동일한 이름의 마크다운 파일 존재',
      `${mdPath} 파일이 이미 존재합니다. 덮어쓰시겠습니까?`,
      (result) => {
        answered = true;
        resolve(result);
      }
    );
    // 버튼 없이 닫아도(X·ESC) 기다리던 변환이 멈춰 서지 않게 — "덮어쓰지 않음"으로 처리
    const originalOnClose = dialog.onClose.bind(dialog);
    dialog.onClose = () => {
      originalOnClose();
      if (!answered) {
        answered = true;
        resolve(false);
      }
    };
    dialog.open();
  });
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
    markdown = convertBibleReferences(markdown);
  }
  // 링크가 든 밑줄 태그는 벗긴다 — 그대로 두면 편집 화면(Live Preview)에서 링크가 눌리지 않음
  markdown = unwrapLinksFromUnderline(markdown);

  const existingFile = app.vault.getAbstractFileByPath(filePath);
  if (existingFile instanceof TFile) {
    file = existingFile;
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

export async function addMetadataToMarkdownFile(
  app: App,
  metadata: { [key: string]: any },
  folderPath: string,
  source: ConversionSource
) {
  const fileName = source.basename + '.md';
  const filePath = folderPath + fileName;
  const file = app.vault.getAbstractFileByPath(filePath);
  if (file instanceof TFile) {
    // use the processFrontMatter function to add the metadata to the markdown file
    const frontmatter = generateFrontmatter(metadata);
    await app.fileManager
      .processFrontMatter(file, (fm: any) => {
        return frontmatter + fm;
      })
      .catch((error: any) => {
        console.error('Error adding metadata to markdown file:', error);
      });
  }
}

function generateFrontmatter(metadata: { [key: string]: any }): string {
  let frontmatter = '---\n';
  const frontmatterKeys = ['languages', 'filetype', 'ocr_stats', 'block_stats'];
  for (const [key, value] of Object.entries(metadata)) {
    if (frontmatterKeys.includes(key)) {
      if (key === 'ocr_stats' || key === 'block_stats') {
        for (const [k, v] of Object.entries(value)) {
          frontmatter += `${k}: ${
            k === 'equations'
              ? JSON.stringify(v).slice(1, -1).replace(/"/g, '')
              : v
          }\n`;
        }
      } else {
        frontmatter += `${key}: ${value}\n`;
      }
    }
  }
  frontmatter += '---\n';
  return frontmatter;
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
