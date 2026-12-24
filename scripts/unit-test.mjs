#!/usr/bin/env node
// A4P 문서 변환 — 옵시디언 없이 도는 작은 단위 시험 (실행: npm run test:unit)
//
// 옵시디언 API 를 쓰지 않는 순수 함수만 본다(성경 구절 링크·쪽 범위·마크다운 손질 등).
// 화면·변환 전체 흐름은 `npm run dev-test`(개발 볼트 자동 시험)가 본다.
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a4p-unit-'));

async function load(entry) {
	const outfile = path.join(outDir, entry.replace(/[\\/]/g, '_').replace(/\.ts$/, '.mjs'));
	await build({
		entryPoints: [path.join(repo, entry)],
		bundle: true,
		format: 'esm',
		platform: 'node',
		outfile,
		logLevel: 'silent',
	});
	return import(pathToFileURL(outfile).href);
}

let passed = 0;
const failures = [];
function check(name, actual, expected) {
	if (actual === expected) {
		passed++;
		return;
	}
	failures.push(`✗ ${name}\n    기대: ${JSON.stringify(expected)}\n    실제: ${JSON.stringify(actual)}`);
}

// ── 성경 구절 링크 ──────────────────────────────────────────────
{
	const { convertBibleReferences: bible } = await load('src/utils/bibleLinks.ts');
	const same = (name, text) => check(name, bible(text), text);

	// 예전부터 되던 꼴
	check('장·절', bible('창세기 1장 1절'), '[[창1_1]]');
	check('장·절 범위', bible('요한복음 3장 16-18절'), '[[요3_16]] [[요3_17]] [[요3_18]]');
	check('쌍점', bible('창 1:1 말씀'), '[[창1_1]] 말씀');
	check('쌍점 범위', bible('고전 13:4-7'), '[[고전13_4]] [[고전13_5]] [[고전13_6]] [[고전13_7]]');
	check('물결 범위', bible('막 10:17~19'), '[[막10_17]] [[막10_18]] [[막10_19]]');
	check('표 칸', bible('| 본 문 | 막 10:17-18 |'), '| 본 문 | [[막10_17]] [[막10_18]] |');
	check('괄호 안', bible('확신했습니다." (롬 4:21)'), '확신했습니다." ([[롬4_21]])');
	check('밑줄 벗기기', bible('<u>사무엘하 12:5-6</u> (새번역)'), '[[삼하12_5]] [[삼하12_6]] (새번역)');
	same('링크 없는 밑줄은 그대로', '<u>빈칸</u>에 적으세요');
	same('절 없는 장 인용', '로마서 4장 칭의 교리');
	same('낱말 속 글자', '필요 3:1 비율');

	// 0.12.0 에서 넓힌 꼴
	check('시편 N편 V절', bible('시편 23편 1절'), '[[시23_1]]');
	check('절~절', bible('창세기 1장 1절~3절'), '[[창1_1]] [[창1_2]] [[창1_3]]');
	check('부터 까지', bible('요한복음 3장 16절부터 18절까지 읽습니다'), '[[요3_16]] [[요3_17]] [[요3_18]] 읽습니다');
	check('장·절 나열', bible('창세기 1장 1절과 3절'), '[[창1_1]]과 [[창1_3]]');
	check('긴 줄표', bible('롬 8:28–30'), '[[롬8_28]] [[롬8_29]] [[롬8_30]]');
	check('전각 쌍점', bible('요 3：16'), '[[요3_16]]');
	check('쉼표로 이은 절', bible('요 3:16, 18'), '[[요3_16]], [[요3_18]]');
	check('쉼표 + 범위', bible('마 5:3, 5-6'), '[[마5_3]], [[마5_5]] [[마5_6]]');
	check('쉼표 뒤 「절」', bible('요 3:16, 18절'), '[[요3_16]], [[요3_18]]절');
	check('쌍반점 뒤 다른 장', bible('(롬 3:23; 6:23)'), '([[롬3_23]]; [[롬6_23]])');
	check('쌍반점 뒤 다른 책', bible('롬 3:23; 고전 1:1'), '[[롬3_23]]; [[고전1_1]]');
	check('장을 넘는 범위', bible('창 1:1-2:3'), '[[창1_1]]~[[창2_3]]');
	check('링크 이름 꼴', bible('- 고전6_12 , 고전6_13 - 슬로건'), '- [[고전6_12]] , [[고전6_13]] - 슬로건');
	check('링크 이름 범위', bible('본문 고전6_19-20 입니다'), '본문 [[고전6_19]] [[고전6_20]] 입니다');
	check('복음서 줄임 이름', bible('마태 5:3 과 요한 3:16'), '[[마5_3]] 과 [[요3_16]]');
	check('띄어 쓴 이름', bible('고린도 전서 13:4'), '[[고전13_4]]');
	check('요한1서', bible('요한1서 4:8, 요한 일서 4:16'), '[[요일4_8]], [[요일4_16]]');
	check('계시록', bible('계시록 22:13'), '[[계22_13]]');
	check('숫자 사이 빈칸', bible('로마서 4 장 3 절'), '[[롬4_3]]');

	check('쉼표로 이은 절 여럿', bible('창 39:4,6,8과 같은'), '[[창39_4]],[[창39_6]],8과 같은');
	check('천 단위 쉼표', bible('요 3:16, 1,000명'), '[[요3_16]], 1,000명');
	check('줄여 쓴 범위 끝', bible('시73:17-8 하나님의'), '[[시73_17]] [[시73_18]] 하나님의');
	check('줄여 쓴 범위 끝(두 자리)', bible('빌3:10-4'), '[[빌3_10]] [[빌3_11]] [[빌3_12]] [[빌3_13]] [[빌3_14]]');
	check('같은 절 범위는 한 절로', bible('요 3:16-16, 요 3장 16-16절'), '[[요3_16]], [[요3_16]]');
	check('거꾸로 된 범위는 첫 절만', bible('요 3:16-5'), '[[요3_16]]-5');
	// 독립 검토(2026-12-24)에서 나온 것들
	check('kordoc 이 내보낸 물결(\\~)', bible('요 3:16\\~18, 창세기 1장 1\\~3절'), '[[요3_16]] [[요3_17]] [[요3_18]], [[창1_1]] [[창1_2]] [[창1_3]]');
	check('다음 줄의 글머리표를 범위로 읽지 않는다', bible('요한복음 3장 16절\n\n- 17절: 심판이 아니라'), '[[요3_16]]\n\n- 17절: 심판이 아니라');
	check('다음 줄의 번호를 절로 읽지 않는다', bible('요 3:16,\n2. 서론'), '[[요3_16]],\n2. 서론');
	check('다음 줄로 넘어가는 범위는 읽지 않는다', bible('요 3:1\n- 10분 묵상'), '[[요3_1]]\n- 10분 묵상');
	check('글 속의 ~~~ 는 코드 블록이 아니다', bible('할렐루야~~~ 본문은 요 3:16 입니다.\n\n창세기 1장 1절도'), '할렐루야~~~ 본문은 [[요3_16]] 입니다.\n\n[[창1_1]]도');
	check('범위 끝에 「장」이 붙으면 절이 아니다', bible('창 1:31-2장 3절'), '[[창1_31]]-2장 3절');
	check('쉼표 뒤 범위 + 단위', bible('요 3:16, 5-10분 묵상'), '[[요3_16]], 5-10분 묵상');
	check('쉼표 뒤 시각', bible('요 3:16, 11:30 예배'), '[[요3_16]], 11:30 예배');
	check('쉼표 뒤 날짜', bible('요 3:16, 12/24 그리고 눅 2:14, 12. 24.'), '[[요3_16]], 12/24 그리고 [[눅2_14]], 12. 24.');
	check('쉼표 뒤 영문·차례', bible('요 3:16, 1 Cor 13:4 / 요 3:16, 3 번째'), '[[요3_16]], 1 Cor 13:4 / [[요3_16]], 3 번째');
	check('쉼표로 이은 다른 장은 그대로 읽는다', bible('창1:28, 9:1, 9:7에서 세 번'), '[[창1_28]], [[창9_1]], [[창9_7]]에서 세 번');
	check('쉼표 뒤 절 + 주어', bible('시 33:6, 9 주님은 말씀으로'), '[[시33_6]], [[시33_9]] 주님은 말씀으로');
	check('기울임 표시 안', bible('_요 3:16_ 과 __창 1:1__'), '_[[요3_16]]_ 과 __[[창1_1]]__');
	check('0으로 시작하는 숫자', bible('창세기 01장 01절, 창 01:01'), '[[창1_1]], [[창1_1]]');
	same('긴 숫자의 앞부분', '축척 약 1:1000 지도, 요 3:1600');
	same('파일 이름·경로·태그 속 링크 이름', '창1_1.md 사진/창1_1.png #고전6_12');
	check('맨 위 가로줄(속성 칸 보호 끔)', bible('---\n요 3:16\n---\n본문', { frontmatter: false }), '---\n[[요3_16]]\n---\n본문');

	// 바꾸면 안 되는 것
	check('쉼표 뒤 다른 숫자', bible('요 3:16, 2000년 전'), '[[요3_16]], 2000년 전');
	check('쉼표 뒤 단위', bible('요 3:16, 3명이 읽었다'), '[[요3_16]], 3명이 읽었다');
	same('없는 장', '약 30:1 비율로');
	same('시각(0분)', '수 19:00 수요예배');
	same('제목 속 파일 이름', '# 261129_청_교리와 삶2_삼하12_1-13_hm');
	same('이미 있는 링크', '[[창1_1]] 과 [[창1_1|창 1:1]]');
	same('마크다운 링크', '[요 3:16](https://example.com/요 3:16)');
	same('웹 주소', 'https://example.com/?q=요3:16');
	same('글 속 코드', '`요 3:16` 처럼 적습니다');
	same('코드 블록', '```\n요 3:16\n```');
	same('주석', '%% 요 3:16 %%');
	check(
		'속성 칸은 그대로',
		bible('---\nsource: 요 3:16\n---\n요 3:16 본문'),
		'---\nsource: 요 3:16\n---\n[[요3_16]] 본문'
	);
	check('두 번 돌려도 같다', bible(bible('롬 3:23; 6:23, 요 3:16-17')), bible('롬 3:23; 6:23, 요 3:16-17'));
}

