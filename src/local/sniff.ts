/**
 * 파일 앞부분 바이트로 실제 형식을 알아본다(가벼운 모듈 — 무거운 엔진을 불러오지 않는다).
 * 확장자와 실제 내용이 다른 파일이 흔하다: 관공서·학교가 내려 주는 "HTML로 된 .xls",
 * 이름만 바꾼 .doc(실은 .docx), 암호가 걸린 오피스 문서 등.
 */
export type SniffKind =
  | 'pdf'
  | 'zip'
  | 'ole2'
  | 'html'
  | 'rtf'
  | 'png'
  | 'jpeg'
  | 'gif'
  | 'webp'
  | 'bmp'
  | 'avif'
  | 'tiff'
  | 'heic'
  | 'unknown';

const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'];

function ascii(bytes: Uint8Array, from: number, length: number): string {
  let out = '';
  const end = Math.min(bytes.length, from + length);
  for (let i = from; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((value, i) => bytes[offset + i] === value);
}

/** 앞부분 글자(8비트·16비트 모두)를 대충 읽어 HTML 인지 본다 */
function looksLikeHtml(bytes: Uint8Array): boolean {
  let head: string;
  if (startsWith(bytes, [0xff, 0xfe])) {
    head = new TextDecoder('utf-16le').decode(bytes.subarray(0, 8192));
  } else if (startsWith(bytes, [0xfe, 0xff])) {
    head = new TextDecoder('utf-16be').decode(bytes.subarray(0, 8192));
  } else {
    head = ascii(bytes, 0, 4096);
  }
  head = head.replace(/^﻿/, '').replace(/^ï»¿/, '').trimStart().toLowerCase();
  if (!head.startsWith('<')) return false;
  if (head.includes('<hwpml')) return false; // 한글 HML 은 XML 이지 HTML 이 아니다
  return /<!doctype\s+html|<html[\s>]|<table[\s>]|<head[\s>]|<body[\s>]|<meta\s/.test(head);
}

export function sniff(buffer: ArrayBuffer): SniffKind {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 8192));
  if (bytes.length < 4) return 'unknown';

  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) {
    return 'zip';
  }
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'ole2';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return 'png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (ascii(bytes, 0, 4) === 'GIF8') return 'gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'webp';
  if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) {
    return 'tiff';
  }
  if (ascii(bytes, 4, 4) === 'ftyp') {
    const brands = ascii(bytes, 8, 24);
    if (brands.startsWith('avif') || brands.startsWith('avis')) return 'avif';
    if (HEIC_BRANDS.some((brand) => brands.includes(brand))) return 'heic';
  }
  // BMP: 'BM' + 예약 칸(6~9번째 바이트)이 0
  if (bytes[0] === 0x42 && bytes[1] === 0x4d && bytes.length > 26 && startsWith(bytes, [0, 0, 0, 0], 6)) {
    return 'bmp';
  }
  if (ascii(bytes, 0, 5) === '{\\rtf') return 'rtf';
  // PDF 는 머리말 앞에 군더더기가 붙은 파일도 있다
  if (ascii(bytes, 0, 1024).includes('%PDF-')) return 'pdf';
  if (looksLikeHtml(bytes)) return 'html';
  return 'unknown';
}

/** 옛 오피스 통(OLE2) 안의 스트림 이름은 UTF-16LE 로 적혀 있다 — 그 이름이 들어 있는지 찾는다 */
export function containsUtf16Name(buffer: ArrayBuffer, name: string): boolean {
  const bytes = new Uint8Array(buffer);
  const pattern = new Uint8Array(name.length * 2);
  for (let i = 0; i < name.length; i++) {
    pattern[i * 2] = name.charCodeAt(i) & 0xff;
    pattern[i * 2 + 1] = name.charCodeAt(i) >> 8;
  }
  const first = pattern[0];
  const last = bytes.length - pattern.length;
  outer: for (let i = 0; i <= last; i++) {
    if (bytes[i] !== first) continue;
    for (let j = 1; j < pattern.length; j++) {
      if (bytes[i + j] !== pattern[j]) continue outer;
    }
    return true;
  }
  return false;
}

export type OleContent = 'encrypted' | 'doc' | 'ppt' | 'other';

/** OLE2 파일이 무엇인지 — 암호 걸린 새 오피스 문서 / 옛 워드 / 옛 파워포인트 */
export function inspectOle(buffer: ArrayBuffer): OleContent {
  if (containsUtf16Name(buffer, 'EncryptedPackage')) return 'encrypted';
  if (containsUtf16Name(buffer, 'WordDocument')) return 'doc';
  if (containsUtf16Name(buffer, 'PowerPoint Document')) return 'ppt';
  return 'other';
}
