// 그림의 글자를 읽어 지금 노트에 바로 넣는 명령 두 가지 — 노트·그림 파일은 새로 만들지 않는다.
//  ① 클립보드 그림(화면 갈무리 등)의 글자를 읽어 커서 자리에 넣기
//  ② 커서가 놓인 줄의 그림(![[사진.png]] · ![](사진.png))에서 글자를 읽어 그 아래에 넣기
// 글자 인식은 컴퓨터 내장 OCR(맥 Apple Vision·윈도우 OCR)을 쓴다 — PC 전용.
import { App, Editor, MarkdownFileInfo, MarkdownView, Notice, Platform, TFile } from 'obsidian';
import { convertBibleReferences } from './utils/bibleLinks';
import { LOCAL_IMAGE_EXTENSIONS, loadLocalEngine } from './local/localConverter';
import type { MarkerSettings } from './settings';

const NOT_DESKTOP = '그림 글자 읽기는 PC(맥·윈도우)에서만 됩니다.';
const NO_CLIPBOARD_IMAGE =
  '클립보드에 그림이 없습니다. 화면을 갈무리해 복사한 뒤(맥 ⌘⌃⇧4 · 윈도우 Win+Shift+S) 다시 해 주세요.';

interface ClipboardImage {
  bytes: ArrayBuffer;
  extension: string;
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy.buffer;
}

/** 클립보드에 복사된 그림 파일(탐색기·파인더에서 복사한 것)의 경로 — 없으면 null */
function copiedFilePath(clipboard: any): string | null {
  try {
    if (process.platform === 'darwin') {
      const url = String(clipboard.read('public.file-url') || '').trim();
      if (url.startsWith('file://')) return decodeURIComponent(new URL(url).pathname);
    } else if (process.platform === 'win32') {
      const raw: Buffer = clipboard.readBuffer('FileNameW');
      const path = raw?.length ? raw.toString('ucs2').replace(/\0+$/, '') : '';
      if (path) return path;
    }
  } catch {
    // 없는 형식이면 그냥 넘어간다
  }
  return null;
}

/** 클립보드의 그림을 꺼낸다 — 복사한 그림 파일이 있으면 그 파일을, 아니면 그림 자체(화면 갈무리 등)를 */
async function readClipboardImage(): Promise<ClipboardImage | null> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const electron = (window as any).require?.('electron');
  const clipboard = electron?.clipboard;
  if (clipboard) {
    const filePath = copiedFilePath(clipboard);
    if (filePath) {
      const extension = (filePath.split('.').pop() || '').toLowerCase();
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const fs = (window as any).require('fs') as typeof import('fs');
      const readable = await fs.promises.stat(filePath).then(
        (stat) => stat.isFile(),
        () => false
      );
      if (readable) {
        // 그림 파일이면 그 파일을 읽고, 그림이 아닌 파일이면 「그림 없음」 — 클립보드에 함께 실린 파일 아이콘을 읽지 않는다
        if (!LOCAL_IMAGE_EXTENSIONS.includes(extension)) return null;
        return { bytes: toArrayBuffer(await fs.promises.readFile(filePath)), extension };
      }
      // 경로를 풀 수 없으면(맥의 파일 참조 주소 등) 아래에서 그림 자체를 읽어 본다
    }
    const image = clipboard.readImage();
    if (image && !image.isEmpty()) {
      return { bytes: toArrayBuffer(image.toPNG()), extension: 'png' };
    }
    return null;
  }
  // 일렉트론 클립보드를 못 쓰면 브라우저 표준으로
  const items = await navigator.clipboard.read();
  for (const item of items) {
    const type = item.types.find((candidate) => candidate.startsWith('image/'));
    if (!type) continue;
    const blob = await item.getType(type);
    return { bytes: await blob.arrayBuffer(), extension: type.split('/')[1] === 'jpeg' ? 'jpg' : 'png' };
  }
  return null;
}

