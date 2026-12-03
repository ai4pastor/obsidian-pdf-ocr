// 글자 파일(txt·csv·tsv·html) 변환 — 가벼운 모듈(무거운 엔진·Node 내장 모듈을 쓰지 않는다).
import { htmlToMarkdown } from 'obsidian';
import type { LocalConversionResult } from './types';

export const TEXT_EXTENSIONS = ['txt', 'csv', 'tsv', 'html', 'htm'];

/** 표 하나에 넣는 행 수 상한 — 너무 큰 표는 노트가 열리지 않는다 */
const MAX_TABLE_ROWS = 10000;

// ── 글자 인코딩 ─────────────────────────────────────────────────

export interface DecodedText {
  text: string;
  encoding: string;
  /** 인코딩을 확신하지 못해 글자가 깨졌을 수 있음 */
  lossy: boolean;
}

function tryDecoder(label: string): TextDecoder | null {
  try {
    return new TextDecoder(label);
  } catch {
    return null;
  }
}

function replacementRatio(text: string): number {
  if (!text.length) return 0;
  let bad = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 0xfffd) bad++;
  return bad / text.length;
}

/** BOM 없는 UTF-16 추정 — 영문·숫자가 섞인 글이면 한쪽 자리에 0 이 몰린다 */
function guessUtf16(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const length = Math.min(bytes.length, 4096) & ~1;
  if (length < 16) return null;
  let evenZero = 0;
  let oddZero = 0;
  for (let i = 0; i < length; i += 2) {
    if (bytes[i] === 0) evenZero++;
    if (bytes[i + 1] === 0) oddZero++;
  }
  const pairs = length / 2;
  if (oddZero / pairs > 0.3 && evenZero / pairs < 0.05) return 'utf-16le';
  if (evenZero / pairs > 0.3 && oddZero / pairs < 0.05) return 'utf-16be';
  return null;
}

/**
 * 글자 파일을 읽는다. 순서: BOM → (HTML 이면) 문서에 적힌 charset → UTF-16 추정 → UTF-8 → 옛 한글(EUC-KR·CP949).
 * 옛 한글 프로그램·관공서 사이트가 내보낸 파일은 대개 EUC-KR 이다.
 */
export function decodeText(buffer: ArrayBuffer, declaredCharset?: string): DecodedText {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8', lossy: false };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le', lossy: false };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be', lossy: false };
  }

  const utf16 = guessUtf16(bytes);
  if (utf16) {
    return { text: new TextDecoder(utf16).decode(bytes), encoding: utf16, lossy: false };
  }

  // UTF-8 로 빈틈없이 읽히면 UTF-8 (문서에 다른 charset 이 적혀 있어도 실제 바이트를 믿는다)
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text, encoding: 'utf-8', lossy: false };
  } catch {
    // 아래에서 다른 인코딩을 시도
  }

  const candidates = [declaredCharset, 'euc-kr'].filter((label): label is string => !!label);
  for (const label of candidates) {
    const decoder = tryDecoder(label);
    if (!decoder) continue;
    const text = decoder.decode(bytes);
    if (replacementRatio(text) < 0.005) {
      return { text, encoding: decoder.encoding, lossy: false };
    }
  }
  return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8', lossy: true };
}

/** HTML 머리에 적힌 charset (없으면 undefined) */
function declaredHtmlCharset(buffer: ArrayBuffer): string | undefined {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4096));
  let head = '';
  for (let i = 0; i < bytes.length; i++) head += String.fromCharCode(bytes[i]);
  const match = head.match(/charset\s*=\s*["']?\s*([\w.:-]+)/i);
  return match ? match[1].toLowerCase() : undefined;
}

const LOSSY_NOTE = '글자 인코딩을 알아내지 못해 일부 글자가 깨졌을 수 있습니다.';

// ── 표(csv·tsv) ────────────────────────────────────────────────

/** 따옴표 밖에서 가장 많이 나오는 구분 글자를 고른다 */
function detectDelimiter(text: string): string {
  const sample = text.slice(0, 20000);
  const counts: Record<string, number> = { ',': 0, '\t': 0, ';': 0, '|': 0 };
  let inQuotes = false;
  let lines = 0;
  for (let i = 0; i < sample.length && lines < 20; i++) {
    const ch = sample[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      if (ch === '\n') lines++;
      else if (ch in counts) counts[ch]++;
    }
  }
  let best = ',';
  for (const key of Object.keys(counts)) {
    if (counts[key] > counts[best]) best = key;
  }
  return best;
}

/** 따옴표("…")·따옴표 안의 줄바꿈·겹따옴표("")를 지키는 구분자 파서 */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let i = 0;
  const pushCell = () => {
    row.push(cell);
    cell = '';
  };
  const pushRow = () => {
    pushCell();
    rows.push(row);
    row = [];
  };
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
      } else {
        cell += ch;
      }
      i++;
      continue;
    }
    if (ch === '"' && cell === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushCell();
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      pushRow();
    } else if (ch === '\n') {
      pushRow();
    } else {
      cell += ch;
    }
    i++;
  }
  if (cell !== '' || row.length > 0) pushRow();
  // 빈 줄은 뺀다
  return rows.filter((cells) => cells.some((value) => value.trim() !== ''));
}

