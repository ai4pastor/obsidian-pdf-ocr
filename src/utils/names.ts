/** 노트 이름 길이 상한 — 윈도우 경로 길이 제한과 동기화 도구를 생각해 넉넉히 줄인다 */
const MAX_NAME_LENGTH = 120;

/**
 * 컴퓨터에서 가져온 파일 이름을 옵시디언 노트 이름으로 쓸 수 있게 다듬는다.
 * - 맥 Finder 의 한글 이름은 자모가 풀린 꼴(NFD)이라 그대로 두면 링크·검색이 어긋난다 → NFC 로 맞춘다
 * - 옵시디언·윈도우가 받지 않는 글자(\ / : * ? " < > |)와 링크를 깨는 글자(# ^ [ ])는 빈칸으로
 */
export function sanitizeNoteName(raw: string): string {
  let name = raw.normalize('NFC');
  name = name.replace(/[\\/:*?"<>|#^[\]]/g, ' ');
  // 제어 문자·줄바꿈·눈에 안 보이는 공백
  name = name.replace(/[\u0000-\u001f\u007f ​ ﻿]/g, ' ');
  name = name.replace(/\s+/g, ' ').trim();
  // 맨 앞의 점(숨김 파일)·맨 끝의 점과 빈칸(윈도우가 받지 않음)
  name = name.replace(/^\.+/, '').replace(/[. ]+$/, '').trim();
  if (name.length > MAX_NAME_LENGTH) name = name.slice(0, MAX_NAME_LENGTH).trim();
  return name || '가져온 문서';
}

/** "강의안.v2.pdf" → { basename: "강의안.v2", extension: "pdf" } (확장자는 소문자) */
export function splitFileName(name: string): { basename: string; extension: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return { basename: name, extension: '' };
  return { basename: name.slice(0, dot), extension: name.slice(dot + 1).toLowerCase() };
}

/** 사람이 읽는 크기 표시 */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/** 볼트 폴더 경로 다듬기 — 앞뒤 빗금 제거, 맨 위면 '' */
export function cleanFolderPath(raw: string): string {
  return (raw || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}
