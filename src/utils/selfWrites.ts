import { normalizePath } from 'obsidian';

/**
 * 이 플러그인이 직접 만든 파일(추출 그림·함께 넣은 원본) 표시.
 * 감시 폴더가 이 파일들을 "새로 들어온 파일"로 보고 다시 변환하면 무한 루프·중복 과금이 나므로,
 * 만들기 직전에 경로를 적어 두고 감시 폴더는 적힌 경로를 건너뛴다.
 */
const KEEP_MS = 10 * 60 * 1000;
const marked = new Map<string, number>();

function sweep(now: number) {
  for (const [path, at] of marked) {
    if (now - at > KEEP_MS) marked.delete(path);
  }
}

export function markSelfWrite(path: string): void {
  const now = Date.now();
  if (marked.size > 500) sweep(now);
  marked.set(normalizePath(path), now);
}

export function isSelfWrite(path: string): boolean {
  const at = marked.get(normalizePath(path));
  if (at === undefined) return false;
  if (Date.now() - at > KEEP_MS) {
    marked.delete(normalizePath(path));
    return false;
  }
  return true;
}
