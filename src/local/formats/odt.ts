// 오픈 문서(.odt — 리브레오피스·한컴 등) → 마크다운. content.xml 의 제목·문단·목록·표·그림·각주를 옮긴다.
import type JSZip from 'jszip';
import { decodeText, rowsToMarkdownTable } from '../textFormats';
import type { LocalConversionResult } from '../types';
import {
  ArchiveError,
  MAX_IMAGE_ENTRY_BYTES,
  entrySize,
  openArchive,
  readEntryBytes,
  toArrayBuffer,
} from './zipUtil';

const MAX_IMAGES_TOTAL_BYTES = 200 * 1024 * 1024;
const MAX_DEPTH = 40;

interface TextStyle {
  bold: boolean;
  italic: boolean;
}

interface OdtContext {
  styles: Map<string, TextStyle>;
  /** 문단 꾸밈 이름 → 그 바탕 꾸밈 이름(제목 꾸밈을 물려받았는지 보려고) */
  parents: Map<string, string>;
  /** 번호 목록인 목록 꾸밈 이름 */
  orderedLists: Set<string>;
  pictures: Map<string, Uint8Array>;
  images: Record<string, Uint8Array>;
  imageNames: Map<string, string>;
  footnotes: string[];
  droppedImages: number;
}

const children = (node: Node): Element[] =>
  Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1);

/** 이름공간 접두어 없이 속성 값을 얻는다(text:style-name → style-name) */
function attr(el: Element, localName: string): string {
  for (const attribute of Array.from(el.attributes)) {
    if (attribute.localName === localName) return attribute.value;
  }
  return '';
}

function wrap(text: string, style: TextStyle | undefined): string {
  if (!style || !text.trim()) return text;
  const lead = text.match(/^\s*/)?.[0] ?? '';
  const tail = text.match(/\s*$/)?.[0] ?? '';
  let core = text.trim();
  if (style.bold && style.italic) core = `***${core}***`;
  else if (style.bold) core = `**${core}**`;
  else if (style.italic) core = `*${core}*`;
  return lead + core + tail;
}

/** 문단 안의 글(글자·빈칸·줄바꿈·링크·그림·각주) */
function inline(node: Node, context: OdtContext, depth = 0): string {
  if (depth > MAX_DEPTH) return '';
  let out = '';
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) {
      out += child.nodeValue ?? '';
      continue;
    }
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    switch (el.localName) {
      case 's':
        out += ' '.repeat(Math.min(Math.max(1, parseInt(attr(el, 'c') || '1', 10) || 1), 200));
        break;
      case 'tab':
        out += '\t';
        break;
      case 'line-break':
        out += '\n';
        break;
      case 'span':
        out += wrap(inline(el, context, depth + 1), context.styles.get(attr(el, 'style-name')));
        break;
      case 'a': {
        const label = inline(el, context, depth + 1);
        const href = attr(el, 'href');
        out += /^(https?:|mailto:)/i.test(href) && label.trim() ? `[${label.trim()}](${href})` : label;
        break;
      }
      case 'note': {
        const body = children(el).find((part) => part.localName === 'note-body');
        const text = body
          ? children(body)
              .map((paragraph) => inline(paragraph, context, depth + 1).trim())
              .filter(Boolean)
              .join(' ')
          : '';
        if (text) {
          context.footnotes.push(text);
          out += `[^${context.footnotes.length}]`;
        }
        break;
      }
      case 'frame': {
        const image = children(el).find((part) => part.localName === 'image');
        const href = image ? attr(image, 'href') : '';
        if (href) {
          const data = context.pictures.get(href.replace(/^\.\//, ''));
          if (data) {
            let name = context.imageNames.get(href);
            if (!name) {
              const extension = (href.match(/\.([a-z0-9]+)$/i)?.[1] ?? 'png').toLowerCase();
              name = `img-${context.imageNames.size + 1}.${extension}`;
              context.imageNames.set(href, name);
              context.images[name] = data;
            }
            out += `![${name}](${name})`;
          } else {
            context.droppedImages++;
          }
        }
        // 글상자 안의 글
        const box = children(el).find((part) => part.localName === 'text-box');
        if (box) out += children(box).map((part) => inline(part, context, depth + 1)).join(' ');
        break;
      }
      case 'annotation':
      case 'annotation-end':
      case 'tracked-changes':
      case 'bookmark':
      case 'bookmark-start':
      case 'bookmark-end':
      case 'soft-page-break':
        break;
      default:
        out += inline(el, context, depth + 1);
    }
  }
  return out;
}

