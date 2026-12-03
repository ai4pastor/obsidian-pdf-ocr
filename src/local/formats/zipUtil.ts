// 압축 묶음(epub·odt) 공통 도우미 — 압축 폭탄·경로 처리
import JSZip from 'jszip';

/** 묶음 하나에 든 항목 수·풀린 크기 상한 */
const MAX_ENTRIES = 5000;
const MAX_TOTAL_BYTES = 400 * 1024 * 1024;
/** 글 파일 하나의 풀린 크기 상한 */
export const MAX_TEXT_ENTRY_BYTES = 30 * 1024 * 1024;
/** 그림 하나의 풀린 크기 상한 */
export const MAX_IMAGE_ENTRY_BYTES = 30 * 1024 * 1024;

export class ArchiveError extends Error {}

/** 항목의 풀린 크기(압축 머리에 적힌 값) — 알 수 없으면 0 */
export function entrySize(file: JSZip.JSZipObject): number {
  const data = (file as unknown as { _data?: { uncompressedSize?: number } })._data;
  return typeof data?.uncompressedSize === 'number' ? data.uncompressedSize : 0;
}

/** 묶음을 열고, 항목 수와 풀린 크기 합계가 상한을 넘으면 거절한다 */
export async function openArchive(bytes: ArrayBuffer): Promise<JSZip> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new ArchiveError('파일이 손상되었거나 끝까지 저장되지 않았습니다.');
  }
  const files = Object.values(zip.files);
  if (files.length > MAX_ENTRIES) {
    throw new ArchiveError('안에 든 파일이 너무 많아 안전을 위해 변환하지 않았습니다.');
  }
  let total = 0;
  for (const file of files) total += entrySize(file);
  if (total > MAX_TOTAL_BYTES) {
    throw new ArchiveError('압축이 비정상적으로 큰 파일이라 안전을 위해 변환하지 않았습니다.');
  }
  return zip;
}

/** 묶음 안 글 파일 읽기 — 없거나 너무 크면 null */
export async function readEntryBytes(
  zip: JSZip,
  path: string,
  maxBytes = MAX_TEXT_ENTRY_BYTES
): Promise<Uint8Array | null> {
  const file = zip.file(path);
  if (!file || entrySize(file) > maxBytes) return null;
  return file.async('uint8array');
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** 묶음 안 경로 계산 — baseFile 이 있는 폴더를 기준으로 href 를 풀고, '..' 과 위치 표시(#…)·질의(?…)를 정리한다 */
export function resolveArchivePath(baseFile: string, href: string): string {
  let target = href.split('#')[0].split('?')[0];
  try {
    target = decodeURIComponent(target);
  } catch {
    // 그대로 쓴다
  }
  const parts = target.startsWith('/') ? [] : baseFile.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

/** 묶음 맨 앞 `mimetype` 항목의 내용(epub·odt·hwpx 가 자기 형식을 적어 두는 곳) — 없으면 '' */
export function archiveMimetype(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 512));
  if (bytes.length < 40 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 3 || bytes[3] !== 4) return '';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const method = view.getUint16(8, true);
  const size = view.getUint32(18, true);
  const nameLength = view.getUint16(26, true);
  const extraLength = view.getUint16(28, true);
  let name = '';
  for (let i = 0; i < nameLength && 30 + i < bytes.length; i++) name += String.fromCharCode(bytes[30 + i]);
  if (name !== 'mimetype' || method !== 0) return '';
  const start = 30 + nameLength + extraLength;
  let value = '';
  for (let i = 0; i < size && start + i < bytes.length; i++) value += String.fromCharCode(bytes[start + i]);
  return value.trim().toLowerCase();
}
