// 옛 파워포인트(.ppt, 97-2003) → .pptx 바이트. 변환 자체는 이음오피스의 ppt2pptx(Apache-2.0)를 쓰고,
// 그 변환기가 옮기지 않는 「발표자 노트」는 여기서 따로 읽어 슬라이드 순서대로 돌려준다(A4P 작성).
import { openPptContainer } from '../vendor/ieumoffice/ppt2pptx/container';
import { LegacyPptError } from '../vendor/ieumoffice/ppt2pptx/errors';
import { convertPptToPptx } from '../vendor/ieumoffice/ppt2pptx/index';
import { buildPersistChain } from '../vendor/ieumoffice/ppt2pptx/ppt';
import {
  PPT_TYPES,
  decodeTextBytes,
  decodeTextChars,
  isRecordContainer,
  payloadOf,
  walkRecordsLenient,
  type PptRecord,
} from '../vendor/ieumoffice/ppt2pptx/records';

/** NotesAtom — 노트가 어느 슬라이드의 것인지(slideIdRef)를 담는다. 이식 코드의 상수표에는 없다 */
const NOTES_ATOM = 0x03f1;
/** TextHeaderAtom 의 글 종류: 2 = 노트 본문 */
const TEXT_KIND_NOTES = 2;
const MAX_DEPTH = 32;

export interface LegacyPptResult {
  pptx: ArrayBuffer;
  slideCount: number;
  /** 슬라이드 순서대로의 발표자 노트(없으면 빈 문자열). 읽지 못했으면 빈 배열 */
  notes: string[];
  warnings: string[];
}

export async function convertLegacyPpt(bytes: ArrayBuffer): Promise<LegacyPptResult> {
  const input = new Uint8Array(bytes);
  const converted = await convertPptToPptx(input);
  let notes: string[] = [];
  try {
    notes = readSpeakerNotes(input);
  } catch (error) {
    // 노트는 덤이다 — 못 읽어도 슬라이드 변환은 그대로 낸다
    console.warn('[A4P 문서 변환] 옛 파워포인트의 발표자 노트를 읽지 못했습니다:', error);
  }
  const out = converted.bytes;
  return {
    pptx: out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer,
    slideCount: converted.slideCount,
    notes,
    warnings: converted.warnings,
  };
}

/** 스트림의 한 위치에 있는 기록 하나 */
function recordAt(stream: Uint8Array, offset: number): PptRecord | null {
  if (offset < 0 || offset + 8 > stream.length) return null;
  for (const record of walkRecordsLenient(stream, offset, stream.length)) return record;
  return null;
}

function children(stream: Uint8Array, record: PptRecord): Generator<PptRecord> {
  return walkRecordsLenient(stream, record.offset, record.offset + record.length);
}

function uint32(stream: Uint8Array, record: PptRecord, at: number): number {
  const payload = payloadOf(stream, record);
  return new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(at, true);
}

/** 노트 쪽 안의 글상자 가운데 "노트 본문"만 모은다 */
function collectNotesText(stream: Uint8Array, record: PptRecord, depth: number, out: string[]): void {
  if (depth > MAX_DEPTH) return;
  for (const inner of children(stream, record)) {
    if (inner.type === PPT_TYPES.escherClientTextbox) {
      let kind = -1;
      let text = '';
      for (const atom of children(stream, inner)) {
        if (atom.type === PPT_TYPES.textHeaderAtom && atom.length >= 4) {
          kind = uint32(stream, atom, 0);
        } else if (atom.type === PPT_TYPES.textCharsAtom) {
          text = decodeTextChars(payloadOf(stream, atom));
        } else if (atom.type === PPT_TYPES.textBytesAtom) {
          text = decodeTextBytes(payloadOf(stream, atom));
        }
      }
      if (kind === TEXT_KIND_NOTES && text.trim()) out.push(text);
      continue;
    }
    if (isRecordContainer(inner)) collectNotesText(stream, inner, depth + 1, out);
  }
}

/**
 * 발표자 노트를 슬라이드 순서대로 읽는다.
 * - 문서 통(DocumentContainer)의 슬라이드 목록(SlideListWithText instance 0)에서 슬라이드 id 순서를 얻고
 * - 저장 기록(persist directory)이 가리키는 노트 통(NotesContainer)마다 "어느 슬라이드의 노트인지"와 본문을 읽는다.
 */
export function readSpeakerNotes(bytes: Uint8Array): string[] {
  const { document, currentUser } = openPptContainer(bytes);
  const { directory, docPersistId } = buildPersistChain(document, currentUser);
  if (directory.size === 0 || docPersistId === null) return [];

  const docOffset = directory.get(docPersistId);
  const doc = docOffset === undefined ? null : recordAt(document, docOffset);
  if (!doc || doc.type !== PPT_TYPES.documentContainer) return [];

  const slideIds: number[] = [];
  for (const list of children(document, doc)) {
    if (list.type !== PPT_TYPES.slideListWithText || list.instance !== 0) continue;
    for (const inner of children(document, list)) {
      if (inner.type === PPT_TYPES.slidePersistAtom && inner.length >= 16) {
        slideIds.push(uint32(document, inner, 12));
      }
    }
  }
  if (slideIds.length === 0) return [];

  const notesBySlide = new Map<number, string>();
  for (const offset of directory.values()) {
    const record = recordAt(document, offset);
    if (!record || record.type !== PPT_TYPES.notesContainer) continue;
    let slideId: number | null = null;
    for (const inner of children(document, record)) {
      if (inner.type === NOTES_ATOM && inner.length >= 4) {
        slideId = uint32(document, inner, 0);
        break;
      }
    }
    if (slideId === null) continue;
    const parts: string[] = [];
    collectNotesText(document, record, 0, parts);
    if (parts.length > 0) notesBySlide.set(slideId, parts.join('\n').trim());
  }
  if (notesBySlide.size === 0) return [];
  return slideIds.map((id) => notesBySlide.get(id) ?? '');
}

/** 변환기의 오류 코드를 사용자에게 보일 한국어 문장으로 */
export function describeLegacyPptError(error: unknown): string {
  if (error instanceof LegacyPptError) {
    switch (error.code) {
      case 'encrypted':
        return '암호가 걸린 파워포인트입니다. 파워포인트에서 암호를 풀고 다시 저장한 뒤 변환해 주세요.';
      case 'not_cfb':
      case 'missing_stream':
      case 'unsupported_version':
        return '파워포인트 97-2003(.ppt) 파일이 아니거나 너무 오래된 형식입니다. 파워포인트에서 .pptx 로 다시 저장한 뒤 변환해 주세요.';
      case 'limits_exceeded':
        return '파워포인트 파일이 너무 커서 변환할 수 없습니다. 파워포인트에서 .pptx 로 다시 저장한 뒤 변환해 주세요.';
      default:
        return '파워포인트 파일이 손상되어 읽지 못했습니다. 파워포인트에서 열어 .pptx 로 다시 저장한 뒤 변환해 주세요.';
    }
  }
  return error instanceof Error ? error.message : String(error);
}