function tableRows(table: Element, context: OdtContext): string[][] {
  const rows: string[][] = [];
  const visit = (node: Element) => {
    for (const child of children(node)) {
      if (child.localName === 'table-row') {
        const cells: string[] = [];
        for (const cell of children(child)) {
          if (cell.localName !== 'table-cell' && cell.localName !== 'covered-table-cell') continue;
          const text =
            cell.localName === 'covered-table-cell'
              ? ''
              : children(cell)
                  .map((part) => inline(part, context).trim())
                  .filter(Boolean)
                  .join('\n');
          const repeat = Math.min(Math.max(1, parseInt(attr(cell, 'number-columns-repeated') || '1', 10) || 1), 60);
          for (let i = 0; i < repeat; i++) cells.push(text);
        }
        rows.push(cells);
      } else if (child.localName === 'table-header-rows' || child.localName === 'table-row-group') {
        visit(child);
      }
    }
  };
  visit(table);
  // 오른쪽 끝의 빈 칸(반복 표시로 생긴 것)은 잘라 낸다
  const width = Math.max(0, ...rows.map((cells) => cells.reduce((last, value, index) => (value ? index + 1 : last), 0)));
  return rows.map((cells) => cells.slice(0, width)).filter((cells) => cells.some(Boolean));
}

/** 붙어 있는 굵은 글 조각을 하나로 잇는다 — 한글·숫자가 따로 꾸며져 `**한글****3****장**` 처럼 나오는 것을 막는다 */
function mergeEmphasis(text: string): string {
  return text.replace(/\*\*\*\*/g, '').replace(/(?<!\*)\*\*(?!\*)(\s+)(?<!\*)\*\*(?!\*)/g, '$1');
}

/** 문단 꾸밈이 제목 꾸밈(Heading 1 …, Title)이면 그 단계를, 아니면 0 */
function headingLevel(styleName: string, context: OdtContext): number {
  let name = styleName;
  for (let hop = 0; hop < 6 && name; hop++) {
    const match = name.match(/^Heading(?:_20_)?(\d+)$/i);
    if (match) return Math.min(Math.max(1, parseInt(match[1], 10)), 6);
    if (name === 'Title') return 1;
    if (name === 'Subtitle') return 2;
    name = context.parents.get(name) ?? '';
  }
  return 0;
}

/** 문서 몸통의 덩어리(제목·문단·목록·표)를 마크다운 덩어리로 */
function blocks(node: Element, context: OdtContext, listDepth = 0, depth = 0): string[] {
  if (depth > MAX_DEPTH) return [];
  const out: string[] = [];
  for (const el of children(node)) {
    switch (el.localName) {
      case 'h': {
        const level = Math.min(Math.max(1, parseInt(attr(el, 'outline-level') || '1', 10) || 1), 6);
        const text = inline(el, context).replace(/\s+/g, ' ').trim();
        if (text) out.push(`${'#'.repeat(level)} ${text}`);
        break;
      }
      case 'p': {
        const text = mergeEmphasis(inline(el, context).replace(/[ \t]+\n/g, '\n').trim());
        if (!text) break;
        const level = headingLevel(attr(el, 'style-name'), context);
        // 제목 줄은 굵게 표시를 벗긴다(제목 자체가 굵다)
        out.push(level > 0 ? `${'#'.repeat(level)} ${text.replace(/\*\*/g, '').replace(/\s*\n\s*/g, ' ')}` : text);
        break;
      }
      case 'list': {
        const ordered = context.orderedLists.has(attr(el, 'style-name'));
        const lines: string[] = [];
        let number = 0;
        for (const item of children(el)) {
          if (item.localName !== 'list-item' && item.localName !== 'list-header') continue;
          number++;
          const marker = ordered ? `${number}. ` : '- ';
          const indent = '  '.repeat(listDepth);
          let first = true;
          for (const part of children(item)) {
            if (part.localName === 'list') {
              lines.push(...blocks(wrapSingle(part), context, listDepth + 1, depth + 1));
              continue;
            }
            const text = (part.localName === 'p' || part.localName === 'h'
              ? mergeEmphasis(inline(part, context))
              : blocks(wrapSingle(part), context, listDepth + 1, depth + 1).join(' ')
            )
              .replace(/\s*\n\s*/g, ' ')
              .trim();
            if (!text) continue;
            lines.push(first ? `${indent}${marker}${text}` : `${indent}  ${text}`);
            first = false;
          }
        }
        if (lines.length > 0) out.push(lines.join('\n'));
        break;
      }
      case 'table': {
        const rows = tableRows(el, context);
        if (rows.length > 0) out.push(rowsToMarkdownTable(rows));
        break;
      }
      case 'section':
      case 'index-body':
      case 'table-of-content':
      case 'alphabetical-index':
      case 'illustration-index':
      case 'text-box':
        out.push(...blocks(el, context, listDepth, depth + 1));
        break;
      default:
        break;
    }
  }
  return out;
}

