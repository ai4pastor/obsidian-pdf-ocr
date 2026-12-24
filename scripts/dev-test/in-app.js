// A4P 문서 변환 — 옵시디언 안에서 도는 시험 본체. run.mjs 가 `obsidian eval` 로 불러 실행한다.
// 주의: 창(모달)을 DOM 에서 직접 지우지 말 것(단축키 범위가 남아 볼트의 모든 단축키가 먹통이 된다) — Escape 로 닫는다.
// 주의: 대기는 Node 타이머로 — 옵시디언 창이 가려지면 브라우저 타이머가 분 단위로 늦어진다.
(async () => {
  const fs = require('fs');
  const path = require('path');
  const { execFileSync } = require('child_process');
  const nsleep = (ms) => new Promise((resolve) => require('timers').setTimeout(resolve, ms));

  const config = window.__a4pDevTest || {};
  const R = { checks: [], log: [], done: false };
  window.__a4pDevTestResult = R;
  const log = (message) => R.log.push(message);
  const check = (group, name, ok, detail = '') =>
    R.checks.push({ group, name, ok: !!ok, detail: String(detail ?? '').replace(/\s+/g, ' ').slice(0, 260) });
  const wants = (group) => !config.only || config.only.length === 0 || config.only.includes(group);

  const PLUGIN_ID = 'a4p-pdf-ocr';
  const p = app.plugins.plugins[PLUGIN_ID];
  const samples = config.samples;
  const base = app.vault.adapter.getBasePath();
  const ROOT = 'A4P 자동 시험';
  const win = window.electron?.remote?.getCurrentWindow?.();

  const exists = (vaultPath) => !!app.vault.getAbstractFileByPath(vaultPath);
  const readNote = async (vaultPath) => {
    const file = app.vault.getAbstractFileByPath(vaultPath);
    return file ? app.vault.adapter.read(file.path) : null;
  };
  const pressEscape = () =>
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  const closeModals = async () => {
    for (let i = 0; i < 6 && document.querySelector('.modal-container'); i++) {
      pressEscape();
      await nsleep(250);
    }
  };
  const waitFor = async (condition, timeoutMs, stepMs = 300) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (await condition()) return true;
      await nsleep(stepMs);
    }
    return false;
  };
  const clickButton = (root, text) => {
    const button = Array.from(root.querySelectorAll('button')).find((b) => b.textContent.includes(text));
    if (button) button.click();
    return !!button;
  };
  const bytesOf = (file) => new Uint8Array(fs.readFileSync(file)).buffer;
  const sourceOf = (file, name, folder) => {
    const dot = name.lastIndexOf('.');
    return {
      name,
      basename: name.slice(0, dot),
      extension: name.slice(dot + 1).toLowerCase(),
      size: fs.statSync(file).size,
      folderPath: folder + '/',
      read: async () => bytesOf(file),
    };
  };
  const keymapClean = () => {
    const stack = app.keymap.getWindowStack(window);
    return stack.prevScopes.length === 1 && stack.scope.parent === app.keymap.rootScope;
  };
  /** 노트 안의 그림 링크가 가리키는 파일이 모두 있는지 */
  const brokenImageLinks = async (notePath) => {
    const text = (await readNote(notePath)) || '';
    const folder = notePath.slice(0, notePath.lastIndexOf('/') + 1);
    const links = [...text.matchAll(/!\[[^\]\n]*\]\(([^)\s]+)\)/g)]
      .map((m) => decodeURIComponent(m[1]))
      .filter((target) => !/^https?:/i.test(target));
    return { total: links.length, broken: links.filter((target) => !exists(folder + target)) };
  };

  const TEST_SETTINGS = {
    deleteOriginal: false,
    templaterTemplate: '',
    watchFolder: '',
    watchFolders: [],
    watchSubfolders: false,
    extractContent: 'all',
    createAssetSubfolder: true,
    conversionEngine: 'local',
    ocrEnabled: true,
    ocrPageImages: true,
    removeHeaderFooter: false,
    bibleLinkConvert: true,
  };

  try {
    if (!p) throw new Error('플러그인이 켜져 있지 않습니다');
    const manifest = JSON.parse(fs.readFileSync(path.join(samples, 'manifest.json'), 'utf8'));
    Object.assign(p.settings, TEST_SETTINGS);
    // Linter 플러그인이 켜져 있으면 시험 동안 「저장할 때·파일을 떠날 때 고치기」를 끈다(메모리에서만, 끝나면 되돌린다).
    // Linter 는 파일을 읽고 한참 뒤에 통째로 다시 쓰기 때문에, 시험처럼 같은 노트를 1초 안에 거듭 바꾸면 방금 변환한 내용을 옛 내용으로 덮어쓴다
    const linter = app.plugins.plugins['obsidian-linter'];
    if (linter?.settings) {
      R.linterSaved = { lintOnSave: linter.settings.lintOnSave, lintOnFileChange: linter.settings.lintOnFileChange };
      linter.settings.lintOnSave = false;
      linter.settings.lintOnFileChange = false;
      log('Linter 의 자동 고치기를 시험 동안 껐습니다(끝나면 되돌림)');
    }
    // 설정 창이 열려 있으면 닫는다 — 새 옵시디언은 설정을 따로 뜨는 창으로 열고,
    // 그 창에 초점이 있으면 플러그인의 창(모달)이 그쪽에 떠서 시험이 찾지 못한다
    try {
      app.setting?.close?.();
    } catch (e) {
      // 무시
    }
    await nsleep(300);
    await closeModals();

    // 이전 시험 폴더는 휴지통으로 보내고 새로 만든다
    const old = app.vault.getAbstractFileByPath(ROOT);
    if (old) await app.vault.trash(old, true);
    await app.vault.createFolder(ROOT);
    log(`플러그인 ${p.manifest.version} · 시험 폴더 ${ROOT}`);

    // ── 그림 자료: 화면에 글을 그려 만든다(글자 인식 시험용) ──
    const canvas = document.createElement('canvas');
    canvas.width = 1500;
    canvas.height = 900;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 64px sans-serif';
    ctx.fillText('주일 예배 안내', 90, 170);
    ctx.font = '48px sans-serif';
    ctx.fillText('수요 기도회는 저녁 일곱 시입니다', 90, 320);
    ctx.fillText('성경학교는 팔월 첫째 주에 엽니다', 90, 430);
    const blobBytes = async (type, quality) =>
      new Uint8Array(await (await new Promise((resolve) => canvas.toBlob(resolve, type, quality))).arrayBuffer());
    const imageExpect = { expect: 'ocr', includes: ['예배', '기도회'] };
    fs.writeFileSync(path.join(samples, '안내 사진.png'), await blobBytes('image/png'));
    manifest.push({ file: '안내 사진.png', ...imageExpect });
    fs.writeFileSync(path.join(samples, '안내 사진.jpg'), await blobBytes('image/jpeg', 0.92));
    manifest.push({ file: '안내 사진.jpg', ...imageExpect, noteName: '안내 사진 (jpg)' });
    const webp = await blobBytes('image/webp', 0.9);
    if (webp.length > 100) {
      fs.writeFileSync(path.join(samples, '안내 사진.webp'), webp);
      manifest.push({ file: '안내 사진.webp', ...imageExpect, noteName: '안내 사진 (webp)' });
    }
    const isMac = process.platform === 'darwin';
    if (isMac) {
      const sips = (format, target, extra = []) => {
        try {
          execFileSync('/usr/bin/sips', ['-s', 'format', format, ...extra, path.join(samples, '안내 사진.png'), '--out', path.join(samples, target)], { stdio: 'ignore' });
          return fs.existsSync(path.join(samples, target));
        } catch {
          return false;
        }
      };
      if (sips('bmp', '안내 그림.bmp')) manifest.push({ file: '안내 그림.bmp', ...imageExpect });
      if (sips('gif', '안내 그림.gif')) manifest.push({ file: '안내 그림.gif', ...imageExpect, noteName: '안내 그림 (gif)' });
      if (sips('tiff', '스캔 그림.tiff')) manifest.push({ file: '스캔 그림.tiff', ...imageExpect });
      if (sips('heic', '아이폰 사진.heic')) manifest.push({ file: '아이폰 사진.heic', ...imageExpect });
      if (sips('pdf', '스캔본.pdf')) {
        manifest.push({ file: '스캔본.pdf', ...imageExpect, noteIncludes: '스캔 쪽 1개를' });
      }
    }

    // ══ 가져오기 창 ══
    if (wants('import')) {
      const G = '가져오기 창';
      const DEST = `${ROOT}/가져오기`;
      p.openImportModal(DEST);
      await nsleep(400);
      const modal = document.querySelector('.a4p-import-modal');
      check(G, '창이 열린다', !!modal);
      if (modal) {
        const transfer = new DataTransfer();
        for (const item of manifest) {
          transfer.items.add(new File([fs.readFileSync(path.join(samples, item.file))], item.file));
        }
        const input = modal.querySelector('input[type=file]:not([webkitdirectory])');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change'));
        await nsleep(1200);
        const rows = () => Array.from(modal.querySelectorAll('.a4p-import-item'));
        // 압축 파일은 안의 변환할 수 있는 파일 수만큼 줄이 생긴다
        const expectedRows = manifest.reduce((sum, item) => sum + (item.inner ? item.inner.length : 1), 0);
        check(G, '고른 파일이 모두 목록에 들어온다(압축 파일은 풀어서)', rows().length === expectedRows, `${rows().length}/${expectedRows}`);

        // 폴더 고르기: 변환할 수 없는 파일은 빼고 받는다
        const folderInput = modal.querySelector('input[webkitdirectory]');
        if (folderInput) {
          const folderTransfer = new DataTransfer();
          folderTransfer.items.add(new File(['폴더에서 온 글\n'], '폴더 속 글.txt'));
          folderTransfer.items.add(new File(['x'], '폴더 속 모르는 것.xyz'));
          folderTransfer.items.add(new File(['x'], '.숨김파일'));
          folderInput.files = folderTransfer.files;
          folderInput.dispatchEvent(new Event('change'));
          await nsleep(500);
          const names = rows().map((row) => row.querySelector('.a4p-import-item-name').textContent);
          check(
            G,
            '폴더 고르기는 변환할 수 있는 파일만 받는다',
            rows().length === expectedRows + 1 && names.some((n) => n.startsWith('폴더 속 글.txt')) && !names.some((n) => n.includes('모르는 것')),
            `${rows().length}/${expectedRows + 1}`
          );
        } else {
          check(G, '폴더 고르기 입력이 있다', false);
        }
        check(G, '넣을 폴더가 미리 채워진다', modal.querySelector('.a4p-import-folder').value === DEST);
        clickButton(modal, '변환 시작');
        await nsleep(600);
        // 같은 이름 노트 확인 창이 뜨면 모두 덮어쓰기
        const overwrite = Array.from(document.querySelectorAll('.modal button')).find((b) => b.textContent.includes('모두 덮어쓰기'));
        if (overwrite) overwrite.click();
        log(`가져오기: ${manifest.length}개 변환 중…`);
        const finished = await waitFor(
          () => (modal.querySelector('.a4p-import-summary')?.textContent || '').startsWith('가져오기 완료'),
          12 * 60 * 1000,
          500
        );
        check(G, '끝까지 변환된다', finished, modal.querySelector('.a4p-import-summary')?.textContent);
        const byName = new Map(
          rows().map((row) => [
            // 이름 뒤의 「 · 출처」 표시는 뗀다
            row.querySelector('.a4p-import-item-name').firstChild.textContent.normalize('NFC'),
            { state: row.getAttribute('data-state'), status: row.querySelector('.a4p-import-item-status').textContent },
          ])
        );
        const expectations = [];
        for (const item of manifest) {
          if (item.inner) {
            for (const inner of item.inner) {
              expectations.push({ ...inner, file: inner.name, expect: 'ok', label: `${item.file} › ${inner.name}` });
            }
          } else {
            expectations.push(item);
          }
        }
        expectations.push({ file: '폴더 속 글.txt', expect: 'ok', includes: ['폴더에서 온 글'] });
        for (const item of expectations) {
          const row = byName.get(item.file.normalize('NFC'));
          const label = (item.label || item.file).normalize('NFC');
          if (!row) {
            check(G, label, false, '목록에 없음');
            continue;
          }
          if (item.expect === 'unsupported') {
            check(G, `${label} → 지원하지 않는 형식으로 표시`, row.state === 'unsupported', row.status);
            continue;
          }
          if (item.expect === 'failed') {
            const good = row.state === 'failed' && (!item.errorIncludes || row.status.includes(item.errorIncludes));
            check(G, `${label} → 실패 까닭 안내`, good, row.status);
            continue;
          }
          // ok · ocr
          const noteName = item.noteName || item.file.normalize('NFC').replace(/\.[^.]+$/, '');
          const notePath = `${DEST}/${noteName}.md`;
          const text = await readNote(notePath);
          const problems = [];
          if (row.state !== 'ok') problems.push(`상태 ${row.state}: ${row.status}`);
          if (text === null) problems.push(`노트 없음(${noteName}.md)`);
          for (const needle of item.includes || []) {
            if (text !== null && !text.includes(needle)) problems.push(`빠진 글: ${needle}`);
          }
          for (const needle of item.excludes || []) {
            if (text !== null && text.includes(needle)) problems.push(`들어가면 안 되는 글: ${needle}`);
          }
          if (item.noteIncludes && !row.status.includes(item.noteIncludes)) problems.push(`알림 없음: ${item.noteIncludes}`);
          if (text !== null) {
            const links = await brokenImageLinks(notePath);
            if (links.broken.length > 0) problems.push(`깨진 그림 링크 ${links.broken.length}개`);
            if (item.expect === 'ocr' && links.total === 0) problems.push('원본 그림이 노트에 없음');
          }
          check(G, label, problems.length === 0, problems.join(' · '));
        }
        check(G, '웹 문서 속 스크립트는 실행되지 않는다', !window.A4P_DEV_TEST_SCRIPT_RAN);
        const retryButton = Array.from(modal.querySelectorAll('.modal-button-container button')).find((b) => b.textContent.includes('다시 시도'));
        check(G, '실패한 파일이 있으면 「다시 시도」 단추가 나온다', !!retryButton && retryButton.style.display !== 'none', retryButton?.textContent);
        clickButton(modal.closest('.modal'), '닫기') || pressEscape();
        await nsleep(300);
        await closeModals();
        check(G, '창을 닫으면 단축키 범위가 깨끗하다', keymapClean());
      }
    }

    // ══ 감시 폴더 ══
    if (wants('watch')) {
      const G = '감시 폴더';
      const WATCH = `${ROOT}/감시`;
      await app.vault.createFolder(WATCH);
      // 그림이 감시 폴더에 직접 떨어지는 가장 위험한 설정으로 본다
      Object.assign(p.settings, TEST_SETTINGS, { watchFolder: WATCH, watchFolders: [WATCH], createAssetSubfolder: false });
      const calls = [];
      const originalConvert = p.localConverter.convert.bind(p.localConverter);
      p.localConverter.convert = (a, s, source, o) => {
        calls.push(source.name);
        return originalConvert(a, s, source, o);
      };
      try {
        // (1) 가져오기 창으로 감시 폴더에 넣기 + 원본 함께 넣기 → 자기 파일을 다시 변환하면 안 된다
        const picks = manifest.filter((m) => ['수련회 안내.html', '안내 사진.png', '스캔본.pdf'].includes(m.file));
        p.openImportModal(WATCH);
        await nsleep(400);
        const modal = document.querySelector('.a4p-import-modal');
        const transfer = new DataTransfer();
        picks.forEach((m) => transfer.items.add(new File([fs.readFileSync(path.join(samples, m.file))], m.file)));
        const input = modal.querySelector('input[type=file]');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change'));
        await nsleep(300);
        modal.querySelector('input[type=checkbox]').checked = true;
        clickButton(modal, '변환 시작');
        await waitFor(() => (modal.querySelector('.a4p-import-summary')?.textContent || '').startsWith('가져오기 완료'), 5 * 60 * 1000, 500);
        clickButton(modal.closest('.modal'), '닫기') || pressEscape();
        await nsleep(6000); // 감시 폴더가 자기 파일을 잡았다면 이 사이에 변환이 더 생긴다
        await waitFor(() => !p.isBusy(), 120000);
        check(G, '가져온 원본·그림을 다시 변환하지 않는다', calls.length === picks.length, `변환 ${calls.length}회 / 파일 ${picks.length}개: ${calls.join(', ')}`);
        const originals = picks.every((m) => exists(`${WATCH}/${m.file}`));
        check(G, '원본 함께 넣기가 된다', originals);
        await closeModals();

        // (2) 바깥에서 3개가 한꺼번에 — 하나는 천천히 나눠 써서 들어온다
        calls.length = 0;
        const watchDir = path.join(base, WATCH);
        fs.copyFileSync(path.join(samples, '헌금 집계.tsv'), path.join(watchDir, '들어온 표.tsv'));
        fs.copyFileSync(path.join(samples, '회의록(UTF-16).txt'), path.join(watchDir, '들어온 회의록.txt'));
        const slow = fs.readFileSync(path.join(samples, '주보 광고(EUC-KR).txt'));
        const fd = fs.openSync(path.join(watchDir, '천천히 들어온 주보.txt'), 'w');
        const half = Math.ceil(slow.length / 2);
        fs.writeSync(fd, slow.subarray(0, half));
        await nsleep(4000);
        fs.writeSync(fd, slow.subarray(half));
        fs.closeSync(fd);
        const want = ['들어온 표.md', '들어온 회의록.md', '천천히 들어온 주보.md'];
        const arrived = await waitFor(() => want.every((n) => exists(`${WATCH}/${n}`)) && !p.isBusy(), 150000, 500);
        // 복사가 중간에 멈췄던 파일은 변환 뒤 다시 확인해 한 번 더 변환할 수 있다 — 그 시간까지 기다린다
        await nsleep(14000);
        await waitFor(() => !p.isBusy(), 60000);
        check(G, '한꺼번에 들어온 3개를 모두 변환한다', arrived, want.filter((n) => !exists(`${WATCH}/${n}`)).join(', '));
        const count = (name) => calls.filter((c) => c === name).length;
        check(
          G,
          '빨리 들어온 파일은 한 번씩만 변환한다',
          count('들어온 표.tsv') === 1 && count('들어온 회의록.txt') === 1 && count('천천히 들어온 주보.txt') <= 2,
          calls.join(', ')
        );
        const slowNote = (await readNote(`${WATCH}/천천히 들어온 주보.md`)) || '';
        check(G, '복사가 중간에 멈췄던 파일도 끝내 온전히 변환된다', slowNote.includes('함께 읽습니다') && !slowNote.includes('\ufffd'), slowNote.slice(-40));
        // (3) 감시 폴더 여러 개 + 하위 폴더
        const SECOND = `${ROOT}/감시 둘째`;
        await app.vault.createFolder(SECOND);
        await app.vault.createFolder(`${SECOND}/하위`);
        p.setWatchFolderList([WATCH, SECOND]);
        p.settings.watchSubfolders = true;
        const secondDir = path.join(base, SECOND);
        fs.writeFileSync(path.join(secondDir, '둘째 폴더 글.txt'), '둘째 감시 폴더에 들어온 글\n');
        fs.writeFileSync(path.join(secondDir, '하위', '하위 폴더 글.txt'), '하위 폴더에 들어온 글\n');
        const both = await waitFor(() => exists(`${SECOND}/둘째 폴더 글.md`) && exists(`${SECOND}/하위/하위 폴더 글.md`) && !p.isBusy(), 90000, 500);
        check(G, '둘째 감시 폴더와 그 하위 폴더의 파일도 변환한다', both, [`둘째:${exists(`${SECOND}/둘째 폴더 글.md`)}`, `하위:${exists(`${SECOND}/하위/하위 폴더 글.md`)}`].join(' '));
        p.settings.watchSubfolders = false;
        fs.writeFileSync(path.join(secondDir, '하위', '꺼진 뒤 글.txt'), '하위 폴더 감시를 끈 뒤 들어온 글\n');
        await nsleep(9000);
        check(G, '「하위 폴더도 감시」를 끄면 하위 폴더 파일은 변환하지 않는다', !exists(`${SECOND}/하위/꺼진 뒤 글.md`));
      } finally {
        p.localConverter.convert = originalConvert;
        p.setWatchFolderList([]);
        p.settings.watchSubfolders = false;
        p.settings.watchFolder = '';
        await closeModals();
        // 감시 폴더 변환이 연 노트 탭을 닫는다
        app.workspace.getLeavesOfType('markdown').forEach((leaf) => {
          if ((leaf.view?.file?.path || '').startsWith(ROOT + '/')) leaf.detach();
        });
      }
    }

    // ══ 볼트 안 일괄 변환 ══
    if (wants('batch')) {
      const G = '일괄 변환';
      const BATCH = `${ROOT}/일괄`;
      await app.vault.createFolder(BATCH);
      Object.assign(p.settings, TEST_SETTINGS, { createAssetSubfolder: false });
      const names = ['안내 사진.png', '주보 광고(EUC-KR).txt', '빈 파일.pdf', '겹침.csv', '겹침.txt', '수련회 안내.html'];
      const files = [];
      for (const name of names) {
        files.push(await app.vault.createBinary(`${BATCH}/${name}`, bytesOf(path.join(samples, name))));
      }
      // (1) 첫 파일(글자 인식, 몇 초 걸림) 도중에 「남은 파일 취소」
      // 진행 알림이 「(1/…」로 바뀌는 바로 그때 누른다 — 타이머로 살피면 첫 파일이 빨리 끝날 때(0.12.0부터 글자 인식이 빨라짐) 놓친다
      let cancelled = false;
      const cancelWatcher = new MutationObserver(() => {
        if (cancelled) return;
        const button = document.querySelector('.notice .a4p-notice-cancel');
        // 첫 파일 변환이 시작된 뒤에 누른다(준비 중에 누르면 하나도 변환하지 않는 것이 맞다)
        if (!button || !button.closest('.notice').textContent.includes('(1/')) return;
        cancelled = true;
        button.click();
      });
      cancelWatcher.observe(document.body, { childList: true, subtree: true, characterData: true });
      const first = p.convertFiles(files);
      await first;
      cancelWatcher.disconnect();
      await nsleep(400);
      const made = app.vault
        .getAbstractFileByPath(BATCH)
        .children.filter((child) => child.extension === 'md')
        .map((child) => child.name);
      check(G, '「남은 파일 취소」가 눌린다', cancelled);
      check(G, '취소하면 지금 파일까지만 변환한다', cancelled && made.length === 1, `만들어진 노트: ${made.join(', ')}`);
      await closeModals();

      // (2) 끝까지 — 실패(빈 파일)와 알릴 것(웹 문서 그림)이 있어 결과 창이 떠야 한다
      const second = p.convertFiles(files);
      await nsleep(500);
      const overwrite = Array.from(document.querySelectorAll('.modal button')).find((b) => b.textContent.includes('모두 덮어쓰기'));
      if (overwrite) overwrite.click();
      await second;
      await nsleep(500);
      const result = document.querySelector('.a4p-result-modal');
      const resultText = result ? result.innerText.replace(/\n+/g, ' / ') : '';
      check(G, '실패한 파일과 까닭을 결과 창에 모은다', resultText.includes('빈 파일.pdf') && resultText.includes('빈 파일입니다'), resultText);
      check(G, '알릴 것도 결과 창에 나온다', resultText.includes('수련회 안내.html'));
      const retry = result ? Array.from(result.closest('.modal').querySelectorAll('button')).find((b) => b.textContent.includes('다시 시도')) : null;
      check(G, '결과 창에 「실패한 파일 다시 시도」 단추가 있다', !!retry, retry?.textContent);
      if (retry) {
        retry.click();
        // 다시 시도 = 실패한 파일(빈 파일.pdf)만 다시 변환 → 또 실패 알림이 뜬다
        const again = await waitFor(() => Array.from(document.querySelectorAll('.notice')).some((n) => n.textContent.includes('빈 파일.pdf')), 15000, 200);
        check(G, '다시 시도는 실패한 파일만 다시 변환한다', again);
        await waitFor(() => !p.isBusy(), 30000);
      }
      await closeModals();
      check(G, '이름이 겹치면 뒤의 것에 확장자를 붙인다', exists(`${BATCH}/겹침.md`) && exists(`${BATCH}/겹침 (txt).md`));
      check(G, '원본 파일은 그대로 있다', files.every((f) => exists(f.path)));
      const photoLinks = await brokenImageLinks(`${BATCH}/안내 사진.md`);
      check(G, '하위 폴더를 끄면 그림 이름 앞에 노트 이름이 붙는다', exists(`${BATCH}/안내 사진_photo.jpg`) && photoLinks.broken.length === 0);
      check(G, '창을 닫으면 단축키 범위가 깨끗하다', keymapClean());
    }

    // ── 0.11.0 시험 자료: 글을 그린 그림 · 손으로 짠 여러 쪽 PDF ──
    const { Buffer } = require('buffer');
    const toArrayBuffer = (buffer) => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    /** 흰 바탕에 글 여러 줄을 그린 그림(글자 인식 시험용) — lines 가 비면 글 없는 그림 */
    const drawLines = (lines) => {
      const sheet = document.createElement('canvas');
      sheet.width = 1500;
      sheet.height = 900;
      const pen = sheet.getContext('2d');
      pen.fillStyle = '#ffffff';
      pen.fillRect(0, 0, sheet.width, sheet.height);
      pen.fillStyle = '#000000';
      pen.font = 'bold 60px sans-serif';
      lines.forEach((line, index) => pen.fillText(line, 90, 190 + index * 130));
      return sheet;
    };
    const canvasBytes = async (sheet, type, quality) =>
      new Uint8Array(await (await new Promise((resolve) => sheet.toBlob(resolve, type, quality))).arrayBuffer());
    /**
     * 아주 작은 PDF 를 직접 짠다 — 쪽마다 { lines: [영문 글] } 또는 { jpeg, width, height }(스캔 쪽).
     * 다른 도구(LibreOffice 등) 없이 여러 쪽 PDF 를 만들려고 쓴다.
     */
    const makePdf = (pages) => {
      const bodies = [];
      const alloc = () => bodies.push(null);
      const set = (number, body, stream) => {
        bodies[number - 1] = { body, stream };
      };
      const catalog = alloc();
      const tree = alloc();
      const font = alloc();
      const kids = [];
      for (const page of pages) {
        const pageNo = alloc();
        const contentNo = alloc();
        kids.push(pageNo);
        if (page.jpeg) {
          const imageNo = alloc();
          const width = 750;
          const height = Math.round((750 * page.height) / page.width);
          const content = Buffer.from(`q ${width} 0 0 ${height} 0 0 cm /Im1 Do Q`, 'latin1');
          set(
            imageNo,
            `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>`,
            Buffer.from(page.jpeg)
          );
          set(
            pageNo,
            `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im1 ${imageNo} 0 R >> >> /Contents ${contentNo} 0 R >>`
          );
          set(contentNo, `<< /Length ${content.length} >>`, content);
        } else {
          const content = Buffer.from(
            page.lines.map((line, index) => `BT /F1 24 Tf 72 ${700 - index * 40} Td (${line}) Tj ET`).join('\n'),
            'latin1'
          );
          set(
            pageNo,
            `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${contentNo} 0 R >>`
          );
          set(contentNo, `<< /Length ${content.length} >>`, content);
        }
      }
      set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R >>`);
      set(tree, `<< /Type /Pages /Kids [${kids.map((kid) => `${kid} 0 R`).join(' ')}] /Count ${kids.length} >>`);
      set(font, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

      const chunks = [];
      const offsets = [];
      let length = 0;
      const push = (data) => {
        const piece = Buffer.isBuffer(data) ? data : Buffer.from(data, 'latin1');
        chunks.push(piece);
        length += piece.length;
      };
      push('%PDF-1.4\n');
      bodies.forEach((entry, index) => {
        offsets[index + 1] = length;
        push(`${index + 1} 0 obj\n${entry.body}\n`);
        if (entry.stream) {
          push('stream\n');
          push(entry.stream);
          push('\nendstream\n');
        }
        push('endobj\n');
      });
      const xref = length;
      push(`xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`);
      for (let number = 1; number <= bodies.length; number++) {
        push(`${String(offsets[number]).padStart(10, '0')} 00000 n \n`);
      }
      push(`trailer\n<< /Size ${bodies.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
      return Buffer.concat(chunks);
    };
    /** 노트의 속성 블록(맨 위 --- 사이)과 본문을 가른다 */
    const splitNote = async (notePath) => {
      const text = (await readNote(notePath)) || '';
      const match = text.match(/^---\n([\s\S]*?)\n---\n?/);
      return { text, yaml: match ? match[1] : '', body: match ? text.slice(match[0].length) : text };
    };
    const hasNotice = (needle) =>
      Array.from(document.querySelectorAll('.notice')).some((notice) => notice.textContent.includes(needle));
    /** 떠 있는 확인 창에서 글자가 꼭 같은 단추를 누른다 */
    const clickDialogButton = (label) => {
      const button = Array.from(document.querySelectorAll('.modal button')).find((b) => b.textContent.trim() === label);
      if (button) button.click();
      return !!button;
    };
    /** 새 탭 — 탭 묶음이 하나도 없으면(윈도우 시험 볼트에서 마지막 탭을 닫은 뒤) 새로 만든다 */
    const newTab = () => {
      try {
        return app.workspace.getLeaf('tab');
      } catch (e) {
        return app.workspace.getLeaf(true);
      }
    };
    /** 탭 닫기 — 마지막 남은 탭이면 닫지 않고 비운다(탭 묶음이 사라지지 않게) */
    const closeLeaf = async (leaf) => {
      let count = 0;
      app.workspace.iterateRootLeaves(() => count++);
      if (count <= 1) await leaf.setViewState({ type: 'empty' });
      else leaf.detach();
    };
    const closeTestTabs = () =>
      app.workspace.getLeavesOfType('markdown').forEach((leaf) => {
        if ((leaf.view?.file?.path || '').startsWith(ROOT + '/')) leaf.detach();
      });
    const importFinished = (modal, timeoutMs) =>
      waitFor(
        () => (modal.querySelector('.a4p-import-summary')?.textContent || '').startsWith('가져오기 완료'),
        timeoutMs,
        400
      );
    const shown = (element) => !!element && element.style.display !== 'none';
    const today = (() => {
      const now = new Date();
      const two = (value) => String(value).padStart(2, '0');
      return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
    })();

    // ══ 메타데이터 기록 ══
    if (wants('meta')) {
      const G = '메타데이터 기록';
      const DEST = `${ROOT}/속성`;
      Object.assign(p.settings, TEST_SETTINGS, { writeMetadata: true });
      await p.runBatch([
        sourceOf(path.join(samples, '주보 광고(EUC-KR).txt'), '주보.txt', DEST),
        sourceOf(path.join(samples, '시험용 전자책.epub'), '전자책.epub', DEST),
      ]);
      await nsleep(500);
      const plain = await splitNote(`${DEST}/주보.md`);
      check(
        G,
        '속성에 원본 파일·형식·변환일·변환 엔진을 적는다',
        plain.yaml.includes('원본 파일: 주보.txt') &&
          /원본 형식: ['"]?txt/.test(plain.yaml) &&
          plain.yaml.includes(today) &&
          plain.yaml.includes('변환 엔진:'),
        plain.yaml
      );
      check(G, '본문은 그대로이고 속성 블록은 하나뿐이다', plain.body.includes('수요 기도회는 저녁 7시입니다') && !plain.body.includes('원본 파일:'), plain.body.slice(0, 80));
      check(G, '쪽이 없는 형식에는 쪽수를 적지 않는다', !plain.yaml.includes('쪽수'));
      const book = await splitNote(`${DEST}/전자책.md`);
      check(G, '전자책은 책 제목·지은이도 적는다', book.yaml.includes('책 제목: 시험용 전자책') && book.yaml.includes('지은이: A4P'), book.yaml);

      // 다시 변환(덮어쓰기)해도 속성 블록이 겹쳐 쌓이지 않는다
      await p.runBatch([sourceOf(path.join(samples, '주보 광고(EUC-KR).txt'), '주보.txt', DEST)]);
      await nsleep(400);
      const again = await splitNote(`${DEST}/주보.md`);
      check(G, '다시 변환해도 속성이 한 번만 적힌다', (again.text.match(/원본 파일:/g) || []).length === 1 && again.body.includes('수요 기도회'), again.yaml);

      // 설정을 끄면 속성을 만들지 않는다
      p.settings.writeMetadata = false;
      await p.runBatch([sourceOf(path.join(samples, '헌금 집계.tsv'), '헌금.tsv', DEST)]);
      await nsleep(300);
      const off = await splitNote(`${DEST}/헌금.md`);
      check(G, '설정을 끄면 속성을 적지 않는다', off.yaml === '' && off.body.includes('| 1월 | 1,200 | 신년 |'));

      // 속성 블록으로 시작하는 템플릿과 함께 — 템플릿의 속성과 한 블록으로 합쳐져야 한다
      const templater = app.plugins.plugins['templater-obsidian'];
      const folder = templater?.settings?.templates_folder?.trim();
      if (!templater || !folder) {
        log('Templater 가 없어 「템플릿 + 메타데이터」 확인은 건너뜀');
      } else {
        const TPL = `${folder}/A4P 자동 시험 속성 템플릿.md`;
        const existing = app.vault.getAbstractFileByPath(TPL);
        if (existing) await app.vault.trash(existing, true);
        await app.vault.create(TPL, '---\n분류: 시험\n---\n\n템플릿 본문: <% tp.file.title %>\n\n');
        await nsleep(600);
        Object.assign(p.settings, TEST_SETTINGS, { writeMetadata: true, templaterTemplate: TPL });
        try {
          await p.runBatch([sourceOf(path.join(samples, '회의록(UTF-16).txt'), '회의록.txt', DEST)]);
          await nsleep(800);
          const both = await splitNote(`${DEST}/회의록.md`);
          check(
            G,
            '템플릿의 속성과 한 블록으로 합쳐진다',
            both.yaml.includes('분류: 시험') && both.yaml.includes('원본 파일: 회의록.txt') && !both.body.includes('분류: 시험'),
            both.text.slice(0, 200)
          );
          check(G, '템플릿 본문과 변환한 글이 모두 남는다', both.body.includes('템플릿 본문: 회의록') && both.body.includes('운영위원회 회의록'), both.body.slice(0, 120));
        } finally {
          p.settings.templaterTemplate = '';
          const template = app.vault.getAbstractFileByPath(TPL);
          if (template) await app.vault.trash(template, true);
          closeTestTabs();
        }
      }
      p.settings.writeMetadata = false;
    }

    // ══ 같은 이름 노트 — 새 이름으로 만들기 ══
    if (wants('rename')) {
      const G = '새 이름으로 만들기';
      const DIR = `${ROOT}/새 이름`;
      await app.vault.createFolder(DIR);
      Object.assign(p.settings, TEST_SETTINGS);
      const ga = await app.vault.create(`${DIR}/가.txt`, '가 파일의 새 내용\n');
      const na = await app.vault.create(`${DIR}/나.txt`, '나 파일의 새 내용\n');
      await app.vault.create(`${DIR}/가.md`, '예전 가 노트\n');
      await app.vault.create(`${DIR}/나.md`, '예전 나 노트\n');
      await app.vault.create(`${DIR}/가 2.md`, '이미 있던 가 2\n');
      const noteHas = async (name, needle) => ((await readNote(`${DIR}/${name}.md`)) || '').includes(needle);
      try {
        // (1) 여러 파일 — 확인 창에서 「새 이름으로 만들기」
        const batch = p.convertFiles([ga, na]);
        const pressed = await waitFor(() => clickDialogButton('새 이름으로 만들기'), 6000, 100);
        await batch;
        await nsleep(300);
        check(G, '일괄 확인 창에 「새 이름으로 만들기」가 있다', pressed);
        check(
          G,
          '번호를 붙인 새 노트를 만든다(이미 쓰인 번호는 건너뜀)',
          (await noteHas('가 3', '가 파일의 새 내용')) && (await noteHas('나 2', '나 파일의 새 내용')),
          [`가 3:${exists(`${DIR}/가 3.md`)}`, `나 2:${exists(`${DIR}/나 2.md`)}`].join(' ')
        );
        check(
          G,
          '있던 노트는 그대로 둔다',
          (await noteHas('가', '예전 가 노트')) && (await noteHas('나', '예전 나 노트')) && (await noteHas('가 2', '이미 있던 가 2'))
        );
        await closeModals();

        // (2) 파일 하나 — 덮어쓰기 / 새 이름으로 만들기 / 취소
        const single = p.convertFiles([ga]);
        await waitFor(() => !!document.querySelector('.a4p-existing-modal'), 6000, 100);
        const dialog = document.querySelector('.a4p-existing-modal');
        const labels = dialog ? Array.from(dialog.querySelectorAll('button')).map((b) => b.textContent.trim()) : [];
        check(G, '파일 하나일 때 세 가지를 묻는다', ['덮어쓰기', '새 이름으로 만들기', '취소'].every((label) => labels.includes(label)), labels.join(' / '));
        check(G, '만들 새 이름을 미리 알려 준다', !!dialog && dialog.textContent.includes('「가 4」'), dialog?.textContent);
        clickDialogButton('새 이름으로 만들기');
        await single;
        await nsleep(300);
        check(G, '파일 하나도 새 이름으로 만든다', (await noteHas('가 4', '가 파일의 새 내용')) && (await noteHas('가', '예전 가 노트')));

        // (3) 확인 창을 Escape 로 닫으면 변환하지 않고 끝난다(멈춰 서지 않는다)
        const escaped = p.convertFiles([na]);
        await waitFor(() => !!document.querySelector('.a4p-existing-modal'), 6000, 100);
        pressEscape();
        const settled = await Promise.race([escaped.then(() => true), nsleep(8000).then(() => false)]);
        check(G, '확인 창을 그냥 닫으면 변환하지 않는다', settled && !exists(`${DIR}/나 3.md`) && (await noteHas('나', '예전 나 노트')));

        // (4) 덮어쓰기
        const overwriting = p.convertFiles([na]);
        await waitFor(() => clickDialogButton('덮어쓰기'), 6000, 100);
        await overwriting;
        await nsleep(300);
        check(G, '덮어쓰기를 고르면 있던 노트를 바꾼다', await noteHas('나', '나 파일의 새 내용'));

        // (5) 그림 폴더 이름도 새 이름을 따라간다
        const page = await app.vault.createBinary(`${DIR}/수련회 안내.html`, bytesOf(path.join(samples, '수련회 안내.html')));
        await app.vault.create(`${DIR}/수련회 안내.md`, '예전 안내 노트\n');
        const withImage = p.convertFiles([page]);
        await waitFor(() => clickDialogButton('새 이름으로 만들기'), 6000, 100);
        await withImage;
        await nsleep(400);
        const links = await brokenImageLinks(`${DIR}/수련회 안내 2.md`);
        check(
          G,
          '그림 폴더도 새 이름으로 만들어 링크가 이어진다',
          exists(`${DIR}/수련회 안내 2/img-1.png`) && links.total > 0 && links.broken.length === 0 && (await noteHas('수련회 안내', '예전 안내 노트')),
          `그림 링크 ${links.total}개, 깨진 것 ${links.broken.length}개`
        );
        closeTestTabs();
        await closeModals();

        // (6) 가져오기 창에서도
        p.openImportModal(DIR);
        await nsleep(400);
        const modal = document.querySelector('.a4p-import-modal');
        const transfer = new DataTransfer();
        transfer.items.add(new File(['가져온 가의 내용\n'], '가.txt'));
        const input = modal.querySelector('input[type=file]:not([webkitdirectory])');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change'));
        await nsleep(400);
        clickButton(modal, '변환 시작');
        await waitFor(() => clickDialogButton('새 이름으로 만들기'), 6000, 100);
        await importFinished(modal, 60000);
        check(G, '가져오기 창에서도 새 이름으로 만든다', (await noteHas('가 5', '가져온 가의 내용')) && (await noteHas('가', '예전 가 노트')));
        clickButton(modal.closest('.modal'), '닫기') || pressEscape();
        await nsleep(300);
      } finally {
        await closeModals();
        closeTestTabs();
      }
      check(G, '창을 닫으면 단축키 범위가 깨끗하다', keymapClean());
    }

    // ══ PDF 일부 쪽만 ══
    if (wants('pages')) {
      const G = 'PDF 쪽 범위';
      const DIR = `${ROOT}/쪽 범위`;
      await app.vault.createFolder(DIR);
      // 원본 삭제를 켜 둔다 — 일부 쪽만 변환할 때는 원본을 지우면 안 된다
      Object.assign(p.settings, TEST_SETTINGS, { deleteOriginal: true, writeMetadata: true });
      const textPdf = makePdf([
        { lines: ['PAGE ONE ALPHA', 'The first page has several lines of plain text.', 'Grace and peace to you.'] },
        { lines: ['PAGE TWO BRAVO', 'The second page has several lines of plain text.', 'Faith comes by hearing.'] },
        { lines: ['PAGE THREE CHARLIE', 'The third page has several lines of plain text.', 'Hope does not disappoint.'] },
      ]);
      const noteText = async (name) => (await readNote(`${DIR}/${name}.md`)) || '';
      try {
        const file = await app.vault.createBinary(`${DIR}/여러 쪽.pdf`, toArrayBuffer(textPdf));
        const done = await p.convertPdfPages(file, '2-3');
        await nsleep(400);
        const part = await splitNote(`${DIR}/여러 쪽 (2-3쪽).md`);
        check(G, '고른 쪽만 변환해 「이름 (2-3쪽)」 노트로 만든다', done && part.body.includes('BRAVO') && part.body.includes('CHARLIE') && !part.body.includes('ALPHA'), part.body.slice(0, 120));
        check(G, '속성에 쪽 범위와 쪽수를 적는다', /쪽 범위: ['"]?2-3/.test(part.yaml) && /쪽수: 2(\n|$)/.test(part.yaml), part.yaml);
        check(G, '원본 삭제를 켜 두어도 원본 PDF는 그대로 둔다', exists(`${DIR}/여러 쪽.pdf`));

        const beyond = await p.convertPdfPages(file, '9');
        check(G, '쪽수를 넘는 범위는 까닭을 알리고 노트를 만들지 않는다', !beyond && hasNotice('모두 3쪽입니다') && !exists(`${DIR}/여러 쪽 (9쪽).md`));
        const partly = await p.convertPdfPages(file, '3 ~ 9');
        await nsleep(300);
        const tail = await noteText('여러 쪽 (3-9쪽)');
        check(G, '일부만 넘으면 있는 쪽만 변환하고 알린다', partly && tail.includes('CHARLIE') && !tail.includes('BRAVO') && hasNotice('3쪽만 변환했습니다'), tail.slice(-80));
        const reversed = await p.convertPdfPages(file, '3-1');
        check(G, '잘못 적은 범위는 변환하지 않고 까닭을 알린다', !reversed && hasNotice('앞 숫자가 더 큽니다'));

        // Mistral 엔진에서는 올리기 전에 거절한다(키를 비워 두어 어떤 경우에도 호출이 나가지 않는다)
        const savedKey = p.settings.mistralaiApiKey;
        p.settings.conversionEngine = 'mistral';
        p.settings.mistralaiApiKey = '';
        const viaMistral = await p.convertPdfPages(file, '1');
        p.settings.conversionEngine = 'local';
        p.settings.mistralaiApiKey = savedKey;
        check(G, 'Mistral 엔진에서는 쪽 범위를 올리기 전에 거절한다', !viaMistral && hasNotice('로컬 엔진에서만') && !exists(`${DIR}/여러 쪽 (1쪽).md`));
        closeTestTabs();

        // 스캔 PDF — 고른 쪽만 글자 인식
        const scanPages = [];
        for (const lines of [
          ['첫째 쪽 은혜의 말씀', '은혜가 넘치는 아침입니다'],
          ['둘째 쪽 믿음의 걸음', '믿음으로 걸어가는 하루입니다'],
          ['셋째 쪽 소망의 노래', '소망을 노래하는 저녁입니다'],
        ]) {
          const sheet = drawLines(lines);
          scanPages.push({ jpeg: await canvasBytes(sheet, 'image/jpeg', 0.92), width: sheet.width, height: sheet.height });
        }
        const scan = await app.vault.createBinary(`${DIR}/스캔 여러 쪽.pdf`, toArrayBuffer(makePdf(scanPages)));
        const scanned = await p.convertPdfPages(scan, '2');
        await nsleep(400);
        const scanText = await noteText('스캔 여러 쪽 (2쪽)');
        const scanLinks = await brokenImageLinks(`${DIR}/스캔 여러 쪽 (2쪽).md`);
        check(G, '스캔 PDF도 고른 쪽만 글자 인식한다', scanned && scanText.includes('믿음') && !scanText.includes('은혜') && !scanText.includes('소망'), scanText.slice(0, 160));
        check(G, '고른 스캔 쪽의 그림만 넣는다', scanLinks.total === 1 && scanLinks.broken.length === 0 && scanText.includes('page_002.jpg'), `그림 링크 ${scanLinks.total}개`);
        closeTestTabs();

        // 가져오기 창 — PDF 가 있을 때만 쪽 범위 칸이 보인다
        p.openImportModal(DIR);
        await nsleep(400);
        const modal = document.querySelector('.a4p-import-modal');
        const input = modal.querySelector('input[type=file]:not([webkitdirectory])');
        const pagesRow = modal.querySelector('.a4p-import-pages-row');
        const pagesInput = modal.querySelector('.a4p-import-pages');
        const addFiles = async (files) => {
          const transfer = new DataTransfer();
          files.forEach((entry) => transfer.items.add(entry));
          input.files = transfer.files;
          input.dispatchEvent(new Event('change'));
          await nsleep(400);
        };
        await addFiles([new File(['쪽 범위와 상관없는 글\n'], '곁들인 글.txt')]);
        const hiddenFirst = !shown(pagesRow);
        await addFiles([new File([textPdf], '가져온 여러 쪽.pdf')]);
        check(G, '가져오기 창: PDF가 목록에 있을 때만 쪽 범위 칸이 보인다', hiddenFirst && shown(pagesRow));
        pagesInput.value = '둘째 쪽';
        clickButton(modal, '변환 시작');
        await nsleep(600);
        check(G, '가져오기 창: 잘못 적은 범위로는 시작하지 않는다', modal.querySelectorAll('.a4p-import-item[data-state="waiting"]').length === 2 && hasNotice('PDF 쪽 범위'));
        // 쪽수를 넘는 범위로 실패하면 → 범위를 고쳐 「다시 시도」할 수 있어야 한다
        pagesInput.value = '9';
        clickButton(modal, '변환 시작');
        await importFinished(modal, 90000);
        const failedRow = modal.querySelector('.a4p-import-item[data-state="failed"]');
        check(
          G,
          '가져오기 창: 범위가 쪽수를 넘어 실패해도 쪽 범위 칸은 열려 있다',
          !!failedRow && failedRow.textContent.includes('모두 3쪽입니다') && !pagesInput.disabled && shown(pagesRow),
          failedRow?.textContent
        );
        pagesInput.value = '1';
        clickButton(modal, '다시 시도');
        await waitFor(
          () =>
            modal.querySelectorAll('.a4p-import-item[data-state="waiting"], .a4p-import-item[data-state="running"], .a4p-import-item[data-state="failed"]').length === 0 &&
            (modal.querySelector('.a4p-import-summary')?.textContent || '').startsWith('가져오기 완료'),
          90000,
          400
        );
        const imported = await noteText('가져온 여러 쪽 (1쪽)');
        check(G, '가져오기 창: 범위를 고쳐 다시 시도하면 PDF는 그 쪽만, 다른 파일은 그대로 변환된다', imported.includes('ALPHA') && !imported.includes('BRAVO') && (await noteText('곁들인 글')).includes('쪽 범위와 상관없는 글'), imported.slice(0, 80));
        clickButton(modal.closest('.modal'), '닫기') || pressEscape();
        await nsleep(300);
      } finally {
        p.settings.conversionEngine = 'local';
        await closeModals();
        closeTestTabs();
      }
    }

    // ══ 사진 여러 장을 한 노트로 ══
    if (wants('photos')) {
      const G = '사진 합치기';
      const DIR = `${ROOT}/사진 합치기`;
      await app.vault.createFolder(DIR);
      // 원본 삭제를 켜 둔다 — 합칠 때는 원본 그림을 지우면 안 된다
      Object.assign(p.settings, TEST_SETTINGS, { deleteOriginal: true });
      // 이름순(숫자는 숫자로): 1 → 2 → 3 → 10. 3번은 글이 없는 그림
      const photos = [
        { name: '합칠 사진 10.jpg', type: 'image/jpeg', lines: ['열째 사진입니다', '축복을 선언합니다'] },
        { name: '합칠 사진 2.png', type: 'image/png', lines: ['둘째 사진입니다', '회개의 기도를 드립니다'] },
        { name: '합칠 사진 3.png', type: 'image/png', lines: [] },
        { name: '합칠 사진 1.jpg', type: 'image/jpeg', lines: ['첫째 사진입니다', '감사의 찬송을 부릅니다'] },
      ];
      for (const photo of photos) {
        photo.bytes = await canvasBytes(drawLines(photo.lines), photo.type, 0.92);
      }
      try {
        p.openImportModal(DIR);
        await nsleep(400);
        const modal = document.querySelector('.a4p-import-modal');
        const input = modal.querySelector('input[type=file]:not([webkitdirectory])');
        const mergeBox = modal.querySelector('.a4p-import-merge');
        const mergeName = modal.querySelector('.a4p-import-merge-name');
        const addFiles = async (files) => {
          const transfer = new DataTransfer();
          files.forEach((entry) => transfer.items.add(entry));
          input.files = transfer.files;
          input.dispatchEvent(new Event('change'));
          await nsleep(500);
        };
        await addFiles([new File([photos[0].bytes], photos[0].name), new File(['사진과 함께 넣은 글\n'], '함께 넣은 글.txt')]);
        const hiddenWithOne = !shown(mergeBox.closest('.a4p-import-row'));
        await addFiles(photos.slice(1).map((photo) => new File([photo.bytes], photo.name)));
        check(G, '그림이 2장 이상일 때만 합치기 칸이 보인다', hiddenWithOne && shown(mergeBox.closest('.a4p-import-row')) && mergeBox.closest('label').textContent.includes('4장'), mergeBox.closest('label').textContent);
        mergeBox.checked = true;
        mergeBox.dispatchEvent(new Event('change'));
        await nsleep(200);
        check(G, '합친 노트 이름은 이름순 첫 그림 이름으로 미리 채운다', shown(mergeName.closest('.a4p-import-row')) && mergeName.value === '합칠 사진 1', mergeName.value);
        mergeName.value = '주일 사진 묶음';
        mergeName.dispatchEvent(new Event('input'));
        modal.querySelector('input[type=checkbox]').checked = true; // 원본도 함께 넣기
        clickButton(modal, '변환 시작');
        const finished = await importFinished(modal, 5 * 60 * 1000);
        const summary = modal.querySelector('.a4p-import-summary')?.textContent || '';
        check(G, '끝까지 변환된다', finished && summary.includes('성공 5개'), summary);
        const merged = (await readNote(`${DIR}/주일 사진 묶음.md`)) || '';
        // 윈도우 내장 OCR 은 굵은 글씨의 「사」를 「지」로 읽기도 해(감사 → 감지) 두 엔진이 모두 바로 읽는 낱말로 차례를 본다
        const order = ['찬송', '기도', '선언'].map((word) => merged.indexOf(word));
        check(G, '사진의 글을 이름순(1·2·10)으로 한 노트에 잇는다', order.every((at) => at >= 0) && order[0] < order[1] && order[1] < order[2], `위치 ${order.join(', ')}`);
        const links = await brokenImageLinks(`${DIR}/주일 사진 묶음.md`);
        check(G, '사진마다 원본 그림을 넣는다(글자 없는 사진은 그림만)', links.total === 4 && links.broken.length === 0 && exists(`${DIR}/주일 사진 묶음/photo_003.jpg`), `그림 링크 ${links.total}개, 깨진 것 ${links.broken.length}개`);
        const rows = Array.from(modal.querySelectorAll('.a4p-import-item')).map((row) => ({
          name: row.querySelector('.a4p-import-item-name').firstChild.textContent,
          state: row.getAttribute('data-state'),
          status: row.querySelector('.a4p-import-item-status').textContent,
        }));
        const photoRows = rows.filter((row) => row.name.startsWith('합칠 사진'));
        check(G, '합친 사진은 줄마다 어느 노트로 갔는지 보여 준다', photoRows.length === 4 && photoRows.every((row) => row.state === 'ok' && row.status.includes('「주일 사진 묶음」 노트로 합침')), photoRows.map((row) => row.status).join(' | '));
        check(G, '글자를 찾지 못한 사진을 알린다', rows.some((row) => row.status.includes('글자를 찾지 못한 1장') && row.status.includes('합칠 사진 3.png')));
        check(G, '다른 파일은 따로 변환한다', ((await readNote(`${DIR}/함께 넣은 글.md`)) || '').includes('사진과 함께 넣은 글') && !exists(`${DIR}/합칠 사진 1.md`));
        check(G, '원본도 넣기를 켜면 사진 원본을 모두 넣는다', photos.every((photo) => exists(`${DIR}/${photo.name}`)));
        clickButton(modal.closest('.modal'), '닫기') || pressEscape();
        await nsleep(300);
        await closeModals();
        closeTestTabs();

        // 볼트 안 그림 여러 장 — 이름순으로 합쳐 「첫 그림 이름 모음」
        const picked = photos.map((photo) => app.vault.getAbstractFileByPath(`${DIR}/${photo.name}`)).filter(Boolean);
        if (process.platform === 'darwin' && fs.existsSync(path.join(samples, '아이폰 사진.heic'))) {
          picked.push(await app.vault.createBinary(`${DIR}/합칠 사진 4 아이폰.heic`, bytesOf(path.join(samples, '아이폰 사진.heic'))));
        }
        const done = await p.convertImageSet(picked);
        await nsleep(400);
        const inVault = (await readNote(`${DIR}/합칠 사진 1 모음.md`)) || '';
        const vaultLinks = await brokenImageLinks(`${DIR}/합칠 사진 1 모음.md`);
        check(G, '볼트 안 그림도 「첫 그림 이름 모음」으로 합친다', done && inVault.includes('찬송') && inVault.includes('선언') && vaultLinks.total === picked.length && vaultLinks.broken.length === 0, `그림 링크 ${vaultLinks.total}/${picked.length}`);
        if (picked.length === 5) {
          check(G, '아이폰 사진(HEIC)도 함께 합친다', inVault.includes('예배') && inVault.indexOf('예배') > inVault.indexOf('기도') && inVault.indexOf('예배') < inVault.indexOf('선언'), `예배 위치 ${inVault.indexOf('예배')}`);
        }
        check(G, '원본 삭제를 켜 두어도 원본 그림은 그대로 둔다', picked.every((file) => exists(file.path)));
        const one = await p.convertImageSet(picked.slice(0, 1));
        check(G, '한 장만 고르면 합치지 않고 알린다', !one && hasNotice('2장 이상'));

        // 가져오기 창에서 합칠 차례를 ▲▼ 로 바꾸기 (0.12.0)
        Object.assign(p.settings, TEST_SETTINGS);
        p.openImportModal(`${DIR}/차례 바꾸기`);
        await nsleep(400);
        const orderModal = document.querySelector('.a4p-import-modal');
        const orderInput = orderModal.querySelector('input[type=file]:not([webkitdirectory])');
        const orderTransfer = new DataTransfer();
        // 넣는 차례는 2 → 1 → 10 (목록은 합치기를 켜면 이름순 1 → 2 → 10 으로 늘어선다)
        for (const index of [1, 3, 0]) orderTransfer.items.add(new File([photos[index].bytes], photos[index].name));
        orderInput.files = orderTransfer.files;
        orderInput.dispatchEvent(new Event('change'));
        await nsleep(500);
        const orderBox = orderModal.querySelector('.a4p-import-merge');
        orderBox.checked = true;
        orderBox.dispatchEvent(new Event('change'));
        await nsleep(200);
        const rowNames = () =>
          Array.from(orderModal.querySelectorAll('.a4p-import-item-name')).map((el) => el.firstChild.textContent);
        const sortedFirst = rowNames().join(' > ');
        check(G, '합치기를 켜면 목록이 합칠 차례(이름순)로 늘어선다', sortedFirst === '합칠 사진 1.jpg > 합칠 사진 2.png > 합칠 사진 10.jpg', sortedFirst);
        const firstRow = Array.from(orderModal.querySelectorAll('.a4p-import-item')).find((row) =>
          row.querySelector('.a4p-import-item-name').firstChild.textContent.startsWith('합칠 사진 1.')
        );
        const down = Array.from(firstRow.querySelectorAll('.a4p-import-item-move')).find((button) => button.textContent === '▼');
        down?.click();
        await nsleep(200);
        const moved = rowNames().join(' > ');
        check(
          G,
          '▼ 를 누르면 차례가 바뀌고, 목록에 보이는 차례대로 합친다고 알린다',
          moved === '합칠 사진 2.png > 합칠 사진 1.jpg > 합칠 사진 10.jpg' && orderBox.closest('label').textContent.includes('목록에 보이는 차례대로'),
          `${moved} / ${orderBox.closest('label').textContent}`
        );
        check(G, '합친 노트 이름도 바뀐 첫 사진을 따른다', orderModal.querySelector('.a4p-import-merge-name').value === '합칠 사진 2', orderModal.querySelector('.a4p-import-merge-name').value);
        clickButton(orderModal, '변환 시작');
        await importFinished(orderModal, 5 * 60 * 1000);
        const reordered = (await readNote(`${DIR}/차례 바꾸기/합칠 사진 2.md`)) || '';
        const manual = ['기도', '찬송', '선언'].map((word) => reordered.indexOf(word));
        check(G, '손으로 바꾼 차례(2·1·10)대로 한 노트에 잇는다', manual.every((at) => at >= 0) && manual[0] < manual[1] && manual[1] < manual[2], `위치 ${manual.join(', ')}`);
        clickButton(orderModal.closest('.modal'), '닫기') || pressEscape();
        await nsleep(300);
      } finally {
        await closeModals();
        closeTestTabs();
      }
      check(G, '창을 닫으면 단축키 범위가 깨끗하다', keymapClean());
    }

    // ══ Templater ══
    if (wants('templater')) {
      const G = 'Templater';
      const templater = app.plugins.plugins['templater-obsidian'];
      const folder = templater?.settings?.templates_folder?.trim();
      if (!templater || !folder) {
        log('Templater 가 없거나 템플릿 폴더가 정해지지 않아 건너뜀');
      } else {
        const TPL = `${folder}/A4P 자동 시험 템플릿.md`;
        const existing = app.vault.getAbstractFileByPath(TPL);
        if (existing) await app.vault.trash(existing, true);
        await app.vault.create(TPL, '\n\n템플릿 적용됨: <% tp.file.title %>\n');
        await nsleep(600);
        const DEST = `${ROOT}/템플릿`;
        Object.assign(p.settings, TEST_SETTINGS, { templaterTemplate: TPL });
        const watching = await app.vault.create(`${ROOT}/보던 노트.md`, '사용자가 보고 있던 노트\n');
        const userLeaf = app.workspace.getLeaf('tab');
        try {
          await userLeaf.openFile(watching);
          app.workspace.setActiveLeaf(userLeaf, { focus: true });
          await nsleep(300);
          const leaves = () => app.workspace.getLeavesOfType('markdown').length;
          const before = leaves();
          await p.runBatch([
            sourceOf(path.join(samples, '주보 광고(EUC-KR).txt'), '주보.txt', DEST),
            sourceOf(path.join(samples, '헌금 집계.tsv'), '헌금.tsv', DEST),
          ]);
          await nsleep(800);
          const applied = [];
          for (const name of ['주보', '헌금']) {
            applied.push(((await readNote(`${DEST}/${name}.md`)) || '').includes(`템플릿 적용됨: ${name}`));
          }
          check(G, '일괄 변환한 노트마다 템플릿이 적용된다', applied.every(Boolean), applied.join(','));
          check(G, '일괄 변환 뒤에도 보던 탭이 그대로다', userLeaf.view?.file?.path === watching.path && app.workspace.getActiveFile()?.path === watching.path);
          check(G, '일괄 변환 뒤 탭 수가 그대로다', leaves() === before, `${before} → ${leaves()}`);
          await p.runBatch([sourceOf(path.join(samples, '회의록(UTF-16).txt'), '회의록.txt', DEST)], { openAfterConversion: true });
          await nsleep(800);
          const single = (await readNote(`${DEST}/회의록.md`)) || '';
          check(G, '하나 변환은 새 탭 하나만 열고 본문을 지킨다', leaves() === before + 1 && single.includes('운영위원회 회의록') && single.includes('템플릿 적용됨: 회의록'), `${before} → ${leaves()}`);
        } finally {
          app.workspace.getLeavesOfType('markdown').forEach((leaf) => {
            if ((leaf.view?.file?.path || '').startsWith(ROOT + '/')) leaf.detach();
          });
          p.settings.templaterTemplate = '';
          const template = app.vault.getAbstractFileByPath(TPL);
          if (template) await app.vault.trash(template, true);
        }
      }
    }

    // ══ 창이 가려진 상태 ══
    if (wants('hidden') && win) {
      const G = '창이 가려진 상태';
      Object.assign(p.settings, TEST_SETTINGS);
      // 맥은 sips 로 만든 스캔본을 쓰고, 그 밖(윈도우)에서는 글을 그린 그림으로 스캔 PDF 를 직접 짠다
      if (!fs.existsSync(path.join(samples, '스캔본.pdf'))) {
        const sheet = drawLines(['주일 예배 안내', '수요 기도회는 저녁 일곱 시입니다']);
        fs.writeFileSync(
          path.join(samples, '스캔본.pdf'),
          makePdf([{ jpeg: await canvasBytes(sheet, 'image/jpeg', 0.92), width: sheet.width, height: sheet.height }])
        );
      }
      const DEST = `${ROOT}/가려짐`;
      win.minimize();
      await nsleep(2500);
      const hidden = document.hidden;
      const started = Date.now();
      const run = p.runBatch([sourceOf(path.join(samples, '스캔본.pdf'), '가려진 스캔본.pdf', DEST)]);
      const finished = await Promise.race([run.then(() => true), nsleep(120000).then(() => false)]);
      win.showInactive();
      await nsleep(800);
      const text = (await readNote(`${DEST}/가려진 스캔본.md`)) || '';
      check(G, '창을 최소화해도 스캔 PDF 글자 인식이 끝난다', finished && text.includes('예배'), `${Math.round((Date.now() - started) / 1000)}초, 가려짐=${hidden}`);
      if (!finished) await run;
    }

    // ══ 덮어쓸 때 속성 지키기 (0.12.0) ══
    if (wants('props')) {
      const G = '속성 지키기';
      const DIR = `${ROOT}/속성 유지`;
      await app.vault.createFolder(DIR);
      Object.assign(p.settings, TEST_SETTINGS, { keepPropertiesOnOverwrite: true });
      const PROPS = '---\nworld: 분류값\ntags:\n  - 설교\n---\n';
      const source = await app.vault.create(`${DIR}/설교.txt`, '새로 변환한 본문\n');
      const plainSource = await app.vault.create(`${DIR}/광고.txt`, '새 광고 본문\n');
      /** 노트를 (다시) 만들고 속성이 색인될 때까지 기다린다 */
      const putNote = async (name, text) => {
        const notePath = `${DIR}/${name}.md`;
        const existing = app.vault.getAbstractFileByPath(notePath);
        if (existing) await app.vault.modify(existing, text);
        else await app.vault.create(notePath, text);
        const wantsProps = text.startsWith('---');
        await waitFor(() => {
          const cache = app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(notePath));
          return wantsProps ? !!cache?.frontmatter?.world : !!cache && !cache.frontmatter;
        }, 5000, 100);
      };
      const keepInput = () => document.querySelector('.modal .a4p-keep-properties-input');
      try {
        // (1) 파일 하나 — 속성 칸이 있는 노트면 체크 칸이 보이고, 켠 채 덮어쓰면 속성이 남는다
        await putNote('설교', PROPS + '예전 본문\n');
        const first = p.convertFiles([source]);
        await waitFor(() => !!document.querySelector('.a4p-existing-modal'), 6000, 100);
        const input = keepInput();
        check(G, '속성 칸이 있는 노트면 「속성은 그대로 두기」를 묻는다(처음 값 켜짐)', !!input && input.checked === true);
        clickDialogButton('덮어쓰기');
        await first;
        await nsleep(400);
        const kept = await splitNote(`${DIR}/설교.md`);
        check(
          G,
          '켠 채 덮어쓰면 속성은 남고 본문만 바뀐다',
          kept.yaml.includes('world: 분류값') && kept.yaml.includes('- 설교') && kept.body.includes('새로 변환한 본문') && !kept.text.includes('예전 본문'),
          kept.text
        );
        check(G, '속성 칸이 하나뿐이다', (kept.text.match(/^---$/gm) || []).length === 2, kept.text);
        closeTestTabs();

        // (2) 끄고 덮어쓰면 예전처럼 노트 전체를 바꾸고, 고른 값을 기억한다
        await putNote('설교', PROPS + '예전 본문\n');
        const second = p.convertFiles([source]);
        await waitFor(() => !!keepInput(), 6000, 100);
        if (keepInput()) keepInput().checked = false;
        clickDialogButton('덮어쓰기');
        await second;
        await nsleep(400);
        const replaced = (await readNote(`${DIR}/설교.md`)) || '';
        check(G, '끄고 덮어쓰면 노트 전체를 바꾼다', !replaced.includes('world:') && replaced.includes('새로 변환한 본문'), replaced);
        check(G, '고른 값을 기억한다', p.settings.keepPropertiesOnOverwrite === false);
        closeTestTabs();

        // (3) 속성 칸이 없는 노트면 묻지 않는다
        await putNote('광고', '예전 광고\n');
        const third = p.convertFiles([plainSource]);
        await waitFor(() => !!document.querySelector('.a4p-existing-modal'), 6000, 100);
        check(G, '속성 칸이 없는 노트면 체크 칸을 보이지 않는다', !keepInput());
        clickDialogButton('덮어쓰기');
        await third;
        await nsleep(300);
        closeTestTabs();

        // (4) 여러 파일 — 속성 칸이 있는 노트만 속성을 지키고, 메타데이터 기록은 그 칸에 합쳐 적는다
        Object.assign(p.settings, { keepPropertiesOnOverwrite: true, writeMetadata: true });
        await putNote('설교', PROPS + '예전 본문\n');
        await putNote('광고', '예전 광고\n');
        const batch = p.convertFiles([source, plainSource]);
        await waitFor(() => !!keepInput(), 6000, 100);
        check(G, '일괄 확인 창에도 체크 칸이 있다', !!keepInput() && keepInput().checked === true);
        clickDialogButton('모두 덮어쓰기');
        await batch;
        await nsleep(500);
        const both = await splitNote(`${DIR}/설교.md`);
        const plain = await splitNote(`${DIR}/광고.md`);
        check(
          G,
          '일괄 덮어쓰기에서도 있던 속성이 남고 원본 정보가 같은 칸에 합쳐진다',
          both.yaml.includes('world: 분류값') && both.yaml.includes('원본 파일: 설교.txt') && both.body.includes('새로 변환한 본문') && (both.text.match(/^---$/gm) || []).length === 2,
          both.text
        );
        check(G, '속성 칸이 없던 노트는 예전처럼 바뀐다', plain.body.includes('새 광고 본문') && !plain.text.includes('예전 광고'), plain.text);
        p.settings.writeMetadata = false;
        await closeModals();

        // (5) 템플릿을 쓰는 설정이어도 속성을 지킨 노트에는 템플릿을 다시 적용하지 않는다(속성 칸이 둘이 되지 않게)
        const templater = app.plugins.plugins['templater-obsidian'];
        const folder = templater?.settings?.templates_folder?.trim();
        if (!templater || !folder) {
          log('Templater 가 없어 「속성 지키기 + 템플릿」 확인은 건너뜀');
        } else {
          const TPL = `${folder}/A4P 자동 시험 속성 템플릿.md`;
          const old = app.vault.getAbstractFileByPath(TPL);
          if (old) await app.vault.trash(old, true);
          await app.vault.create(TPL, '---\n템플릿 속성: 새로 붙음\n---\n');
          await nsleep(600);
          try {
            Object.assign(p.settings, { templaterTemplate: TPL, keepPropertiesOnOverwrite: true });
            await putNote('설교', PROPS + '예전 본문\n');
            const withTemplate = p.convertFiles([source]);
            await waitFor(() => !!keepInput(), 6000, 100);
            clickDialogButton('덮어쓰기');
            await withTemplate;
            await nsleep(800);
            const note = await splitNote(`${DIR}/설교.md`);
            check(
              G,
              '속성을 지킨 노트에는 템플릿을 다시 적용하지 않는다',
              note.yaml.includes('world: 분류값') && !note.text.includes('템플릿 속성') && (note.text.match(/^---$/gm) || []).length === 2 && note.body.includes('새로 변환한 본문'),
              note.text
            );
          } finally {
            p.settings.templaterTemplate = '';
            const template = app.vault.getAbstractFileByPath(TPL);
            if (template) await app.vault.trash(template, true);
          }
        }
      } finally {
        await closeModals();
        closeTestTabs();
      }
      check(G, '창을 닫으면 단축키 범위가 깨끗하다', keymapClean());
    }

    // ══ PDF 쪽 번호 표시 (0.12.0) ══
    if (wants('pagemarks')) {
      const G = 'PDF 쪽 번호 표시';
      const DIR = `${ROOT}/쪽 표시`;
      await app.vault.createFolder(DIR);
      Object.assign(p.settings, TEST_SETTINGS, { pdfPageMarkers: true });
      const textPdf = makePdf([
        { lines: ['PAGE ONE ALPHA', 'The first page has several lines of plain text.'] },
        { lines: ['PAGE TWO BRAVO', 'The second page has several lines of plain text.'] },
        { lines: ['PAGE THREE CHARLIE', 'The third page has several lines of plain text.'] },
      ]);
      const noteText = async (name) => (await readNote(`${DIR}/${name}.md`)) || '';
      const inOrder = (text, needles) => {
        let from = 0;
        for (const needle of needles) {
          const at = text.indexOf(needle, from);
          if (at < 0) return false;
          from = at + needle.length;
        }
        return true;
      };
      try {
        const file = await app.vault.createBinary(`${DIR}/강의안.pdf`, toArrayBuffer(textPdf));
        await p.convertFiles([file]);
        await nsleep(400);
        const linked = await noteText('강의안');
        const mark = (n) => `[[${DIR}/강의안.pdf#page=${n}|— ${n}쪽 —]]`;
        check(G, '쪽마다 원본 쪽으로 가는 링크를 글 앞에 넣는다', inOrder(linked, [mark(1), 'ALPHA', mark(2), 'BRAVO', mark(3), 'CHARLIE']), linked.slice(0, 300));
        const cache = await (async () => {
          await waitFor(() => (app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(`${DIR}/강의안.md`))?.links || []).length >= 3, 5000, 100);
          return app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(`${DIR}/강의안.md`));
        })();
        const resolved = (cache?.links || []).every(
          (link) => app.metadataCache.getFirstLinkpathDest(link.link.split('#')[0], `${DIR}/강의안.md`)?.path === `${DIR}/강의안.pdf`
        );
        check(G, '쪽 링크가 원본 PDF로 이어진다', (cache?.links || []).length === 3 && resolved, JSON.stringify((cache?.links || []).map((l) => l.link)));
        closeTestTabs();

        // 일부 쪽만 — 고른 쪽에만 표시
        await p.convertPdfPages(file, '2-3');
        await nsleep(400);
        const part = await noteText('강의안 (2-3쪽)');
        check(G, '일부 쪽만 변환하면 고른 쪽에만 표시한다', inOrder(part, [mark(2), 'BRAVO', mark(3), 'CHARLIE']) && !part.includes('page=1'), part.slice(0, 200));
        closeTestTabs();

        // 원본을 지우는 설정이면 링크 대신 글자만
        const second = await app.vault.createBinary(`${DIR}/지울 원본.pdf`, toArrayBuffer(textPdf));
        p.settings.deleteOriginal = true;
        await p.convertFiles([second]);
        await nsleep(400);
        p.settings.deleteOriginal = false;
        const plain = await noteText('지울 원본');
        check(G, '원본을 지우는 설정이면 링크 없이 쪽 번호만 적는다', inOrder(plain, ['— 1쪽 —', 'ALPHA', '— 2쪽 —', 'BRAVO']) && !plain.includes('#page='), plain.slice(0, 200));
        closeTestTabs();

        // 컴퓨터에서 가져온 PDF 도 글자만
        const pdfFile = path.join(samples, '쪽 표시 가져오기.pdf');
        fs.writeFileSync(pdfFile, textPdf);
        await p.runBatch([sourceOf(pdfFile, '가져온 강의안.pdf', DIR)]);
        await nsleep(300);
        const imported = await noteText('가져온 강의안');
        check(G, '컴퓨터에서 가져온 PDF는 쪽 번호만 적는다', inOrder(imported, ['— 1쪽 —', 'ALPHA', '— 3쪽 —', 'CHARLIE']) && !imported.includes('#page='), imported.slice(0, 200));

        // 스캔 PDF — 쪽 표시 + 쪽 그림 + 읽은 글
        const scanPages = [];
        for (const lines of [
          ['첫째 쪽 은혜의 말씀', '은혜가 넘치는 아침입니다'],
          ['둘째 쪽 믿음의 걸음', '믿음으로 걸어가는 하루입니다'],
        ]) {
          const sheet = drawLines(lines);
          scanPages.push({ jpeg: await canvasBytes(sheet, 'image/jpeg', 0.92), width: sheet.width, height: sheet.height });
        }
        const scan = await app.vault.createBinary(`${DIR}/스캔 책.pdf`, toArrayBuffer(makePdf(scanPages)));
        await p.convertFiles([scan]);
        await nsleep(400);
        const scanned = await noteText('스캔 책');
        const scanMark = (n) => `[[${DIR}/스캔 책.pdf#page=${n}|— ${n}쪽 —]]`;
        const scanLinks = await brokenImageLinks(`${DIR}/스캔 책.md`);
        check(
          G,
          '스캔 PDF도 쪽 표시 · 쪽 그림 · 읽은 글 차례로 넣는다',
          inOrder(scanned, [scanMark(1), 'page_001.jpg', '은혜', scanMark(2), 'page_002.jpg', '믿음']) && scanLinks.broken.length === 0,
          scanned.slice(0, 300)
        );
        closeTestTabs();

        // 끄면 쪽 표시가 없다
        p.settings.pdfPageMarkers = false;
        const third = await app.vault.createBinary(`${DIR}/표시 없음.pdf`, toArrayBuffer(textPdf));
        await p.convertFiles([third]);
        await nsleep(400);
        const off = await noteText('표시 없음');
        check(G, '설정을 끄면 쪽 표시를 넣지 않는다', off.includes('ALPHA') && !off.includes('쪽 —'), off.slice(0, 160));
      } finally {
        p.settings.pdfPageMarkers = false;
        p.settings.deleteOriginal = false;
        await closeModals();
        closeTestTabs();
      }
    }

    // ══ 그림의 글자를 노트에 바로 넣기 (0.12.0) ══
    if (wants('imagetext')) {
      const G = '그림 글자 읽기';
      const DIR = `${ROOT}/그림 글자`;
      await app.vault.createFolder(DIR);
      await app.vault.createFolder(`${DIR}/그림 모음`);
      Object.assign(p.settings, TEST_SETTINGS);
      // 윈도우 내장 OCR 은 「사」를 「지」로 읽기도 해(사랑 → 지랑) 두 엔진이 모두 바로 읽는 낱말을 쓴다
      const sheet = drawLines(['요한복음 3:16 말씀', '하나님이 세상을 구원하셨다']);
      const png = await canvasBytes(sheet, 'image/png');
      await app.vault.createBinary(`${DIR}/말씀 카드.png`, png.buffer.slice(0));
      await app.vault.createBinary(`${DIR}/그림 모음/둘째 카드.png`, png.buffer.slice(0));
      const note = await app.vault.create(
        `${DIR}/묵상.md`,
        ['첫 줄입니다', '![[말씀 카드.png|300]]', '가운데 줄', `![둘째](${encodeURI('그림 모음/둘째 카드.png')})`, '마지막 줄', ''].join('\n')
      );
      const leaf = newTab();
      const commandId = (name) => `${PLUGIN_ID}:${name}`;
      try {
        await leaf.openFile(note, { state: { mode: 'source' } });
        app.workspace.setActiveLeaf(leaf, { focus: true });
        await nsleep(400);
        const editor = leaf.view.editor;
        const lineOf = (needle) => editor.getValue().split('\n').findIndex((line) => line.includes(needle));

        // (1) 그림이 없는 줄에서는 명령이 나오지 않는다
        editor.setCursor({ line: 0, ch: 0 });
        const command = app.commands.commands[commandId('insert-image-text-at-cursor')];
        check(G, '그림 없는 줄에서는 「이 줄의 그림」 명령이 꺼져 있다', !!command && command.editorCheckCallback(true, editor, leaf.view) === false);

        // (2) 위키 꼴 그림 — 읽은 글을 그림 아래에 넣는다
        editor.setCursor({ line: lineOf('말씀 카드.png'), ch: 3 });
        check(G, '그림 있는 줄에서는 명령이 켜진다', command.editorCheckCallback(true, editor, leaf.view) === true);
        command.editorCheckCallback(false, editor, leaf.view);
        await waitFor(() => editor.getValue().includes('구원'), 60000, 300);
        const afterFirst = editor.getValue();
        check(
          G,
          '그림에서 읽은 글을 그 그림 아래에 넣는다',
          afterFirst.indexOf('말씀 카드.png') < afterFirst.indexOf('구원') && afterFirst.indexOf('구원') < afterFirst.indexOf('가운데 줄'),
          afterFirst
        );
        check(G, '읽은 글의 성경 구절도 링크로 바꾼다', afterFirst.includes('[[요3_16]]'), afterFirst);
        check(G, '원래 있던 줄은 그대로다', afterFirst.startsWith('첫 줄입니다\n![[말씀 카드.png|300]]') && afterFirst.includes('마지막 줄'));

        // (3) 마크다운 꼴(빈칸이 %20 인 경로)도 찾는다
        const before = (editor.getValue().match(/구원/g) || []).length;
        editor.setCursor({ line: lineOf('![둘째]'), ch: 1 });
        command.editorCheckCallback(false, editor, leaf.view);
        await waitFor(() => (editor.getValue().match(/구원/g) || []).length > before, 60000, 300);
        const afterSecond = editor.getValue();
        check(
          G,
          '마크다운 꼴 그림 링크(%20 경로)도 읽는다',
          (afterSecond.match(/구원/g) || []).length === before + 1 && afterSecond.lastIndexOf('구원') > afterSecond.indexOf('![둘째]') && afterSecond.lastIndexOf('구원') < afterSecond.indexOf('마지막 줄'),
          afterSecond.slice(-200)
        );

        // (4) 클립보드 그림 — 커서 자리에 넣는다 (시험 뒤 클립보드 글은 되돌린다)
        const electron = window.require('electron');
        const savedText = electron.clipboard.readText();
        try {
          const cardSheet = drawLines(['클립보드 시험 문장', '감사와 찬양을 드립니다']);
          const card = await canvasBytes(cardSheet, 'image/png');
          electron.clipboard.writeImage(electron.nativeImage.createFromBuffer(Buffer.from(card)));
          const last = editor.lastLine();
          editor.setCursor({ line: last, ch: editor.getLine(last).length });
          app.commands.executeCommandById(commandId('paste-clipboard-image-text'));
          await waitFor(() => editor.getValue().includes('찬양'), 60000, 300);
          const pasted = editor.getValue();
          check(G, '클립보드 그림의 글자를 커서 자리에 넣는다', pasted.includes('찬양') && pasted.indexOf('찬양') > pasted.indexOf('마지막 줄'), pasted.slice(-160));

          // 그림이 없으면 까닭을 알린다
          electron.clipboard.writeText('그림이 아닌 글');
          const length = editor.getValue().length;
          app.commands.executeCommandById(commandId('paste-clipboard-image-text'));
          await waitFor(() => hasNotice('클립보드에 그림이 없습니다'), 8000, 200);
          check(G, '클립보드에 그림이 없으면 알리고 아무것도 넣지 않는다', hasNotice('클립보드에 그림이 없습니다') && editor.getValue().length === length);
        } finally {
          electron.clipboard.writeText(savedText || '');
        }
        const created = app.vault.getFiles().filter((file) => file.path.startsWith(DIR + '/'));
        check(G, '새 노트·그림 파일을 만들지 않는다', created.length === 3, created.map((file) => file.name).join(', '));
      } finally {
        // 편집 화면의 내용을 파일에 적고 닫는다
        try {
          await leaf.view?.save?.();
        } catch (e) {
          // 무시
        }
        await closeLeaf(leaf);
        closeTestTabs();
      }
    }

    // ══ 변환 뒤 옵시디언 PDF 뷰어 ══
    if (wants('viewer')) {
      const G = '변환 뒤 옵시디언';
      const pdfPath = [`${ROOT}/감시/스캔본.pdf`, `${ROOT}/쪽 범위/여러 쪽.pdf`, `${ROOT}/일괄/빈 파일.pdf`].find((candidate) => exists(candidate) && app.vault.getAbstractFileByPath(candidate).stat.size > 0);
      if (pdfPath && !document.hidden) {
        const leaf = newTab();
        await leaf.openFile(app.vault.getAbstractFileByPath(pdfPath));
        await waitFor(() => !!leaf.view?.containerEl?.querySelector('.page canvas'), 12000, 250);
        const pages = leaf.view.containerEl.querySelectorAll('.page canvas').length;
        check(G, 'PDF 뷰어가 쪽을 그린다', pages > 0, `쪽 ${pages}`);
        await closeLeaf(leaf);
      } else {
        log('PDF 뷰어 확인은 건너뜀(시험할 PDF 가 없거나 창이 가려져 있음)');
      }
      const version = globalThis.pdfjsLib?.version;
      check(G, '전역 pdf.js 를 우리 판(4.x)으로 덮어쓰지 않았다', !version || !String(version).startsWith('4.'), `pdfjsLib ${version ?? '없음'}`);
      check(G, '남은 창이 없다', document.querySelectorAll('.modal-container').length === 0);
      check(G, '단축키 범위가 깨끗하다', keymapClean());
    }
  } catch (error) {
    R.error = String(error && error.stack ? error.stack : error);
    try {
      win?.showInactive();
    } catch (e) {
      // 무시
    }
  } finally {
    try {
      await closeModals();
    } catch (e) {
      // 무시
    }
    try {
      const linterPlugin = app.plugins.plugins['obsidian-linter'];
      if (R.linterSaved && linterPlugin?.settings) Object.assign(linterPlugin.settings, R.linterSaved);
    } catch (e) {
      // 무시
    }
    R.done = true;
  }
})();
'started';