function escapeCell(value: string): string {
  return value
    .replace(/\r\n?|\n/g, '<br>')
    .replace(/\|/g, '\\|')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 2차원 배열 → 마크다운 표 (첫 행이 제목 줄) */
export function rowsToMarkdownTable(rows: string[][]): string {
  if (rows.length === 0) return '';
  const width = Math.max(...rows.map((cells) => cells.length));
  if (width === 0) return '';
  const line = (cells: string[]) => {
    const padded = [...cells];
    while (padded.length < width) padded.push('');
    return '| ' + padded.map((value) => escapeCell(value) || ' ').join(' | ') + ' |';
  };
  const out = [line(rows[0]), '| ' + new Array(width).fill('---').join(' | ') + ' |'];
  for (let r = 1; r < rows.length; r++) out.push(line(rows[r]));
  return out.join('\n');
}

function limitRows(rows: string[][], notes: string[]): string[][] {
  if (rows.length <= MAX_TABLE_ROWS + 1) return rows;
  notes.push(
    `표가 너무 커서 앞 ${MAX_TABLE_ROWS.toLocaleString()}행만 넣었습니다(전체 ${(rows.length - 1).toLocaleString()}행).`
  );
  return rows.slice(0, MAX_TABLE_ROWS + 1);
}

function convertDelimited(buffer: ArrayBuffer, extension: string): LocalConversionResult {
  const notes: string[] = [];
  const decoded = decodeText(buffer);
  if (decoded.lossy) notes.push(LOSSY_NOTE);
  const delimiter = extension === 'tsv' ? '\t' : detectDelimiter(decoded.text);
  const rows = limitRows(parseDelimited(decoded.text, delimiter), notes);
  if (rows.length === 0) {
    return { success: false, error: '표에 내용이 없습니다.', notes };
  }
  return {
    success: true,
    markdown: rowsToMarkdownTable(rows) + '\n',
    images: {},
    metadata: { filetype: extension, processor: `a4p-text (${decoded.encoding})` },
    notes,
  };
}

// ── 글(txt) ────────────────────────────────────────────────────

function convertPlainText(buffer: ArrayBuffer): LocalConversionResult {
  const notes: string[] = [];
  const decoded = decodeText(buffer);
  if (decoded.lossy) notes.push(LOSSY_NOTE);
  const markdown = decoded.text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  if (!markdown.trim()) {
    return { success: false, error: '빈 파일입니다.', notes };
  }
  return {
    success: true,
    markdown: markdown.endsWith('\n') ? markdown : markdown + '\n',
    images: {},
    metadata: { filetype: 'txt', processor: `a4p-text (${decoded.encoding})` },
    notes,
  };
}

// ── 웹 문서(html) ──────────────────────────────────────────────

export const IMAGE_EXTENSION_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
};

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** 합친 칸(rowspan·colspan)을 풀어 격자로 만든다 — 합쳐진 자리에는 같은 글을 반복하지 않고 비워 둔다 */
function tableToRows(table: HTMLTableElement): string[][] {
  const grid: string[][] = [];
  const taken: boolean[][] = [];
  const trs = Array.from(table.querySelectorAll('tr')).filter((tr) => tr.closest('table') === table);
  trs.forEach((tr, r) => {
    grid[r] = grid[r] ?? [];
    taken[r] = taken[r] ?? [];
    let c = 0;
    const cells = Array.from(tr.children).filter((el) => el.tagName === 'TD' || el.tagName === 'TH');
    for (const cell of cells) {
      while (taken[r][c]) c++;
      const rowSpan = Math.min(Math.max(1, parseInt(cell.getAttribute('rowspan') || '1', 10) || 1), 500);
      const colSpan = Math.min(Math.max(1, parseInt(cell.getAttribute('colspan') || '1', 10) || 1), 200);
      cell.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
      const text = (cell.textContent || '').replace(/[ \t ]+/g, ' ').trim();
      for (let dr = 0; dr < rowSpan; dr++) {
        grid[r + dr] = grid[r + dr] ?? [];
        taken[r + dr] = taken[r + dr] ?? [];
        for (let dc = 0; dc < colSpan; dc++) {
          taken[r + dr][c + dc] = true;
          grid[r + dr][c + dc] = dr === 0 && dc === 0 ? text : '';
        }
      }
      c += colSpan;
    }
  });
  const width = Math.max(0, ...grid.map((cells) => cells.length));
  return grid
    .map((cells) => {
      const filled: string[] = [];
      for (let i = 0; i < width; i++) filled.push(cells[i] ?? '');
      return filled;
    })
    .filter((cells) => cells.some((value) => value !== ''));
}

