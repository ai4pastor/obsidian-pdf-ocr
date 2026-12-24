#!/usr/bin/env node
// A4P 문서 변환 — 개발 볼트 자동 시험 (실행: npm run dev-test)
//
// 하는 일
//  1) 시험 자료를 임시 폴더에 만든다(글자 파일·표·웹 문서 + 맥 내장 도구/LibreOffice 가 있으면 오피스 문서).
//  2) 옵시디언 CLI(`obsidian eval`)로 개발 볼트 안에서 in-app.js 를 돌려 실제 변환을 몰아 본다.
//  3) 플러그인 설정 파일(data.json)은 시험 전에 백업하고 끝나면 되돌린다.
//
// 옵션
//  --vault <이름>   옵시디언 볼트 이름 (기본: 환경변수 A4P_TEST_VAULT 또는 obsidian_dev_vault)
//  --deploy         시험 전에 지금 빌드(main.js·manifest.json·styles.css)를 볼트 플러그인 폴더에 넣는다
//  --docs <폴더>    실제 문서(hwp·hwpx·pdf 등)가 든 폴더 — 있으면 그 파일들도 가져오기 시험에 넣는다(형식마다 하나씩)
//  --docs-all       --docs 폴더 바로 안의 문서를 형식마다 하나가 아니라 모두 넣는다(원본은 건드리지 않는다)
//  --only <묶음>    쉼표로 고른 묶음만: import,watch,batch,meta,rename,pages,photos,props,pagemarks,imagetext,templater,hidden,viewer
//  --keep           시험 자료 임시 폴더를 지우지 않고 남긴다
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const JSZip = createRequire(import.meta.url)('jszip');

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => {
	const index = args.indexOf(`--${name}`);
	return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const vault = option('vault', process.env.A4P_TEST_VAULT || 'obsidian_dev_vault');
const docsDir = option('docs', process.env.A4P_TEST_DOCS || '');
const only = option('only', '');
const PLUGIN_ID = 'a4p-pdf-ocr';

// ── 옵시디언 CLI ────────────────────────────────────────────────

// 윈도우에서는 콘솔용 실행 파일(Obsidian.com)을 꼭 집어 부른다 — 이름만 쓰면 창 프로그램(Obsidian.exe)이 뜬다
const OBSIDIAN_CLI = process.platform === 'win32' ? 'Obsidian.com' : 'obsidian';

function obsidian(...cliArgs) {
	return execFileSync(OBSIDIAN_CLI, [`vault=${vault}`, ...cliArgs], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		timeout: 120000,
	});
}

/** 볼트 안에서 코드를 실행하고 "=> 값" 줄의 값을 돌려준다 */
function evalInVault(code) {
	const output = obsidian('eval', `code=${code}`);
	const line = output
		.split(/\r?\n/)
		.reverse()
		.find((text) => text.startsWith('=> '));
	return line ? line.slice(3) : '';
}

