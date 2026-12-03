// 서식 있는 글(.rtf) → 마크다운. 글과 표만 살린다(굵게·글꼴 같은 꾸밈은 옮기지 않는다).
// 한글 RTF 는 글자를 \'b0\'a1 같은 바이트(CP949)나 䐃2 같은 유니코드 번호로 적는다 — 둘 다 읽는다.
import { rowsToMarkdownTable } from '../textFormats';
import type { LocalConversionResult } from '../types';

/** 글꼴표의 \fcharsetN → 코드 페이지 */
const CHARSET_CODEPAGE: Record<number, number> = {
  0: 1252, 2: 1252, 77: 10000, 128: 932, 129: 949, 130: 1361, 134: 936, 136: 950,
  161: 1253, 162: 1254, 163: 1258, 177: 1255, 178: 1256, 186: 1257, 204: 1251, 222: 874, 238: 1250,
};

const CODEPAGE_LABEL: Record<number, string> = {
  949: 'euc-kr', 1361: 'euc-kr', 932: 'shift_jis', 936: 'gbk', 950: 'big5', 874: 'windows-874',
  1250: 'windows-1250', 1251: 'windows-1251', 1252: 'windows-1252', 1253: 'windows-1253',
  1254: 'windows-1254', 1255: 'windows-1255', 1256: 'windows-1256', 1257: 'windows-1257',
  1258: 'windows-1258', 10000: 'macintosh', 65001: 'utf-8',
};

/** 통째로 건너뛰는 묶음(본문 글이 아닌 것) */
const SKIPPED_DESTINATIONS = new Set([
  'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'headerl', 'headerr', 'headerf',
  'footer', 'footerl', 'footerr', 'footerf', 'footnote', 'fldinst', 'themedata', 'colorschememapping',
  'latentstyles', 'datastore', 'generator', 'listtable', 'listoverridetable', 'rsidtbl', 'xmlnstbl',
  'mmathPr', 'pgdsctbl', 'bkmkstart', 'bkmkend', 'nonshppict', 'sp', 'revtbl', 'filetbl', 'expandedcolortbl',
  'annotation', 'atnid', 'atnauthor', 'atndate', 'private', 'comment', 'operator', 'author', 'title',
]);

const SYMBOLS: Record<string, string> = {
  emdash: '—', endash: '–', bullet: '•', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”',
  emspace: ' ', enspace: ' ', qmspace: ' ', tab: '\t', line: '\n',
};

interface GroupState {
  skip: boolean;
  font: number | null;
  uc: number;
  inFontTable: boolean;
}

function decoderFor(codepage: number): TextDecoder {
  try {
    return new TextDecoder(CODEPAGE_LABEL[codepage] ?? 'windows-1252');
  } catch {
    return new TextDecoder('windows-1252');
  }
}

