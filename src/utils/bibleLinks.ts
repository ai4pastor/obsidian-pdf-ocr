// 본문 안의 성경 구절을 [[창1_1]] 꼴 위키링크로 바꾼다 — LLM 없이(오프라인·무료·늘 같은 결과).
//
// 알아보는 꼴
//  - 「창세기 1장 1절」 「창 1장 1-3절」 「창 1장 1절~3절」 「시편 23편 1절」 「요한복음 3장 16절부터 18절까지」
//  - 「창 1:1」 「고전 13:4-7」 「요 3:16, 18」 「롬 3:23; 6:23」 「창 1:1-2:3」(장을 넘는 범위는 처음·끝 절만)
//  - 「고전6_12」 「고전6_19-20」 — 옵시디언에서 PDF로 내보내며 대괄호가 빠진 링크 이름
//
// 건드리지 않는 곳: 노트 맨 위 속성 칸, 코드, 이미 있는 링크([[…]]·[글](주소))·웹 주소·HTML 꼬리표.
// 없는 장(예: 야고보서는 5장까지)·0절·시각처럼 보이는 것(「수 19:00」)은 바꾸지 않는다.

/** [전체 이름, 표준 약자, 장 수, 다른 표기들] */
const BOOKS: Array<[string, string, number, string[]]> = [
  // 구약
  ['창세기', '창', 50, []],
  ['출애굽기', '출', 40, ['출애굽']],
  ['레위기', '레', 27, []],
  ['민수기', '민', 36, []],
  ['신명기', '신', 34, []],
  ['여호수아', '수', 24, ['여호수아서', '여호수아기']],
  ['사사기', '삿', 21, []],
  ['룻기', '룻', 4, []],
  ['사무엘상', '삼상', 31, ['사무엘 상', '사무엘기상', '사무엘기 상']],
  ['사무엘하', '삼하', 24, ['사무엘 하', '사무엘기하', '사무엘기 하']],
  ['열왕기상', '왕상', 22, ['열왕기 상']],
  ['열왕기하', '왕하', 25, ['열왕기 하']],
  ['역대상', '대상', 29, ['역대 상', '역대기상', '역대기 상', '역대지상', '역대지 상']],
  ['역대하', '대하', 36, ['역대 하', '역대기하', '역대기 하', '역대지하', '역대지 하']],
  ['에스라', '스', 10, ['에스라기', '에스라서']],
  ['느헤미야', '느', 13, ['느헤미야기', '느헤미야서']],
  ['에스더', '에', 10, ['에스더기', '에스더서']],
  ['욥기', '욥', 42, []],
  ['시편', '시', 150, []],
  ['잠언', '잠', 31, []],
  ['전도서', '전', 12, []],
  ['아가', '아', 8, ['아가서']],
  ['이사야', '사', 66, ['이사야서']],
  ['예레미야', '렘', 52, ['예레미야서']],
  ['예레미야애가', '애', 5, ['예레미야 애가', '애가']],
  ['에스겔', '겔', 48, ['에스겔서']],
  ['다니엘', '단', 12, ['다니엘서']],
  ['호세아', '호', 14, ['호세아서']],
  ['요엘', '욜', 3, ['요엘서']],
  ['아모스', '암', 9, ['아모스서']],
  ['오바댜', '옵', 1, ['오바댜서']],
  ['요나', '욘', 4, ['요나서']],
  ['미가', '미', 7, ['미가서']],
  ['나훔', '나', 3, ['나훔서']],
  ['하박국', '합', 3, ['하박국서']],
  ['스바냐', '습', 3, ['스바냐서']],
  ['학개', '학', 2, ['학개서']],
  ['스가랴', '슥', 14, ['스가랴서']],
  ['말라기', '말', 4, ['말라기서']],
  // 신약
  ['마태복음', '마', 28, ['마태']],
  ['마가복음', '막', 16, ['마가']],
  ['누가복음', '눅', 24, ['누가']],
  ['요한복음', '요', 21, ['요한']],
  ['사도행전', '행', 28, []],
  ['로마서', '롬', 16, []],
  ['고린도전서', '고전', 16, ['고린도 전서']],
  ['고린도후서', '고후', 13, ['고린도 후서']],
  ['갈라디아서', '갈', 6, ['갈라디아']],
  ['에베소서', '엡', 6, ['에베소']],
  ['빌립보서', '빌', 4, ['빌립보']],
  ['골로새서', '골', 4, ['골로새']],
  ['데살로니가전서', '살전', 5, ['데살로니가 전서']],
  ['데살로니가후서', '살후', 3, ['데살로니가 후서']],
  ['디모데전서', '딤전', 6, ['디모데 전서']],
  ['디모데후서', '딤후', 4, ['디모데 후서']],
  ['디도서', '딛', 3, ['디도']],
  ['빌레몬서', '몬', 1, ['빌레몬']],
  ['히브리서', '히', 13, []],
  ['야고보서', '약', 5, ['야고보']],
  ['베드로전서', '벧전', 5, ['베드로 전서']],
  ['베드로후서', '벧후', 3, ['베드로 후서']],
  ['요한일서', '요일', 5, ['요한 일서', '요한1서', '요한 1서']],
  ['요한이서', '요이', 1, ['요한 이서', '요한2서', '요한 2서']],
  ['요한삼서', '요삼', 1, ['요한 삼서', '요한3서', '요한 3서']],
  ['유다서', '유', 1, ['유다']],
  ['요한계시록', '계', 22, ['요한 계시록', '계시록']],
];