/** 여러 HTML 조각(전자책의 장들)을 한 노트로 모을 때 함께 쓰는 상태 */
export interface HtmlContext {
  images: Record<string, Uint8Array>;
  notes: string[];
  /** 지금까지 꺼낸 그림 수(파일 이름 번호) */
  imageIndex: number;
  /** 넣지 못한 그림 수 */
  droppedImages: number;
  /** 문서가 가리키는 그림(상대 경로)을 찾아 주는 함수 — 전자책처럼 그림이 같은 묶음 안에 있을 때 */
  resolveImage?: (src: string) => { data: Uint8Array; extension: string } | null;
}

export function newHtmlContext(resolveImage?: HtmlContext['resolveImage']): HtmlContext {
  return { images: {}, notes: [], imageIndex: 0, droppedImages: 0, resolveImage };
}

/**
 * HTML 글 → 마크다운.
 * - 브라우저의 DOMParser 로 읽는다(스크립트는 실행되지 않고 그림도 내려받지 않는다).
 * - 자료 표(안에 다른 표가 없는 표)는 합친 칸을 풀어 마크다운 표로 직접 만든다.
 * - 문서 안에 든 그림(data:)이나 resolveImage 가 찾아 준 그림은 파일로 꺼내고, 나머지 컴퓨터 경로 그림은 뺀다.
 * - 웹 주소가 아닌 링크(다른 장·파일 안 위치)는 눌러도 갈 곳이 없으므로 글만 남긴다.
 */
export function htmlStringToMarkdown(html: string, context: HtmlContext): string {
  return htmlDocumentToMarkdown(new DOMParser().parseFromString(html, 'text/html'), context);
}

/**
 * XHTML(전자책의 장) → 마크다운. XHTML 은 `<title/>`·`<a id="x"/>` 처럼 닫는 꼬리표 없이 끝나는 요소가 흔해서
 * HTML 로 읽으면 그 뒤 본문이 통째로 삼켜진다. 먼저 XML 로 엄격하게 읽어 HTML 문서로 옮기고, XML 로 못 읽으면 HTML 로 읽는다.
 */
export function xhtmlStringToMarkdown(xhtml: string, context: HtmlContext): string {
  try {
    const xml = new DOMParser().parseFromString(xhtml, 'application/xhtml+xml');
    const body = xml.getElementsByTagName('body')[0];
    if (body && xml.getElementsByTagName('parsererror').length === 0) {
      const doc = document.implementation.createHTMLDocument('');
      for (const child of Array.from(body.childNodes)) {
        doc.body.appendChild(doc.importNode(child, true));
      }
      return htmlDocumentToMarkdown(doc, context);
    }
  } catch {
    // 아래에서 HTML 로 읽는다
  }
  return htmlStringToMarkdown(xhtml, context);
}