// ── 쪽 범위 ─────────────────────────────────────────────────────
{
	const { parsePageRange, formatPageList } = await load('src/utils/pageRange.ts');
	const pages = (text) => {
		const parsed = parsePageRange(text);
		return parsed.ok && parsed.range ? parsed.range.pages.join(',') : parsed.ok ? '' : 'error';
	};
	check('쪽 범위', pages('1-3, 5'), '1,2,3,5');
	check('물결·쪽', pages('3~5쪽'), '3,4,5');
	check('빈 값', pages('  '), '');
	check('잘못된 값', pages('가나다'), 'error');
	check('줄여 쓰기', formatPageList([1, 2, 3, 5, 7, 8]), '1-3,5,7-8');
}

// ── 마크다운 손질 ───────────────────────────────────────────────
{
	const { tidyMarkdown: tidy, splitFrontmatter } = await load('src/utils/markdownTidy.ts');
	check('순서지 점선', tidy('찬양 ․․․․․․․ 살아가요 ․․․․․․․ 다 함께'), '찬양 ······ 살아가요 ······ 다 함께');
	check('긴 마침표 점선', tidy('제1장 서론 ........................ 3'), '제1장 서론 ······ 3');
	check('띄어 찍은 점선', tidy('대표기도 . . . . . . . . . . . . 김 집사'), '대표기도 ······ 김 집사');
	check('말줄임은 그대로', tidy('그는...... 말했다. 그리고…… 웃었다.'), '그는...... 말했다. 그리고…… 웃었다.');
	check('가운뎃점 낱말은 그대로', tidy('사과·배·감'), '사과·배·감');
	check('빈 줄 줄이기', tidy('가\n\n\n\n\n\n나'), '가\n\n\n나');
	check('빈 줄 둘은 그대로', tidy('가\n\n\n나'), '가\n\n\n나');
	check('코드 블록은 그대로', tidy('```\n..............\n```'), '```\n..............\n```');
	check('글 속의 ~~~ 뒤도 손질한다', tidy('와~~~ 찬양 ․․․․․․․ 다 함께'), '와~~~ 찬양 ······ 다 함께');
	const split = splitFrontmatter('---\na: 1\n---\n본문');
	check('속성 칸 가르기', split.frontmatter + '|' + split.body, '---\na: 1\n---\n|본문');
	check('속성 칸 없음', splitFrontmatter('본문\n---\n').frontmatter, '');
}

// 임시 폴더(운영체제 임시 폴더 안)는 지우지 않고 둔다 — 운영체제가 정리한다
for (const failure of failures) console.log(failure);
console.log(`\n단위 시험: 통과 ${passed}개, 실패 ${failures.length}개`);
process.exit(failures.length > 0 ? 1 : 0);