export function rtfToMarkdown(buffer: ArrayBuffer): { markdown: string; tables: number } {
  const bytes = new Uint8Array(buffer);
  const fonts = new Map<number, number>();
  let defaultCodepage = 1252;

  const stack: GroupState[] = [];
  let state: GroupState = { skip: false, font: null, uc: 1, inFontTable: false };

  const blocks: string[] = [];
  let text = '';
  let rowCells: string[] = [];
  let tableRows: string[][] = [];
  let tables = 0;

  let pending: number[] = [];
  let pendingCodepage = 0;
  let skipFallback = 0; // \uN 뒤에 따라오는 대체 글자 수

  const flushBytes = () => {
    if (pending.length === 0) return;
    text += decoderFor(pendingCodepage).decode(new Uint8Array(pending));
    pending = [];
  };
  const currentCodepage = () => (state.font !== null && fonts.get(state.font)) || defaultCodepage;
  const addByte = (value: number) => {
    if (state.skip || state.inFontTable) return;
    if (skipFallback > 0) {
      skipFallback--;
      return;
    }
    const codepage = currentCodepage();
    if (pending.length > 0 && codepage !== pendingCodepage) flushBytes();
    pendingCodepage = codepage;
    pending.push(value);
  };
  const addText = (value: string) => {
    if (state.skip || state.inFontTable) return;
    if (skipFallback > 0) {
      skipFallback--;
      return;
    }
    flushBytes();
    text += value;
  };
  const flushTable = () => {
    if (tableRows.length === 0) return;
    blocks.push(rowsToMarkdownTable(tableRows));
    tableRows = [];
    tables++;
  };
  const endParagraph = () => {
    flushBytes();
    const paragraph = text.replace(/[ \t]+\n/g, '\n').trim();
    text = '';
    if (!paragraph) return;
    flushTable(); // 표 밖의 글이 나오면 그동안 모은 표를 먼저 낸다
    blocks.push(paragraph);
  };

  let fontBeingDefined: number | null = null;
  let i = 0;
  const length = bytes.length;
  while (i < length) {
    const ch = bytes[i];
    if (ch === 0x7b /* { */) {
      flushBytes();
      stack.push(state);
      state = { ...state };
      i++;
      continue;
    }
    if (ch === 0x7d /* } */) {
      flushBytes();
      state = stack.pop() ?? { skip: false, font: null, uc: 1, inFontTable: false };
      i++;
      continue;
    }
    if (ch === 0x5c /* \ */) {
      const next = bytes[i + 1];
      if (next === undefined) break;
      // \'hh — 바이트 하나
      if (next === 0x27) {
        const value = parseInt(String.fromCharCode(bytes[i + 2] ?? 0x30, bytes[i + 3] ?? 0x30), 16);
        if (!Number.isNaN(value)) addByte(value);
        i += 4;
        continue;
      }
      // 글자 하나짜리 제어 기호
      if (!((next >= 0x61 && next <= 0x7a) || (next >= 0x41 && next <= 0x5a))) {
        if (next === 0x5c || next === 0x7b || next === 0x7d) addText(String.fromCharCode(next));
        else if (next === 0x7e) addText(' ');
        else if (next === 0x5f) addText('-');
        else if (next === 0x2a) state.skip = true; // \* — 모르는 묶음은 건너뛴다
        else if (next === 0x0a || next === 0x0d) endParagraph(); // 줄 끝의 \ 는 문단 끝
        i += 2;
        continue;
      }
      // 제어 낱말 + 숫자
      let j = i + 1;
      while (j < length && ((bytes[j] >= 0x61 && bytes[j] <= 0x7a) || (bytes[j] >= 0x41 && bytes[j] <= 0x5a))) j++;
      let word = '';
      for (let k = i + 1; k < j; k++) word += String.fromCharCode(bytes[k]);
      let numberText = '';
      if (bytes[j] === 0x2d || (bytes[j] >= 0x30 && bytes[j] <= 0x39)) {
        const start = j;
        if (bytes[j] === 0x2d) j++;
        while (j < length && bytes[j] >= 0x30 && bytes[j] <= 0x39) j++;
        for (let k = start; k < j; k++) numberText += String.fromCharCode(bytes[k]);
      }
      if (bytes[j] === 0x20) j++; // 제어 낱말 뒤의 빈칸 하나는 구분자
      const value = numberText ? parseInt(numberText, 10) : null;
      i = j;

      if (word === 'bin' && value !== null && value > 0) {
        i += value; // 날것 바이트 건너뛰기
        continue;
      }
      if (word === 'fonttbl') {
        state.inFontTable = true;
        continue;
      }
      if (state.inFontTable) {
        if (word === 'f' && value !== null) fontBeingDefined = value;
        else if (word === 'fcharset' && value !== null && fontBeingDefined !== null) {
          const codepage = CHARSET_CODEPAGE[value];
          if (codepage) fonts.set(fontBeingDefined, codepage);
        } else if (word === 'cpg' && value !== null && fontBeingDefined !== null) {
          fonts.set(fontBeingDefined, value);
        }
        continue;
      }
      if (SKIPPED_DESTINATIONS.has(word)) {
        state.skip = true;
        continue;
      }
      if (word === 'ansicpg' && value !== null) {
        defaultCodepage = value;
        continue;
      }
      if (state.skip) continue;

      if (word === 'u' && value !== null) {
        flushBytes();
        const code = value < 0 ? value + 65536 : value;
        text += String.fromCharCode(code);
        skipFallback = state.uc;
        continue;
      }
      if (word === 'uc' && value !== null) {
        state.uc = Math.max(0, value);
        continue;
      }
      if (word === 'f' && value !== null) {
        flushBytes();
        state.font = value;
        continue;
      }
      if (word === 'par' || word === 'sect' || word === 'page') {
        endParagraph();
        continue;
      }
      if (word === 'cell') {
        flushBytes();
        rowCells.push(text.trim());
        text = '';
        continue;
      }
      if (word === 'row') {
        flushBytes();
        if (rowCells.length > 0) tableRows.push(rowCells);
        rowCells = [];
        text = '';
        continue;
      }
      if (word in SYMBOLS) {
        addText(SYMBOLS[word]);
        continue;
      }
      continue;
    }
    // 줄바꿈 글자 자체는 뜻이 없다(문단 끝은 \par)
    if (ch === 0x0a || ch === 0x0d) {
      i++;
      continue;
    }
    if (ch >= 0x80) addByte(ch);
    else addText(String.fromCharCode(ch));
    i++;
  }
  endParagraph();
  if (rowCells.length > 0) tableRows.push(rowCells);
  flushTable();

  return { markdown: blocks.join('\n\n'), tables };
}

export function convertRtf(buffer: ArrayBuffer): LocalConversionResult {
  let result: { markdown: string; tables: number };
  try {
    result = rtfToMarkdown(buffer);
  } catch (error) {
    console.error('[A4P 문서 변환] RTF 읽기 오류:', error);
    return { success: false, error: 'RTF 파일을 읽지 못했습니다(손상된 파일).', notes: [] };
  }
  if (!result.markdown.trim()) {
    return { success: false, error: '문서에서 글을 찾지 못했습니다.', notes: [] };
  }
  return {
    success: true,
    markdown: result.markdown + '\n',
    images: {},
    metadata: { filetype: 'rtf', processor: 'a4p-rtf' },
    notes: ['RTF는 글과 표만 가져옵니다(굵게·글꼴 같은 꾸밈과 그림은 빠집니다).'],
  };
}
