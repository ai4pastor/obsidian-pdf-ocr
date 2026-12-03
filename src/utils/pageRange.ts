/** PDF 일부 쪽만 변환할 때 쓰는 쪽 범위 */
export interface PageRange {
  /** 고른 쪽 번호(1부터, 작은 것부터, 겹침 없음) */
  pages: number[];
  /** 사람이 읽는 꼴 — "10-35", "1-3,5" (노트 이름·알림에 쓴다) */
  label: string;
}

export type PageRangeParse =
  | { ok: true; range: PageRange | null }
  | { ok: false; error: string };

const RANGE_PATTERN = /^\s*\d+(\s*-\s*\d+)?(\s*,\s*\d+(\s*-\s*\d+)?)*\s*$/;
/** 한 번에 고를 수 있는 쪽 수 — 잘못 넣은 큰 숫자(예: 1-99999999)로 멈추지 않게 */
const MAX_PAGES = 20000;

/** 쪽 번호 목록을 "1-3,5" 꼴로 줄여 쓴다 */
export function formatPageList(pages: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < pages.length; ) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    parts.push(i === j ? `${pages[i]}` : `${pages[i]}-${pages[j]}`);
    i = j + 1;
  }
  return parts.join(',');
}

/**
 * "1-3, 5" 같은 입력을 쪽 번호 목록으로 푼다. 빈 입력은 전체(range: null).
 * 물결표(~)·긴 줄표(–)로 쓴 범위와 한글 「쪽」도 받아 준다.
 */
export function parsePageRange(input: string): PageRangeParse {
  const text = (input || '')
    .replace(/[~–—〜]/g, '-')
    .replace(/[，、]/g, ',')
    .replace(/쪽|페이지|p\.?/gi, '')
    .trim();
  if (!text) return { ok: true, range: null };
  if (!RANGE_PATTERN.test(text)) {
    return { ok: false, error: '쪽 범위는 「1-3, 5, 10-12」처럼 숫자와 쉼표·줄표로 적어 주세요.' };
  }
  const picked = new Set<number>();
  for (const piece of text.split(',')) {
    const [fromText, toText] = piece.split('-').map((part) => part.trim());
    const from = Number(fromText);
    const to = toText === undefined ? from : Number(toText);
    if (from < 1 || to < 1) return { ok: false, error: '쪽 번호는 1부터 시작합니다.' };
    if (from > to) {
      return { ok: false, error: `「${from}-${to}」은 앞 숫자가 더 큽니다. 작은 쪽부터 적어 주세요.` };
    }
    if (to - from >= MAX_PAGES || picked.size + (to - from + 1) > MAX_PAGES) {
      return { ok: false, error: `한 번에 ${MAX_PAGES.toLocaleString()}쪽까지만 고를 수 있습니다.` };
    }
    for (let page = from; page <= to; page++) picked.add(page);
  }
  const pages = [...picked].sort((a, b) => a - b);
  return { ok: true, range: { pages, label: formatPageList(pages) } };
}