function reloadPlugin() {
	// 플러그인 목록의 버전 정보도 새로 읽힌다(안 그러면 옛 버전 번호로 보인다)
	evalInVault(`(app.plugins.loadManifests(), 'ok')`);
	obsidian('plugin:disable', `id=${PLUGIN_ID}`, 'filter=community');
	obsidian('plugin:enable', `id=${PLUGIN_ID}`, 'filter=community');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── 시험 자료 ───────────────────────────────────────────────────

const samples = fs.mkdtempSync(path.join(os.tmpdir(), 'a4p-dev-test-'));
/** 가져오기 시험이 읽는 목록 — expect: ok | failed | unsupported */
const manifest = [];
const skipped = [];

function add(file, data, expect, extra = {}) {
	fs.writeFileSync(path.join(samples, file), data);
	manifest.push({ file, expect, ...extra });
}

function findTool(names) {
	for (const name of names) {
		if (name.includes('/')) {
			if (fs.existsSync(name)) return name;
			continue;
		}
		try {
			return execFileSync('which', [name], { encoding: 'utf8' }).trim();
		} catch {
			// 다음 후보
		}
	}
	return null;
}

function tryRun(label, tool, toolArgs, producedFile) {
	try {
		execFileSync(tool, toolArgs, { stdio: 'ignore', timeout: 120000 });
		if (producedFile && !fs.existsSync(path.join(samples, producedFile))) throw new Error('결과 파일 없음');
		return true;
	} catch (error) {
		skipped.push(`${label} (만들지 못함: ${String(error.message).split('\n')[0]})`);
		return false;
	}
}

async function makeSamples() {
	// EUC-KR 로 저장한 글 — Node 에는 EUC-KR 인코더가 없어 미리 만든 바이트를 쓴다
	const eucTxt =
		'wdbAzyC/ubnoILGksO0NCg0KMS4gvPa/5CCx4rW1yLi0wiDA+rPhIDe9w8DUtM+02S4NCjIuIL/kx9G6ucC9IDPA5SAxNsD9wLsgx9SysiDA0L3AtM+02S4NCg==';
	const eucCsv =
		'wMy4pyy6zrytLLrxsO0NCiKx6Cwgw7a89iIsw7uz4rrOLCLDuSDB2Qq10cKwIMHZIg0KwMy/tcjxLL7uuLDAzLrOLEF8Qg0KDQq52rnOvPYsw7u80rPius4sDQo=';
	const eucXlsHtml =
		'PGh0bWwgeG1sbnM6eD0idXJuOnNjaGVtYXMtbWljcm9zb2Z0LWNvbTpvZmZpY2U6ZXhjZWwiPjxoZWFkPgo8bWV0YSBodHRwLWVxdWl2PSJDb250ZW50LVR5cGUiIGNvbnRlbnQ9InRleHQvaHRtbDsgY2hhcnNldD1ldWMta3IiPjwvaGVhZD48Ym9keT4KPHRhYmxlPjx0cj48dGQ+ufjIozwvdGQ+PHRkPry6uO08L3RkPjx0ZD6/rLb0w7M8L3RkPjwvdHI+Cjx0cj48dGQ+MTwvdGQ+PHRkPsirsea1vzwvdGQ+PHRkPjAxMC0wMDAwLTAwMDA8L3RkPjwvdHI+Cjx0cj48dGQ+MjwvdGQ+PHRkPry6w+HH4jwvdGQ+PHRkPjwvdGQ+PC90cj48L3RhYmxlPjwvYm9keT48L2h0bWw+';

	add('주보 광고(EUC-KR).txt', Buffer.from(eucTxt, 'base64'), 'ok', {
		includes: ['수요 기도회는 저녁 7시입니다', '[[요3_16]]'],
	});
	add(
		'회의록(UTF-16).txt',
		Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('운영위원회 회의록\n결정: 여름 성경학교 날짜 확정\n', 'utf16le')]),
		'ok',
		{ includes: ['운영위원회 회의록'] }
	);
	add('출석부(EUC-KR).csv', Buffer.from(eucCsv, 'base64'), 'ok', {
		includes: ['| 김, 철수 | 청년부 | 첫 줄<br>둘째 줄 |', 'A\\|B'],
	});
	add('헌금 집계.tsv', '월\t금액\t메모\n1월\t1,200\t신년\n2월\t980\t\n', 'ok', {
		includes: ['| 1월 | 1,200 | 신년 |'],
	});

	const pixel =
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
	const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>제목은 빠져야 함</title>