/** 그림 바이트에서 글자를 읽는다. 실패·글자 없음이면 알림을 띄우고 null */
async function readText(
  settings: MarkerSettings,
  bytes: ArrayBuffer,
  extension: string,
  label: string
): Promise<string | null> {
  const status = new Notice(`${label} — 글자를 읽는 중…`, 0);
  try {
    const engine = await loadLocalEngine();
    const result = await engine.recognizeImageText(bytes, extension, (message) =>
      status.setMessage(`${label} — ${message}`)
    );
    if (!result.ok) {
      new Notice(`${label}: ${result.error}`, 8000);
      return null;
    }
    if (!result.text.trim()) {
      new Notice(`${label}: 그림에서 글자를 찾지 못했습니다.`, 6000);
      return null;
    }
    return settings.bibleLinkConvert ?? true
      ? convertBibleReferences(result.text, { frontmatter: false })
      : result.text;
  } catch (error) {
    console.error('[A4P 문서 변환] 그림 글자 읽기 오류:', error);
    new Notice(`${label}: ${error instanceof Error ? error.message : String(error)}`, 8000);
    return null;
  } finally {
    status.hide();
  }
}

/** ① 클립보드 그림의 글자를 읽어 커서 자리에 넣는다. 넣었으면 true */
export async function pasteClipboardImageText(
  settings: MarkerSettings,
  editor: Editor,
  info: MarkdownView | MarkdownFileInfo
): Promise<boolean> {
  if (!Platform.isDesktopApp) {
    new Notice(NOT_DESKTOP);
    return false;
  }
  const startedIn = info.file?.path;
  let image: ClipboardImage | null = null;
  try {
    image = await readClipboardImage();
  } catch (error) {
    console.error('[A4P 문서 변환] 클립보드 읽기 오류:', error);
  }
  if (!image) {
    new Notice(NO_CLIPBOARD_IMAGE, 8000);
    return false;
  }
  const text = await readText(settings, image.bytes, image.extension, '클립보드 그림');
  if (text === null) return false;
  if (await movedAway(info, startedIn, text)) return false;
  editor.replaceSelection(text.trim() + '\n');
  new Notice('클립보드 그림의 글자를 넣었습니다.');
  return true;
}

/**
 * 글자를 읽는 몇 초 사이에 그 탭이 다른 노트로 바뀌었으면(편집기는 그대로 재사용된다) 엉뚱한 노트에 넣지 않는다.
 * 읽은 글은 버리지 않고 클립보드에 담아 알린다. 바뀌었으면 true.
 */
async function movedAway(
  info: MarkdownView | MarkdownFileInfo,
  startedIn: string | undefined,
  text: string
): Promise<boolean> {
  if (info.file?.path === startedIn) return false;
  try {
    await navigator.clipboard.writeText(text.trim());
    new Notice('그사이 다른 노트로 바뀌어 넣지 않았습니다. 읽은 글은 클립보드에 담았으니 원하는 곳에 붙여 넣으세요.', 10000);
  } catch {
    new Notice('그사이 다른 노트로 바뀌어 읽은 글을 넣지 않았습니다. 다시 해 주세요.', 8000);
  }
  return true;
}

interface LineImage {
  /** 링크가 가리키는 곳(파일 이름 또는 경로) */
  target: string;
  /** 줄 안에서 링크가 시작·끝나는 자리 */
  from: number;
  to: number;
}

