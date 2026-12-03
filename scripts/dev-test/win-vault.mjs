#!/usr/bin/env node
// 윈도우에서 자동 시험을 돌릴 「시험 전용 볼트」를 준비한다 — 윈도우 안에서 Node 로 실행한다.
// (맥에서 Parallels 로 돌릴 때: prlctl exec "Windows 11" --current-user node <이 파일> …)
//
//   node win-vault.mjs prepare [--path C:\Obsidian\a4p-dev-test]
//       시험 볼트 폴더를 만들고 지금 빌드(main.js·manifest.json·styles.css)를 넣은 뒤,
//       옵시디언 볼트 목록(%APPDATA%\obsidian\obsidian.json)에 올려 다음에 켤 때 이 볼트만 열리게 한다.
//       목록 파일은 처음 한 번 obsidian.json.a4p-bak 으로 백업하고, 원래 열려 있던 볼트를 적어 둔다.
//   node win-vault.mjs restore
//       시험이 끝난 뒤 — 원래 열려 있던 볼트가 다시 열리게 되돌린다(시험 볼트는 목록에 남는다).
//
// 옵시디언이 꺼져 있을 때만 돌린다(켜져 있으면 옵시디언이 목록 파일을 다시 덮어쓴다).
// 다른 볼트의 내용은 건드리지 않는다.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
	console.error('이 스크립트는 윈도우에서만 씁니다.');
	process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const args = process.argv.slice(2);
const mode = args[0];
const option = (name, fallback) => {
	const index = args.indexOf(`--${name}`);
	return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const PLUGIN_ID = 'a4p-pdf-ocr';
const vaultPath = path.resolve(option('path', 'C:\\Obsidian\\a4p-dev-test'));
const configDir = path.join(process.env.APPDATA, 'obsidian');
const listFile = path.join(configDir, 'obsidian.json');
const backupFile = path.join(configDir, 'obsidian.json.a4p-bak');
const stateFile = path.join(configDir, 'a4p-dev-test-state.json');

function obsidianRunning() {
	try {
		return /obsidian\.exe/i.test(execFileSync('tasklist', ['/FI', 'IMAGENAME eq Obsidian.exe'], { encoding: 'utf8' }));
	} catch {
		return false;
	}
}

if (obsidianRunning()) {
	console.error('옵시디언이 켜져 있습니다. 끄고 다시 돌려 주세요.');
	process.exit(1);
}
if (!fs.existsSync(listFile)) {
	console.error(`옵시디언 볼트 목록을 찾지 못했습니다: ${listFile}`);
	process.exit(1);
}
const list = JSON.parse(fs.readFileSync(listFile, 'utf8'));
list.vaults = list.vaults || {};
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

if (mode === 'prepare') {
	if (!fs.existsSync(backupFile)) fs.copyFileSync(listFile, backupFile);

	// 시험 볼트 폴더 + 플러그인
	const pluginDir = path.join(vaultPath, '.obsidian', 'plugins', PLUGIN_ID);
	fs.mkdirSync(pluginDir, { recursive: true });
	for (const file of ['main.js', 'manifest.json', 'styles.css']) {
		fs.copyFileSync(path.join(repo, file), path.join(pluginDir, file));
	}
	fs.writeFileSync(path.join(vaultPath, '.obsidian', 'community-plugins.json'), JSON.stringify([PLUGIN_ID]));
	const welcome = path.join(vaultPath, '시험 볼트 안내.md');
	if (!fs.existsSync(welcome)) {
		fs.writeFileSync(welcome, 'A4P 문서 변환 자동 시험 전용 볼트입니다. 시험 결과는 「A4P 자동 시험」 폴더에 생깁니다.\n');
	}

	// 볼트 목록에 올리고 이 볼트만 열리게
	let id = Object.keys(list.vaults).find((key) => same(list.vaults[key].path, vaultPath));
	if (!fs.existsSync(stateFile)) {
		const wasOpen = Object.keys(list.vaults).filter((key) => list.vaults[key].open && key !== id);
		fs.writeFileSync(stateFile, JSON.stringify({ wasOpen }));
	}
	if (!id) {
		id = crypto.randomBytes(8).toString('hex');
		list.vaults[id] = { path: vaultPath, ts: Date.now() };
	}
	for (const key of Object.keys(list.vaults)) delete list.vaults[key].open;
	list.vaults[id].open = true;
	list.vaults[id].ts = Date.now();
	fs.writeFileSync(listFile, JSON.stringify(list));
	console.log(JSON.stringify({ ok: true, vaultPath, vaultName: path.basename(vaultPath), id }));
} else if (mode === 'restore') {
	if (!fs.existsSync(stateFile)) {
		console.log(JSON.stringify({ ok: true, note: '되돌릴 것이 없습니다' }));
		process.exit(0);
	}
	const { wasOpen } = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
	for (const key of Object.keys(list.vaults)) delete list.vaults[key].open;
	for (const key of wasOpen) if (list.vaults[key]) list.vaults[key].open = true;
	fs.writeFileSync(listFile, JSON.stringify(list));
	fs.rmSync(stateFile, { force: true });
	console.log(JSON.stringify({ ok: true, reopened: wasOpen.length }));
} else {
	console.error('쓰는 법: node win-vault.mjs prepare [--path <볼트 폴더>] | restore');
	process.exit(2);
}