/** 성경에서 한 장의 절 수가 가장 많은 곳(시편 119편) */
const MAX_VERSE = 176;

// 매칭 가능한 모든 표기 → 표준 약자 / 약자 → 장 수
const FORM_TO_ABBR = new Map<string, string>();
const CHAPTERS = new Map<string, number>();
for (const [full, abbr, chapters, others] of BOOKS) {
  for (const form of [full, abbr, ...others]) FORM_TO_ABBR.set(form, abbr);
  CHAPTERS.set(abbr, chapters);
}

/** 같은 줄 안의 빈칸(0개 이상) — 줄을 넘어가며 읽으면 다음 줄의 글머리표·번호를 범위·절로 잘못 읽는다 */
const SP = '[^\\S\\r\\n]*';

// 긴 것 우선 매칭 (고린도전서 > 고전 > 고; 요한복음 > 요한 > 요). 표기 속 빈칸은 여러 칸이어도 받는다
const BOOK_ALT = Array.from(FORM_TO_ABBR.keys())
  .sort((a, b) => b.length - a.length)
  .map((form) => form.replace(/ /g, SP))
  .join('|');

/** 범위 부호 — kordoc 은 물결을 「\~」로 내보내므로 역슬래시가 붙은 것도 받는다 */
const DASH = '(?:\\\\?~|[-–—−∼～])';
const COLON = '[:：]';

/**
 * 구절의 머리 — 책 이름 + 장 + 첫 절. 세 가지 꼴 가운데 하나:
 *  ① 3장 16(절) / 23편 1(절)   ② 3:16   ③ 3_16
 * 앞에 한글·영문·숫자·대괄호·밑줄이 붙어 있으면 책 이름으로 보지 않는다(「하나님은 요」의 요 ✓ / 「필요 3:1」의 요 ✗).
 */
const HEAD = new RegExp(
  `(?<![가-힣A-Za-z\\d\\[])(${BOOK_ALT})${SP}(\\d{1,3})(?:${SP}(?:장|편)${SP}(\\d{1,3})|${SP}${COLON}${SP}(\\d{1,3})|_(\\d{1,3}))(?!\\d)`,
  'g'
);

type Style = 'jang' | 'colon' | 'key';

/** 붙여 읽는 자리(sticky)에서만 맞는 정규식 */
const sticky = (source: string) => new RegExp(source, 'y');

// ① 「장·절」 꼴의 꼬리
const JANG_RANGE = sticky(`(?:${SP}절)?${SP}(?:${DASH}|부터|에서)${SP}(\\d{1,3})${SP}절(?:${SP}까지)?`);
const JANG_END = sticky(`${SP}절`);
const JANG_MORE = sticky(`(${SP}(?:[,，、]|과|와|및|그리고)${SP})(\\d{1,3})(?=${SP}(?:절|${DASH}${SP}\\d))`);
// ② 「3:16」 꼴의 꼬리 — 범위 끝에 「장·편」이 붙으면(「1:31-2장 3절」) 절이 아니다
const COLON_RANGE = sticky(`${SP}${DASH}${SP}(\\d{1,3})(?:${SP}${COLON}${SP}(\\d{1,3}))?(?!\\d|${SP}[장편])`);
const COLON_MORE_VERSE = sticky(`(${SP}[,，、]${SP})(\\d{1,3})(?!\\d|${SP}${COLON})`);
const COLON_MORE_CHAPTER = sticky(`(${SP}[,，、;；]${SP})(\\d{1,3})${SP}${COLON}${SP}(\\d{1,3})(?!\\d|${SP}${COLON})`);
/**
 * 쉼표 뒤에 이어 읽은 숫자가 절이 아닌 경우 — 바로 뒤에 이런 것이 오면 그 숫자는 절로 보지 않는다.
 * 「요 3:16, 2000년 전」 「, 3명이」 「, 5-10분 묵상」 「, 12/24」 「, 12. 24.」 「, 1 Cor 13」 「, 3 번째」
 */