/** 한 줄 안의 그림 끼워 넣기 — ![[사진.png]] · ![[사진.png|300]] · ![설명](폴더/사진.png) */
export function findImagesInLine(line: string): LineImage[] {
  const found: LineImage[] = [];
  const pattern = /!\[\[([^\]|#\n]+)(?:[|#][^\]\n]*)?\]\]|!\[[^\]\n]*\]\(([^)\n]+)\)/g;
  for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
    // 표 안에서는 크기 구분 막대를 「\|」로 적는다 — 이름 끝에 남은 역슬래시를 뗀다
    let target = (match[1] ?? match[2] ?? '').trim().replace(/\\+$/, '');
    if (match[2] !== undefined) {
      // 마크다운 링크: <…> 로 감싼 주소·뒤에 붙은 "제목"·퍼센트 인코딩을 푼다
      target = target.replace(/^<(.*)>$/, '$1').replace(/\s+"[^"]*"$/, '');
      if (/^(https?:|data:)/i.test(target)) continue;
      try {
        target = decodeURIComponent(target);
      } catch {
        // 풀 수 없으면 적힌 그대로
      }
    }
    const extension = (target.split('.').pop() || '').toLowerCase();
    if (!LOCAL_IMAGE_EXTENSIONS.includes(extension)) continue;
    found.push({ target, from: match.index, to: match.index + match[0].length });
  }
  return found;
}

const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);

/** 커서가 놓인 줄의 그림 가운데 커서에 가장 가까운 것 */
function imageAtCursor(editor: Editor): LineImage | null {
  const cursor = editor.getCursor();
  const images = findImagesInLine(editor.getLine(cursor.line));
  if (images.length === 0) return null;
  return (
    images.find((image) => cursor.ch >= image.from && cursor.ch <= image.to) ??
    images.reduce((best, image) =>
      Math.abs(image.from - cursor.ch) < Math.abs(best.from - cursor.ch) ? image : best
    )
  );
}

/** 커서가 놓인 줄에 글자를 읽을 수 있는 그림이 있는가(메뉴를 보여 줄지 정할 때) */
export function hasImageAtCursor(editor: Editor): boolean {
  return imageAtCursor(editor) !== null;
}

/** ② 커서가 놓인 줄의 그림에서 글자를 읽어 그 줄 아래에 넣는다. 넣었으면 true */
export async function insertTextOfImageAtCursor(
  app: App,
  settings: MarkerSettings,
  editor: Editor,
  info: MarkdownView | MarkdownFileInfo
): Promise<boolean> {
  if (!Platform.isDesktopApp) {
    new Notice(NOT_DESKTOP);
    return false;
  }
  const image = imageAtCursor(editor);
  if (!image) {
    new Notice('이 줄에 그림이 없습니다. 그림이 있는 줄(![[사진.png]])에 커서를 두고 다시 해 주세요.', 8000);
    return false;
  }
  const line = editor.getCursor().line;
  const startedIn = info.file?.path;
  const file = app.metadataCache.getFirstLinkpathDest(image.target, info.file?.path ?? '');
  if (!(file instanceof TFile)) {
    new Notice(`그림 파일을 찾지 못했습니다: ${image.target}`, 8000);
    return false;
  }
  const text = await readText(settings, await app.vault.readBinary(file), file.extension.toLowerCase(), file.name);
  if (text === null) return false;
  if (await movedAway(info, startedIn, text)) return false;
  // 기다리는 사이 줄이 바뀌었을 수 있으니, 그 줄에 같은 그림이 아직 있을 때만 그 아래에 넣는다
  const current = line < editor.lineCount() ? editor.getLine(line) : '';
  if (findImagesInLine(current).some((other) => other.target === image.target)) {
    // 그림이 표 안에 있으면 표가 끊기지 않게 표가 끝난 줄 아래에 넣는다
    let below = line;
    if (isTableRow(current)) {
      while (below + 1 < editor.lineCount() && isTableRow(editor.getLine(below + 1))) below++;
    }
    editor.replaceRange(`\n\n${text.trim()}\n`, { line: below, ch: editor.getLine(below).length });
  } else {
    // 그 줄이 사라졌으면 커서 자리에 넣는다(골라 둔 글을 덮어쓰지 않는다)
    editor.replaceRange(text.trim() + '\n', editor.getCursor());
  }
  new Notice(`${file.name}의 글자를 그림 아래에 넣었습니다.`);
  return true;
}
