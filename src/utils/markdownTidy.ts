// 변환한 마크다운의 마무리 손질 — 글 내용은 건드리지 않고, 노트에서 보기 흉한 것만 고친다.

/** 줄임 없이 길게 이어진 점선(순서지·차례의 「찬양 ․․․․․․․․․․ 다 함께」) — 10개 넘게 이어지면(말줄임 「......」은 그대로 둔다) 짧은 점선으로 */
const LEADER_RUN = /(?:[.․‥…·‧∙•⋯](?:[ \t]?(?=[.․‥…·‧∙•⋯]))?){10,}/g;
/** 가운뎃점 꼴 점선은 말줄임으로 치는 일이 없어 4개부터 고친다 */
const MIDDLE_DOT_RUN = /(?:[․·‧∙•](?:[ \t]?(?=[․·‧∙•]))?){4,}/g;
const SHORT_LEADER = '······';
/** 빈 줄이 3줄 넘게 이어지면 2줄로(쪽·슬라이드 사이 구분은 남긴다) */
const MANY_BLANK_LINES = /\n(?:[ \t]*\n){3,}/g;
/** 코드 블록(줄 첫머리의 ``` · ~~~)은 그대로 둔다 */
const CODE_BLOCK = /^[ \t]{0,3}(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?)?(?:^[ \t]{0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm;

function tidyPlain(text: string): string {
  return text
    .replace(LEADER_RUN, SHORT_LEADER)
    .replace(MIDDLE_DOT_RUN, SHORT_LEADER)
    .replace(MANY_BLANK_LINES, '\n\n\n');
}

export function tidyMarkdown(markdown: string): string {
  let out = '';
  let last = 0;
  CODE_BLOCK.lastIndex = 0;
  for (let match = CODE_BLOCK.exec(markdown); match; match = CODE_BLOCK.exec(markdown)) {
    out += tidyPlain(markdown.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
    if (match[0].length === 0) CODE_BLOCK.lastIndex++;
  }
  return out + tidyPlain(markdown.slice(last));
}

/** 노트 맨 위 속성 칸(--- … ---)과 그 뒤 본문을 가른다. 속성 칸이 없으면 frontmatter 는 '' */
export function splitFrontmatter(text: string): { frontmatter: string; body: string } {
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const frontmatter = match?.[0] ?? '';
  return { frontmatter, body: text.slice(frontmatter.length) };
}