<style>p{color:red}</style><script>window.A4P_DEV_TEST_SCRIPT_RAN = true;</script></head><body>
<h1>수련회 안내</h1><p>일시: <b>8월 1일</b> ~ 3일. 자세한 것은 <a href="https://example.com/info">안내 페이지</a>를 보세요.</p>
<ul><li>준비물: 성경</li><li>회비: 3만 원</li></ul>
<table border="1"><tr><th colspan="2">일정표</th><th>담당</th></tr>
<tr><td rowspan="2">첫째 날</td><td>개회 예배</td><td>김 목사</td></tr>
<tr><td>조별 모임<br>저녁 식사</td><td>이 전도사</td></tr></table>
<p><img src="data:image/png;base64,${pixel}" alt="점"></p>
<p><img src="file:///C:/Users/a/Desktop/photo.jpg"><img src="images/local.png"></p>
</body></html>`;
	add('수련회 안내.html', html, 'ok', {
		includes: ['# 수련회 안내', '| 첫째 날 | 개회 예배 | 김 목사 |', '[안내 페이지](https://example.com/info)', 'img-1.png'],
		excludes: ['제목은 빠져야 함', 'A4P_DEV_TEST_SCRIPT_RAN'],
		noteIncludes: '그림 2개는 파일 안에 들어 있지 않아',
	});
	add('교적부 내려받기.xls', Buffer.from(eucXlsHtml, 'base64'), 'ok', {
		includes: ['| 1 | 홍길동 | 010-0000-0000 |'],
		noteIncludes: '속은 웹 문서(HTML)',
	});

	// 이름 다듬기 — 맥 Finder 식 풀린 한글(NFD) + 옵시디언이 못 받는 글자
	add('설교 원고'.normalize('NFD') + ' #1 [초안].txt', '이름 정리 시험\n', 'ok', {
		noteName: '설교 원고 1 초안',
		includes: ['이름 정리 시험'],
	});
	// 결과 이름이 겹치는 두 파일 — 뒤의 것에 확장자가 붙어야 한다
	add('겹침.csv', '가,나\n1,2\n', 'ok', { noteName: '겹침', includes: ['| 가 | 나 |'] });
	add('겹침.txt', '첫째\n', 'ok', { noteName: '겹침 (txt)', includes: ['첫째'] });
	// 안 되는 것들 — 까닭을 알려 주는지
	add('빈 파일.pdf', '', 'failed', { errorIncludes: '빈 파일' });
	add('압축.bin', Buffer.concat([Buffer.from('PK\x05\x06'), Buffer.alloc(18)]), 'unsupported');

	// ── 전자책(EPUB) — 직접 만든다 ──
	{
		const zip = new JSZip();
		zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
		zip.file(
			'META-INF/container.xml',
			'<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
		);
		zip.file(
			'OEBPS/content.opf',
			`<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>시험용 전자책</dc:title><dc:creator>A4P</dc:creator></metadata><manifest><item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/><item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/><item id="pic" href="images/pic.png" media-type="image/png"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`
		);
		// <title/>·<a id="…"/> 처럼 닫는 꼬리표 없이 끝나는 요소 — HTML 로 읽으면 본문이 삼켜진다
		zip.file(
			'OEBPS/text/ch1.xhtml',
			`<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title/></head><body><a id="top"/><h1>첫째 장 은혜의 시작</h1><p>첫째 장 본문입니다. <a href="ch2.xhtml#next">다음 장으로</a></p><p><img src="../images/pic.png" alt="그림"/></p></body></html>`
		);
		zip.file(
			'OEBPS/text/ch2.xhtml',
			`<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>둘째</title></head><body><h1 id="next">둘째 장 믿음의 걸음</h1><p>둘째 장 본문입니다.</p></body></html>`
		);
		zip.file('OEBPS/images/pic.png', Buffer.from(pixel, 'base64'));
		const epubBytes = await zip.generateAsync({ type: 'nodebuffer' });
		add('시험용 전자책.epub', epubBytes, 'ok', {
			includes: ['# 첫째 장 은혜의 시작', '첫째 장 본문입니다', '다음 장으로', '# 둘째 장 믿음의 걸음', 'img-1.png'],
			excludes: ['ch2.xhtml'],
		});
	}

	// ── 압축 파일(zip) — 안의 변환할 수 있는 파일만 풀어 받는다 ──
	{
		const zip = new JSZip();
		zip.file('공문 본문.txt', '압축 안의 공문 본문입니다\n');
		zip.file('붙임/참석자 명단.csv', '이름,직분\n김하늘,집사\n');
		zip.file('__MACOSX/._공문 본문.txt', 'x');
		zip.file('붙임/알 수 없는 것.xyz', 'x');
		add('공문 묶음.zip', await zip.generateAsync({ type: 'nodebuffer' }), 'zip', {
			inner: [
				{ name: '공문 본문.txt', noteName: '공문 본문', includes: ['압축 안의 공문 본문입니다'] },
				{ name: '참석자 명단.csv', noteName: '참석자 명단', includes: ['| 김하늘 | 집사 |'] },
			],
		});
	}

	// ── 맥 내장 textutil: 워드 계열 ──
	const plain = path.join(samples, '_원문.txt');
	fs.writeFileSync(plain, '옛 워드 문서 시험\n둘째 줄입니다.\n');
	const textutil = findTool(['textutil']);
	if (textutil) {
		const convert = (format, file) =>
			tryRun(file, textutil, ['-convert', format, plain, '-output', path.join(samples, file)], file);
		if (convert('docx', '새 워드.docx')) {
			manifest.push({ file: '새 워드.docx', expect: 'ok', includes: ['옛 워드 문서 시험'] });
			// 속이 같은 변형 — 확장자만 다르다
			fs.copyFileSync(path.join(samples, '새 워드.docx'), path.join(samples, '매크로 문서.docm'));
			manifest.push({ file: '매크로 문서.docm', expect: 'ok', includes: ['옛 워드 문서 시험'] });
			// 이름만 옛 형식(.doc)인 새 형식 문서
			fs.copyFileSync(path.join(samples, '새 워드.docx'), path.join(samples, '이름만 옛 형식.doc'));
			manifest.push({ file: '이름만 옛 형식.doc', expect: 'ok', includes: ['옛 워드 문서 시험'] });
		}
		if (convert('doc', '진짜 옛 워드.doc')) {
			manifest.push({ file: '진짜 옛 워드.doc', expect: 'ok', includes: ['옛 워드 문서 시험', '둘째 줄입니다'], noteIncludes: '옛 워드(.doc)를 새 형식으로 바꿔' });
		}
		if (convert('rtf', '서식 있는 글.rtf')) {
			manifest.push({ file: '서식 있는 글.rtf', expect: 'ok', includes: ['옛 워드 문서 시험', '둘째 줄입니다'] });
			// 이름만 .doc 인 RTF — 내용을 보고 RTF 로 변환해야 한다
			fs.copyFileSync(path.join(samples, '서식 있는 글.rtf'), path.join(samples, '이름만 워드인 RTF.doc'));
			manifest.push({ file: '이름만 워드인 RTF.doc', expect: 'ok', includes: ['옛 워드 문서 시험'], noteIncludes: '속은 RTF 문서' });
		}
		if (convert('odt', '오픈 문서.odt')) {
			manifest.push({ file: '오픈 문서.odt', expect: 'ok', includes: ['옛 워드 문서 시험', '둘째 줄입니다'] });
		}
	} else {
		skipped.push('워드 계열(docx·doc·rtf·odt) — textutil 이 없음(맥 전용)');
	}

	// ── LibreOffice: 파워포인트·엑셀·옛 파워포인트·글자 PDF ──
	const soffice = findTool(['soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice']);
	if (soffice) {
		const profile = `-env:UserInstallation=file://${path.join(samples, '_lo-profile')}`;
		const convert = (format, input, produced) =>
			tryRun(produced, soffice, [profile, '--headless', '--convert-to', format, '--outdir', samples, path.join(samples, input)], produced);
		// 발표자 노트가 든 고정 자료(python-pptx 로 만든 것)에서 시작 — LibreOffice 가 옛 형식으로 바꿔도 노트 자리가 살아 있다
		const notesFixture = path.join(here, 'fixtures', 'notes.pptx');
		fs.copyFileSync(notesFixture, path.join(samples, '발표 자료.pptx'));
		const slideText = ['수련회 발표 자료', '둘째 장 준비물 안내', '발표자 노트: 첫 장에서 드릴 말씀을 적어 둔 노트'];
		manifest.push({ file: '발표 자료.pptx', expect: 'ok', includes: slideText });
		fs.copyFileSync(notesFixture, path.join(samples, '슬라이드 쇼.ppsx'));
		manifest.push({ file: '슬라이드 쇼.ppsx', expect: 'ok', includes: ['수련회 발표 자료'] });
		// 같은 이름의 .ppt 가 생기므로 이름을 바꿔 변환한다
		fs.copyFileSync(notesFixture, path.join(samples, '옛 발표 자료.pptx'));
		if (convert('ppt', '옛 발표 자료.pptx', '옛 발표 자료.ppt')) {
			manifest.push({
				file: '옛 발표 자료.ppt',
				expect: 'ok',
				includes: [...slideText, '발표자 노트: 둘째 장 노트'],
				noteIncludes: '옛 파워포인트(.ppt)를 새 형식으로 바꿔',
			});
			// 옛 파워포인트 쇼(.pps) — 속은 같은 형식
			fs.copyFileSync(path.join(samples, '옛 발표 자료.ppt'), path.join(samples, '옛 쇼.pps'));
			manifest.push({ file: '옛 쇼.pps', expect: 'ok', includes: ['수련회 발표 자료'] });
		}
		fs.rmSync(path.join(samples, '옛 발표 자료.pptx'), { force: true });
		// 제목·굵은 글·목록·표가 든 오픈 문서(ODT) — 리브레오피스가 쓰는 꼴(한글 전용 굵기 속성, 꾸밈으로 지정된 제목)
		fs.writeFileSync(
			path.join(samples, '예배 순서.html'),
			'<html><head><meta charset="utf-8"></head><body><h1>주일 예배 순서</h1><p>본문은 <b>로마서 8장 28절</b>입니다.</p><ul><li>찬송 301장</li><li>대표 기도</li></ul><table border="1"><tr><th>순서</th><th>담당</th></tr><tr><td>사회</td><td>이 목사</td></tr></table></body></html>'
		);
		if (convert('odt:writer8', '예배 순서.html', '예배 순서.odt')) {
			manifest.push({
				file: '예배 순서.odt',
				expect: 'ok',
				includes: ['# 주일 예배 순서', '**[[롬8_28]]**', '- 찬송 301장', '| 사회 | 이 목사 |'],
			});
		}
		fs.rmSync(path.join(samples, '예배 순서.html'), { force: true });
		fs.writeFileSync(path.join(samples, '헌금 장부.csv'), '월,금액\n1월,1200\n2월,980\n');
		if (convert('xlsx', '헌금 장부.csv', '헌금 장부.xlsx')) {
			manifest.push({ file: '헌금 장부.xlsx', expect: 'ok', includes: ['1월', '1200'] });
		}
		fs.copyFileSync(path.join(samples, '헌금 장부.csv'), path.join(samples, '옛 장부.csv'));
		if (convert('xls', '옛 장부.csv', '옛 장부.xls')) {
			manifest.push({ file: '옛 장부.xls', expect: 'ok', includes: ['2월', '980'] });
		}
		if (fs.existsSync(path.join(samples, '새 워드.docx'))) {
			fs.copyFileSync(path.join(samples, '새 워드.docx'), path.join(samples, '글자 PDF.docx'));
			if (convert('pdf', '글자 PDF.docx', '글자 PDF.pdf')) {
				manifest.push({ file: '글자 PDF.pdf', expect: 'ok', includes: ['옛 워드 문서 시험'] });
			}
		}
		for (const leftover of ['헌금 장부.csv', '옛 장부.csv', '글자 PDF.docx']) {
			fs.rmSync(path.join(samples, leftover), { force: true });
		}
	} else {
		skipped.push('파워포인트·엑셀·글자 PDF — LibreOffice(soffice)가 없음');
	}
	fs.rmSync(plain, { force: true });

	// ── 실제 문서 폴더(선택) — 한글(hwp)처럼 만들어 낼 수 없는 형식 ──
	if (docsDir && fs.existsSync(docsDir)) {
		const wanted = ['hwp', 'hwpx', 'hml', 'pdf', 'pptx', 'ppt', 'docx', 'doc', 'xlsx', 'xls', 'epub', 'odt', 'rtf'];
		const all = flag('docs-all');
		const seen = new Set();
		let index = 0;
		for (const name of fs.readdirSync(docsDir).sort()) {
			if (name.startsWith('.') || !fs.statSync(path.join(docsDir, name)).isFile()) continue;
			const ext = name.split('.').pop().toLowerCase();
			if (!wanted.includes(ext) || (!all && seen.has(ext))) continue;
			seen.add(ext);
			index++;
			// 모두 넣을 때는 원래 이름을 살리고 번호를 붙여 서로 겹치지 않게 한다
			const target = all
				? `실제 ${String(index).padStart(2, '0')} ${name.normalize('NFC')}`
				: `실제 문서 ${ext}.${ext}`;
			fs.copyFileSync(path.join(docsDir, name), path.join(samples, target));
			manifest.push({ file: target, expect: 'ok', real: true });
		}
	}

	fs.writeFileSync(path.join(samples, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

// ── 실행 ────────────────────────────────────────────────────────

async function main() {
	console.log(`볼트: ${vault}`);
	await makeSamples();
	console.log(`시험 자료: ${samples} (${manifest.length}개)`);
	for (const note of skipped) console.log(`  건너뜀 — ${note}`);

	const pluginDir = evalInVault(
		`require('path').join(app.vault.adapter.getBasePath(), app.vault.configDir, 'plugins', '${PLUGIN_ID}')`
	);
	if (!pluginDir || !fs.existsSync(pluginDir)) {
		throw new Error(`볼트에서 플러그인 폴더를 찾지 못했습니다: ${pluginDir}`);
	}
	const dataFile = path.join(pluginDir, 'data.json');
	const backup = path.join(samples, '_data.json.bak');
	const hadData = fs.existsSync(dataFile);
	if (hadData) fs.copyFileSync(dataFile, backup);

	let report = null;
	try {
		if (flag('deploy')) {
			for (const file of ['main.js', 'manifest.json', 'styles.css']) {
				fs.copyFileSync(path.join(repo, file), path.join(pluginDir, file));
			}
			console.log('지금 빌드를 볼트에 넣었습니다');
		}
		reloadPlugin();

		const config = { samples, only: only ? only.split(',').map((s) => s.trim()) : [] };
		const inApp = path.join(here, 'in-app.js');
		evalInVault(
			`window.__a4pDevTest=${JSON.stringify(config)}; eval(require('fs').readFileSync(${JSON.stringify(inApp)},'utf8'))`
		);

		const started = Date.now();
		let printed = 0;
		while (Date.now() - started < 20 * 60 * 1000) {
			await sleep(3000);
			const raw = evalInVault(`encodeURIComponent(JSON.stringify(window.__a4pDevTestResult||{}))`);
			let state;
			try {
				state = JSON.parse(decodeURIComponent(raw));
			} catch {
				continue;
			}
			// 시험 기록이 사라졌으면 옵시디언이 도중에 꺼졌다가 다시 켜진 것 — 20분을 기다리지 않고 바로 알린다
			if (printed > 0 && !state.log) {
				report = { done: true, error: '옵시디언이 시험 도중 꺼졌다가 다시 켜졌습니다(충돌 보고서: ~/Library/Logs/DiagnosticReports)', checks: [], log: [] };
				break;
			}
			for (const line of (state.log || []).slice(printed)) console.log(`  · ${line}`);
			printed = (state.log || []).length;
			if (state.done) {
				report = state;
				break;
			}
		}
	} finally {
		// 설정 파일을 시험 전으로 되돌린다(가져오기 창이 설정을 저장한다)
		try {
			obsidian('plugin:disable', `id=${PLUGIN_ID}`, 'filter=community');
			if (hadData) fs.copyFileSync(backup, dataFile);
			obsidian('plugin:enable', `id=${PLUGIN_ID}`, 'filter=community');
		} catch (error) {
			console.error(`설정 되돌리기 실패 — 직접 확인해 주세요: ${backup} → ${dataFile}`, error.message);
		}
		if (!flag('keep')) fs.rmSync(samples, { recursive: true, force: true });
	}

	if (!report) {
		console.error('\n시험이 끝나지 않았습니다(시간 초과).');
		process.exit(2);
	}
	if (report.error) console.error(`\n시험 도중 오류: ${report.error}`);

	const checks = report.checks || [];
	const failed = checks.filter((c) => !c.ok);
	let group = '';
	console.log('');
	for (const c of checks) {
		if (c.group !== group) {
			group = c.group;
			console.log(`[${group}]`);
		}
		console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
	}
	console.log(`\n결과: ${checks.length - failed.length}개 통과, ${failed.length}개 실패` + (report.error ? ' (오류로 중단)' : ''));
	process.exit(failed.length > 0 || report.error ? 1 : 0);
}

main().catch((error) => {
	console.error(error);
	process.exit(2);
});
