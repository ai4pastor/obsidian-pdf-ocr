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
      const first = p.convertFiles(files);
      let cancelled = false;
      await waitFor(() => {
        const button = document.querySelector('.notice .a4p-notice-cancel');
        // 첫 파일 변환이 시작된 뒤에 누른다(준비 중에 누르면 하나도 변환하지 않는 것이 맞다)
        if (!button || !button.closest('.notice').textContent.includes('(1/')) return false;
        button.click();
        cancelled = true;
        return true;
      }, 15000, 40);
      await first;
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
    if (wants('hidden') && win && fs.existsSync(path.join(samples, '스캔본.pdf'))) {
      const G = '창이 가려진 상태';
      Object.assign(p.settings, TEST_SETTINGS);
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

    // ══ 변환 뒤 옵시디언 PDF 뷰어 ══
    if (wants('viewer')) {
      const G = '변환 뒤 옵시디언';
      const pdfPath = [`${ROOT}/감시/스캔본.pdf`, `${ROOT}/일괄/빈 파일.pdf`].find((candidate) => exists(candidate) && app.vault.getAbstractFileByPath(candidate).stat.size > 0);
      if (pdfPath && !document.hidden) {
        const leaf = app.workspace.getLeaf('tab');
        await leaf.openFile(app.vault.getAbstractFileByPath(pdfPath));
        await waitFor(() => !!leaf.view?.containerEl?.querySelector('.page canvas'), 12000, 250);
        const pages = leaf.view.containerEl.querySelectorAll('.page canvas').length;
        check(G, 'PDF 뷰어가 쪽을 그린다', pages > 0, `쪽 ${pages}`);
        leaf.detach();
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
    R.done = true;
  }
})();
'started';
