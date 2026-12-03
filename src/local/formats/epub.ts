// 전자책(.epub) → 마크다운. 책의 차례(spine) 순서대로 각 장(XHTML)을 읽어 한 노트로 잇는다.
import type JSZip from 'jszip';
import { decodeText, newHtmlContext, xhtmlStringToMarkdown } from '../textFormats';
import type { LocalConversionResult } from '../types';
import {
  ArchiveError,
  MAX_IMAGE_ENTRY_BYTES,
  entrySize,
  openArchive,
  readEntryBytes,
  resolveArchivePath,
  toArrayBuffer,
} from './zipUtil';

/** 그림을 모두 합쳐 이만큼까지만 꺼낸다 */
const MAX_IMAGES_TOTAL_BYTES = 200 * 1024 * 1024;

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
};

function parseXml(text: string): Document | null {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  return doc.getElementsByTagName('parsererror').length > 0 ? null : doc;
}

/** 이름공간 접두어와 상관없이 꼬리표 이름으로 찾는다 */
function elementsNamed(root: Document | Element, localName: string): Element[] {
  return Array.from(root.getElementsByTagName('*')).filter((el) => el.localName === localName);
}

async function readText(zip: JSZip, path: string): Promise<string | null> {
  const bytes = await readEntryBytes(zip, path);
  return bytes ? decodeText(toArrayBuffer(bytes)).text : null;
}

/** 글꼴 숨기기(책 글꼴 보호)만 있는 것은 괜찮다 — 본문이 암호화돼 있으면 DRM 이다 */
async function isDrmProtected(zip: JSZip): Promise<boolean> {
  const text = await readText(zip, 'META-INF/encryption.xml');
  if (!text) return false;
  const doc = parseXml(text);
  if (!doc) return true;
  const fontObfuscation = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'];
  return elementsNamed(doc, 'EncryptionMethod').some(
    (method) => !fontObfuscation.includes(method.getAttribute('Algorithm') || '')
  );
}

export async function convertEpub(
  buffer: ArrayBuffer,
  options: { withImages: boolean; onStatus?: (message: string) => void }
): Promise<LocalConversionResult> {
  const notes: string[] = [];
  const fail = (error: string): LocalConversionResult => ({ success: false, error, notes: [] });
  let zip: JSZip;
  try {
    zip = await openArchive(buffer);
  } catch (error) {
    return fail(error instanceof ArchiveError ? error.message : '전자책 파일을 열지 못했습니다.');
  }

  if (await isDrmProtected(zip)) {
    return fail('보안(DRM)이 걸린 전자책이라 변환할 수 없습니다. 서점 앱에서만 읽을 수 있는 책입니다.');
  }

  // 책의 목록 파일(OPF) 찾기
  const container = await readText(zip, 'META-INF/container.xml');
  const containerDoc = container ? parseXml(container) : null;
  const opfPath =
    (containerDoc && elementsNamed(containerDoc, 'rootfile')[0]?.getAttribute('full-path')) ||
    Object.keys(zip.files).find((name) => name.toLowerCase().endsWith('.opf'));
  const opfText = opfPath ? await readText(zip, opfPath) : null;
  const opf = opfText ? parseXml(opfText) : null;
  if (!opfPath || !opf) return fail('전자책의 목록 파일을 읽지 못했습니다(손상된 EPUB).');

  const items = new Map<string, { path: string; type: string }>();
  for (const item of elementsNamed(opf, 'item')) {
    const id = item.getAttribute('id');
    const href = item.getAttribute('href');
    if (!id || !href) continue;
    items.set(id, {
      path: resolveArchivePath(opfPath, href),
      type: (item.getAttribute('media-type') || '').toLowerCase(),
    });
  }
  const chapters = elementsNamed(opf, 'itemref')
    .map((ref) => items.get(ref.getAttribute('idref') || ''))
    .filter((item): item is { path: string; type: string } => !!item)
    .filter((item) => /x?html/.test(item.type) || /\.x?html?$/i.test(item.path));
  if (chapters.length === 0) return fail('전자책에서 본문을 찾지 못했습니다.');

  // 그림은 미리 읽어 둔다(장 안에서 바로 찾아 쓸 수 있게)
  const pictures = new Map<string, { data: Uint8Array; extension: string }>();
  if (options.withImages) {
    let total = 0;
    let skipped = 0;
    for (const item of items.values()) {
      const extension = IMAGE_EXTENSIONS[item.type] || (item.path.match(/\.(png|jpe?g|gif|webp|svg|bmp)$/i)?.[1] ?? '').toLowerCase().replace('jpeg', 'jpg');
      if (!extension || !(item.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(item.path))) continue;
      const file = zip.file(item.path);
      if (!file) continue;
      const size = entrySize(file);
      if (size > MAX_IMAGE_ENTRY_BYTES || total + size > MAX_IMAGES_TOTAL_BYTES) {
        skipped++;
        continue;
      }
      total += size;
      pictures.set(item.path, { data: await file.async('uint8array'), extension });
    }
    if (skipped > 0) notes.push(`너무 큰 그림 ${skipped}개는 넣지 않았습니다.`);
  }

  let currentChapter = '';
  const context = newHtmlContext(
    options.withImages
      ? (src) => pictures.get(resolveArchivePath(currentChapter, src)) ?? null
      : undefined
  );

  const parts: string[] = [];
  let unread = 0;
  for (const [index, chapter] of chapters.entries()) {
    options.onStatus?.(`전자책을 읽는 중… (${index + 1}/${chapters.length})`);
    const text = await readText(zip, chapter.path);
    if (text === null) {
      unread++;
      continue;
    }
    currentChapter = chapter.path;
    const markdown = xhtmlStringToMarkdown(text, context);
    if (markdown) parts.push(markdown);
    // 긴 책에서도 화면이 멈춰 보이지 않게 가끔 차례를 넘긴다
    if (index % 20 === 19) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  if (unread > 0) notes.push(`본문 ${unread}개 장은 읽지 못했습니다.`);
  if (parts.length === 0) return fail('전자책에서 글을 찾지 못했습니다.');
  if (options.withImages && context.droppedImages > 0) {
    notes.push(`그림 ${context.droppedImages}개는 책 안에서 찾지 못해 넣지 못했습니다.`);
  }

  const title = elementsNamed(opf, 'title')[0]?.textContent?.trim() || '';
  const author = elementsNamed(opf, 'creator')[0]?.textContent?.trim() || '';
  return {
    success: true,
    markdown: parts.join('\n\n') + '\n',
    images: options.withImages ? context.images : {},
    metadata: { filetype: 'epub', processor: 'a4p-epub', title, author, chapter_count: chapters.length },
    notes: [...notes, ...context.notes],
  };
}