/** 요소 하나를 "자식 하나짜리 부모"처럼 다뤄 blocks() 에 넘기기 위한 껍데기 */
function wrapSingle(el: Element): Element {
  const holder = el.ownerDocument.createElement('holder');
  holder.appendChild(el.cloneNode(true));
  return holder;
}

function elementsNamed(root: Document | Element, localName: string): Element[] {
  return Array.from(root.getElementsByTagName('*')).filter((el) => el.localName === localName);
}

export async function convertOdt(
  buffer: ArrayBuffer,
  options: { withImages: boolean }
): Promise<LocalConversionResult> {
  const fail = (error: string): LocalConversionResult => ({ success: false, error, notes: [] });
  let zip: JSZip;
  try {
    zip = await openArchive(buffer);
  } catch (error) {
    return fail(error instanceof ArchiveError ? error.message : '문서 파일을 열지 못했습니다.');
  }

  const manifestBytes = await readEntryBytes(zip, 'META-INF/manifest.xml');
  if (manifestBytes && decodeText(toArrayBuffer(manifestBytes)).text.includes('encryption-data')) {
    return fail('암호가 걸린 문서입니다. 원래 프로그램에서 암호를 풀고 다시 저장한 뒤 변환해 주세요.');
  }

  const contentBytes = await readEntryBytes(zip, 'content.xml');
  if (!contentBytes) return fail('문서의 본문을 찾지 못했습니다(손상된 ODT).');
  const doc = new DOMParser().parseFromString(decodeText(toArrayBuffer(contentBytes)).text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) return fail('문서의 본문을 읽지 못했습니다(손상된 ODT).');

  const body = elementsNamed(doc, 'text').find((el) => el.parentElement?.localName === 'body');
  if (!body) return fail('글 문서(ODT)가 아닙니다. 표 계산·발표 문서는 엑셀·파워포인트 형식으로 저장해 변환해 주세요.');

  const context: OdtContext = {
    styles: new Map(),
    parents: new Map(),
    orderedLists: new Set(),
    pictures: new Map(),
    images: {},
    imageNames: new Map(),
    footnotes: [],
    droppedImages: 0,
  };
  for (const style of elementsNamed(doc, 'style')) {
    const name = attr(style, 'name');
    if (!name) continue;
    const parent = attr(style, 'parent-style-name');
    if (parent) context.parents.set(name, parent);
    const props = children(style).find((part) => part.localName === 'text-properties');
    if (!props) continue;
    // 한글에는 서양 글자와 다른 속성(…-asian)이 쓰인다 — 둘 중 하나라도 굵으면 굵은 글
    const bold = attr(props, 'font-weight') === 'bold' || attr(props, 'font-weight-asian') === 'bold';
    const italic = attr(props, 'font-style') === 'italic' || attr(props, 'font-style-asian') === 'italic';
    if (bold || italic) context.styles.set(name, { bold, italic });
  }
  for (const list of elementsNamed(doc, 'list-style')) {
    const first = children(list)[0];
    if (first?.localName === 'list-level-style-number') context.orderedLists.add(attr(list, 'name'));
  }

  const notes: string[] = [];
  if (options.withImages) {
    let total = 0;
    let skipped = 0;
    for (const [name, file] of Object.entries(zip.files)) {
      if (file.dir || !/^Pictures\//i.test(name)) continue;
      const size = entrySize(file);
      if (size > MAX_IMAGE_ENTRY_BYTES || total + size > MAX_IMAGES_TOTAL_BYTES) {
        skipped++;
        continue;
      }
      total += size;
      context.pictures.set(name, await file.async('uint8array'));
    }
    if (skipped > 0) notes.push(`너무 큰 그림 ${skipped}개는 넣지 않았습니다.`);
  }

  const parts = blocks(body, context);
  if (context.footnotes.length > 0) {
    parts.push(context.footnotes.map((text, index) => `[^${index + 1}]: ${text}`).join('\n'));
  }
  const markdown = parts.join('\n\n').trim();
  if (!markdown) return fail('문서에서 글을 찾지 못했습니다.');
  if (options.withImages && context.droppedImages > 0) {
    notes.push(`그림 ${context.droppedImages}개는 문서 안에서 찾지 못해 넣지 못했습니다.`);
  }
  return {
    success: true,
    markdown: markdown + '\n',
    images: options.withImages ? context.images : {},
    metadata: { filetype: 'odt', processor: 'a4p-odt' },
    notes,
  };
}