const NOT_A_VERSE = sticky(
  `[A-Za-z_%/]|\\.${SP}\\d|,\\d{3}(?!\\d)|(?!절)[가-힣]|[^\\S\\r\\n]+[A-Za-z]|` +
    `${SP}(?:번째|가지|개월|주간|시간|퍼센트|년대|세기|(?:명|개|년|월|일|시|분|초|번|회|세|살|원|쪽|장|편|권|주|차|대)(?![가-힣]))`
);
/** 쉼표 뒤의 「11:30」이 구절이 아니라 시각인 경우 — 「요 3:16, 11:30 예배」 */
const LOOKS_LIKE_TIME = sticky(
  `${SP}(?:예배|기도회|기도|모임|집회|시작|출발|도착|마감|부터|까지|${DASH}${SP}\\d{1,2}${COLON}\\d{2})`
);
// ③ 「고전6_12」 꼴의 꼬리 — 뒤에 글자·밑줄·파일 확장자가 이어지면 링크 이름이 아니다
const KEY_RANGE = sticky(`-(\\d{1,3})(?!\\d)`);
const KEY_END = sticky(`(?![\\w가-힣]|\\.[A-Za-z0-9])`);
/** 「고전6_12」 꼴 앞에 이런 글자가 붙어 있으면 파일 이름·경로·태그의 일부다 */
const KEY_BAD_BEFORE = /[_/#^\\]/;

function matchAt(regex: RegExp, text: string, position: number): RegExpExecArray | null {
  regex.lastIndex = position;
  return regex.exec(text);
}

const link = (abbr: string, chapter: number, verse: number) => `[[${abbr}${chapter}_${verse}]]`;

function validVerse(verse: number): boolean {
  return verse >= 1 && verse <= MAX_VERSE;
}

/**
 * 범위의 끝 절. 「17-8」(=17-18) 「12-5」(=12-15)처럼 끝을 줄여 쓴 것은 앞 숫자의 끝자리를 바꿔 읽는다.
 * 범위가 될 수 없으면 null
 */
function rangeEnd(from: number, toText: string): number | null {
  const to = parseInt(toText, 10);
  if (to > from) return validVerse(to) ? to : null;
  // 「16-16」은 한 절로 읽는다
  if (to === from) return from;
  const fromText = String(from);
  if (toText.length >= fromText.length) return null;
  const expanded = parseInt(fromText.slice(0, fromText.length - toText.length) + toText, 10);
  return expanded > from && validVerse(expanded) ? expanded : null;
}

/** 한 장 안의 절 범위 → 절마다 링크(빈칸으로 이음). toText 는 범위 끝을 적은 글자(없으면 한 절). 범위가 이상하면 null */
function verseLinks(abbr: string, chapter: number, from: number, toText: string | null): string | null {
  if (!validVerse(from)) return null;
  if (toText === null) return link(abbr, chapter, from);
  const to = rangeEnd(from, toText);
  if (to === null) return null;
  const links: string[] = [];
  for (let verse = from; verse <= to; verse++) links.push(link(abbr, chapter, verse));
  return links.join(' ');
}

/**
 * 머리(책·장·첫 절) 뒤를 읽어 가며 링크를 만든다. 바꿀 것이 없으면 null.
 * 돌려주는 end 는 바꾼 글이 끝나는 자리.
 */
function convertReference(
  text: string,
  head: RegExpExecArray
): { end: number; replacement: string } | null {
  const abbr = FORM_TO_ABBR.get(head[1].replace(/\s+/g, ' ')) ?? FORM_TO_ABBR.get(head[1].replace(/\s+/g, ''));
  if (!abbr) return null;
  const style: Style = head[3] !== undefined ? 'jang' : head[4] !== undefined ? 'colon' : 'key';
  const firstVerse = head[3] ?? head[4] ?? head[5];
  const maxChapter = CHAPTERS.get(abbr) ?? 0;
  const validChapter = (chapter: number) => chapter >= 1 && chapter <= maxChapter;

  let chapter = parseInt(head[2], 10);
  let verse = parseInt(firstVerse, 10);
  if (!validChapter(chapter) || !validVerse(verse)) return null;
  let position = head.index + head[0].length;
  let out = '';

  if (style === 'key') {
    // 앞에 밑줄·빗금·# 이 붙은 것은 파일 이름·경로·태그의 일부
    if (head.index > 0 && KEY_BAD_BEFORE.test(text[head.index - 1])) return null;
    const range = matchAt(KEY_RANGE, text, position);
    let to: string | null = null;
    let end = position;
    if (range && rangeEnd(verse, range[1]) !== null) {
      to = range[1];
      end = position + range[0].length;
    }
    // 뒤에 글자·밑줄이 이어지면(파일 이름의 일부 등) 링크 이름으로 보지 않는다
    if (!matchAt(KEY_END, text, end)) return null;
    const links = verseLinks(abbr, chapter, verse, to);
    return links ? { end, replacement: links } : null;
  }

  if (style === 'jang') {
    // 첫 묶음: 「16절」 「16-18절」 「16절~18절」 「16절부터 18절까지」 — 끝에 「절」이 있어야 구절로 본다
    const readUnit = (from: number): { text: string; end: number } | null => {
      const range = matchAt(JANG_RANGE, text, position);
      if (range) {
        const links = verseLinks(abbr, chapter, from, range[1]);
        if (links) return { text: links, end: position + range[0].length };
      }
      const single = matchAt(JANG_END, text, position);
      if (!single) return null;
      const links = verseLinks(abbr, chapter, from, null);
      return links ? { text: links, end: position + single[0].length } : null;
    };
    const first = readUnit(verse);
    if (!first) return null;
    out = first.text;
    position = first.end;
    // 이어지는 절: 「, 5절」 「과 7절」 — 잇는 말은 그대로 둔다
    for (;;) {
      const more = matchAt(JANG_MORE, text, position);
      if (!more) break;
      const saved = position;
      position += more[0].length;
      const unit = readUnit(parseInt(more[2], 10));
      if (!unit) {
        position = saved;
        break;
      }
      out += more[1] + unit.text;
      position = unit.end;
    }
    return { end: position, replacement: out };
  }

  // style === 'colon'
  /** 지금 자리의 범위(-18 · -2:3)를 읽어 한 묶음의 링크를 만든다 */
  const readColonUnit = (from: number): string | null => {
    const range = matchAt(COLON_RANGE, text, position);
    if (range) {
      if (range[2] !== undefined) {
        // 장을 넘는 범위(1:1-2:3) — 절 수를 알 수 없어 처음과 끝 절만 잇는다
        const endChapter = parseInt(range[1], 10);
        const endVerse = parseInt(range[2], 10);
        if (validChapter(endChapter) && endChapter > chapter && validVerse(endVerse) && validVerse(from)) {
          const start = link(abbr, chapter, from);
          position += range[0].length;
          chapter = endChapter;
          return `${start}~${link(abbr, endChapter, endVerse)}`;
        }
      } else {
        const links = verseLinks(abbr, chapter, from, range[1]);
        if (links) {
          position += range[0].length;
          return links;
        }
      }
    }
    return verseLinks(abbr, chapter, from, null);
  };

  const first = readColonUnit(verse);
  if (!first) return null;
  out = first;
  // 이어지는 구절: 「, 18」(같은 장) · 「, 4:2」 「; 6:23」(같은 책의 다른 장) — 잇는 부호는 그대로 둔다
  for (;;) {
    const saved = { position, chapter };
    const nextChapter = matchAt(COLON_MORE_CHAPTER, text, position);
    if (nextChapter) {
      const newChapter = parseInt(nextChapter[2], 10);
      const newVerse = parseInt(nextChapter[3], 10);
      if (validChapter(newChapter) && validVerse(newVerse)) {
        position += nextChapter[0].length;
        chapter = newChapter;
        const unit = readColonUnit(newVerse);
        // 「, 11:30 예배」처럼 시각으로 보이면 구절로 읽지 않는다
        if (unit && !matchAt(LOOKS_LIKE_TIME, text, position)) {
          out += nextChapter[1] + unit;
          continue;
        }
      }
      position = saved.position;
      chapter = saved.chapter;
      break;
    }
    const nextVerse = matchAt(COLON_MORE_VERSE, text, position);
    if (nextVerse) {
      const newVerse = parseInt(nextVerse[2], 10);
      if (validVerse(newVerse)) {
        position += nextVerse[0].length;
        const unit = readColonUnit(newVerse);
        // 읽은 숫자(범위면 끝 숫자) 뒤에 단위·글자가 붙으면 절이 아니다
        if (unit && !matchAt(NOT_A_VERSE, text, position)) {
          out += nextVerse[1] + unit;
          continue;
        }
      }
      position = saved.position;
      chapter = saved.chapter;
    }
    break;
  }
  return { end: position, replacement: out };
}

/** 보호할 곳이 없는 글 한 토막 안의 구절을 링크로 바꾼다 */
function convertPlain(text: string): string {
  let out = '';
  let last = 0;
  HEAD.lastIndex = 0;
  for (let head = HEAD.exec(text); head; head = HEAD.exec(text)) {
    const converted = convertReference(text, head);
    if (!converted) continue;
    out += text.slice(last, head.index) + converted.replacement;
    last = converted.end;
    HEAD.lastIndex = converted.end;
  }
  return out + text.slice(last);
}

/** 바꾸지 않고 그대로 두는 곳 — 코드·이미 있는 링크·웹 주소·HTML 꼬리표·주석 */
const PROTECTED = new RegExp(
  [
    // 코드 블록 — 줄 첫머리의 ``` · ~~~ 에서 같은 표시가 다시 나오는 줄까지(닫지 않았으면 끝까지).
    // 줄 첫머리로 한정한다: 글 속의 「할렐루야~~~」를 코드 블록의 시작으로 보면 그 뒤가 통째로 안 바뀐다
    '^[ \\t]{0,3}(`{3,}|~{3,})[^\\n]*(?:\\n[\\s\\S]*?)?(?:^[ \\t]{0,3}\\1[`~]*[ \\t]*$|(?![\\s\\S]))',
    '`[^`\\n]+`', // 글 속 코드
    '%%[\\s\\S]*?%%', // 옵시디언 주석
    '<!--[\\s\\S]*?-->',
    '!?\\[\\[[^\\]\\n]*\\]\\]', // 위키링크·끼워 넣기
    '!?\\[[^\\]\\n]*\\]\\([^)\\n]*\\)', // 마크다운 링크·그림
    'https?:\\/\\/[^\\s<>)\\]]+', // 웹 주소
    '<[A-Za-z/][^>\\n]*>', // HTML 꼬리표
  ].join('|'),
  'gm'
);

/** 노트 맨 위 속성 칸(--- … ---) */
const FRONTMATTER = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

// 밑줄 태그(<u>…</u>) 안에 위키링크가 있으면 옵시디언 편집 화면(Live Preview)이 그 줄을 HTML 덩어리로 그려
// 링크가 눌리지 않는다. 링크가 든 밑줄은 태그만 벗긴다(글은 그대로).
// (PDF 원본에서 성경 구절에 밑줄을 친 경우 kordoc 이 <u>사무엘하 12:5-6</u> 으로 내보낸다)
// 위키링크([[…]])·마크다운 링크([글](주소))가 든 밑줄만 대상 — 링크 없는 밑줄(빈칸 채우기 등)은 그대로 둔다
const UNDERLINE_WITH_LINK =
  /<u>((?:(?!<\/?u>)[\s\S])*?(?:\[\[|\]\()(?:(?!<\/?u>)[\s\S])*?)<\/u>/g;

export function unwrapLinksFromUnderline(text: string): string {
  return text.replace(UNDERLINE_WITH_LINK, '$1');
}

export interface BibleLinkOptions {
  /**
   * 글 맨 위의 「--- … ---」를 노트 속성 칸으로 보고 그대로 둘지(기본 true).
   * 노트 전체를 바꿀 때만 켠다 — 방금 변환한 글·고른 부분·그림에서 읽은 글은 속성 칸이 없으므로 끈다
   * (맨 위 가로줄 「---」 두 개 사이의 글을 속성 칸으로 잘못 보고 건너뛰지 않게).
   */
  frontmatter?: boolean;
}

export function convertBibleReferences(text: string, options: BibleLinkOptions = {}): string {
  const frontmatter = options.frontmatter === false ? '' : FRONTMATTER.exec(text)?.[0] ?? '';
  const body = text.slice(frontmatter.length);
  let out = '';
  let last = 0;
  PROTECTED.lastIndex = 0;
  for (let match = PROTECTED.exec(body); match; match = PROTECTED.exec(body)) {
    out += convertPlain(body.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
    if (match[0].length === 0) PROTECTED.lastIndex++;
  }
  out += convertPlain(body.slice(last));
  return frontmatter + unwrapLinksFromUnderline(out);
}