function htmlDocumentToMarkdown(doc: Document, context: HtmlContext): string {
  doc
    .querySelectorAll('script, style, noscript, iframe, object, embed, link, meta, template, title')
    .forEach((el) => el.remove());

  // 그림
  doc.querySelectorAll('img, image').forEach((img) => {
    const src = (
      img.getAttribute('src') ||
      img.getAttribute('xlink:href') ||
      img.getAttribute('href') ||
      ''
    ).trim();
    const store = (data: Uint8Array, extension: string) => {
      context.imageIndex++;
      const filename = `img-${context.imageIndex}.${extension}`;
      context.images[filename] = data;
      const replacement = doc.createElement('img');
      replacement.setAttribute('src', filename);
      replacement.setAttribute('alt', filename);
      // svg 안의 <image> 는 통째로 그림 하나로 바꾼다
      const host = img.tagName.toLowerCase() === 'image' ? img.closest('svg') ?? img : img;
      host.replaceWith(replacement);
    };
    const data = src.match(/^data:([\w/+.-]+);base64,(.+)$/is);
    if (data) {
      const ext = IMAGE_EXTENSION_BY_MIME[data[1].toLowerCase()];
      if (ext) {
        try {
          store(base64ToBytes(data[2]), ext);
          return;
        } catch {
          // 아래에서 뺀다
        }
      }
    } else if (/^https?:\/\//i.test(src)) {
      return; // 웹 그림은 주소 그대로 둔다
    } else if (src && context.resolveImage) {
      const found = context.resolveImage(src);
      if (found) {
        store(found.data, found.extension);
        return;
      }
    }
    context.droppedImages++;
    img.remove();
  });

  // 갈 곳 없는 링크는 글만 남긴다
  doc.querySelectorAll('a').forEach((link) => {
    const href = (link.getAttribute('href') || '').trim();
    if (/^(https?:|mailto:)/i.test(href)) return;
    const span = doc.createElement('span');
    while (link.firstChild) span.appendChild(link.firstChild);
    link.replaceWith(span);
  });

  // 자료 표 → 자리표시 글로 바꿔 두었다가 뒤에 마크다운 표로 되돌린다
  const tables: string[] = [];
  const dataTables = Array.from(doc.querySelectorAll('table')).filter(
    (table) => !table.querySelector('table')
  );
  for (const table of dataTables) {
    const rows = limitRows(tableToRows(table as HTMLTableElement), context.notes);
    if (rows.length === 0) {
      table.remove();
      continue;
    }
    const token = `A4PTABLEPLACEHOLDER${tables.length}END`;
    tables.push(rowsToMarkdownTable(rows));
    const holder = doc.createElement('p');
    holder.textContent = token;
    table.replaceWith(holder);
  }

  // 남은 표는 배치용 표(안에 표를 품은 표) — 칸을 차례로 풀어 놓는다(그대로 두면 안쪽 표가 깨진다)
  for (let guard = 0; guard < 1000; guard++) {
    const layoutTable = doc.querySelector('table');
    if (!layoutTable) break;
    const wrapper = doc.createElement('div');
    const cells = Array.from(layoutTable.querySelectorAll('td, th')).filter(
      (cell) => cell.closest('table') === layoutTable
    );
    for (const cell of cells) {
      const block = doc.createElement('div');
      while (cell.firstChild) block.appendChild(cell.firstChild);
      wrapper.appendChild(block);
    }
    layoutTable.replaceWith(wrapper);
  }

  let markdown = doc.body ? htmlToMarkdown(doc.body) : '';
  tables.forEach((tableMarkdown, index) => {
    markdown = markdown.replace(`A4PTABLEPLACEHOLDER${index}END`, () => `\n${tableMarkdown}\n`);
  });
  return markdown.replace(/\n{3,}/g, '\n\n').trim();
}

/** 웹 문서 파일(.html) 하나 → 마크다운 */
export function convertHtml(buffer: ArrayBuffer, extensionLabel = 'html'): LocalConversionResult {
  const decoded = decodeText(buffer, declaredHtmlCharset(buffer));
  const context = newHtmlContext();
  if (decoded.lossy) context.notes.push(LOSSY_NOTE);
  const markdown = htmlStringToMarkdown(decoded.text, context);
  if (context.droppedImages > 0) {
    context.notes.push(`그림 ${context.droppedImages}개는 파일 안에 들어 있지 않아 넣지 못했습니다.`);
  }
  if (!markdown) {
    return { success: false, error: '문서에서 글을 찾지 못했습니다.', notes: context.notes };
  }
  return {
    success: true,
    markdown: markdown + '\n',
    images: context.images,
    metadata: { filetype: extensionLabel, processor: `a4p-html (${decoded.encoding})` },
    notes: context.notes,
  };
}

// ── 진입점 ─────────────────────────────────────────────────────

export function convertTextFormat(buffer: ArrayBuffer, extension: string): LocalConversionResult {
  switch (extension) {
    case 'csv':
    case 'tsv':
      return convertDelimited(buffer, extension);
    case 'html':
    case 'htm':
      return convertHtml(buffer);
    default:
      return convertPlainText(buffer);
  }
}
