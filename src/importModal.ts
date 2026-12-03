import { App, Modal, Notice, Platform, TFile, TFolder } from 'obsidian';
import type Marker from './main';
import { ConversionSource, targetMdPath } from './converter';
import { FolderSuggest } from './folder-suggest';
import { BatchOverwriteChoice, MarkerBatchOverwriteDialog } from './modals';
import { copyOriginalIntoVault } from './utils/fileUtils';
import { cleanFolderPath, formatSize, sanitizeNoteName, splitFileName } from './utils/names';

/** 한 번에 받는 파일 수 상한 */
const MAX_FILES = 200;
/** 폴더를 끌어다 놓았을 때 훑는 깊이·파일 수 상한 */
const MAX_FOLDER_DEPTH = 8;
const MAX_FOLDER_SCAN = 3000;
/** 압축 파일 하나에서 꺼내는 파일의 크기 상한(풀린 크기) */
const MAX_ZIP_ENTRY_BYTES = 300 * 1024 * 1024;

/** 고른 것 하나 — 컴퓨터의 파일이거나, 압축 파일 안의 파일 */
interface Incoming {
  name: string;
  size: number;
  /** 같은 것을 두 번 넣지 않으려고 쓰는 표지 */
  key: string;
  read: () => Promise<ArrayBuffer>;
  /** 어디서 왔는지(폴더·압축 파일 이름) — 목록에 작게 보여 준다 */
  origin?: string;
}

function fromFile(file: File, origin?: string): Incoming {
  return {
    name: file.name.normalize('NFC'),
    size: file.size,
    key: `${origin ?? ''}|${file.name.normalize('NFC')}|${file.size}|${file.lastModified}`,
    read: () => file.arrayBuffer(),
    origin,
  };
}

/** 압축 파일 안의 이름 — 윈도우에서 만든 압축은 한글 이름이 EUC-KR(CP949)로 들어 있다 */
function decodeZipName(bytes: Uint8Array | string[] | Buffer): string {
  const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes as unknown as number[]);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    try {
      return new TextDecoder('euc-kr').decode(data);
    } catch {
      return new TextDecoder('utf-8').decode(data);
    }
  }
}

type ItemState = 'waiting' | 'unsupported' | 'running' | 'ok' | 'failed' | 'skipped' | 'cancelled';

interface ImportItem {
  incoming: Incoming;
  /** NFC 로 맞춘 원래 이름 */
  name: string;
  extension: string;
  supported: boolean;
  state: ItemState;
  detail: string;
  rowEl?: HTMLElement;
  statusEl?: HTMLElement;
}

const STATE_LABEL: Record<ItemState, string> = {
  waiting: '대기',
  unsupported: '지원하지 않는 형식',
  running: '변환 중…',
  ok: '완료',
  failed: '실패',
  skipped: '건너뜀',
  cancelled: '취소됨',
};

/**
 * 「컴퓨터에서 가져와 변환」 창 — 볼트 밖의 파일을 골라(또는 끌어다 놓아) 변환한 노트를 고른 폴더에 넣는다.
 * 원본 파일은 건드리지 않는다. 맥·윈도우 공통(브라우저 표준 파일 입력만 쓴다).
 */
export class ImportModal extends Modal {
  private items: ImportItem[] = [];
  private phase: 'select' | 'running' | 'done' = 'select';
  private cancelRequested = false;

  private folderInput!: HTMLInputElement;
  private keepOriginalInput!: HTMLInputElement;
  private fileInput!: HTMLInputElement;
  private folderPickInput!: HTMLInputElement;
  private pickFolderButton!: HTMLButtonElement;
  private dropZone!: HTMLElement;
  private listEl!: HTMLElement;
  private summaryEl!: HTMLElement;
  private startButton!: HTMLButtonElement;
  private pickButton!: HTMLButtonElement;
  private closeButton!: HTMLButtonElement;

  constructor(app: App, private plugin: Marker, private initialFolder?: string) {
    super(app);
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('a4p-import-modal');
    contentEl.createEl('h2', { text: '컴퓨터에서 가져와 변환' });
    contentEl.createEl('p', {
      cls: 'a4p-import-hint',
      text:
        '바탕화면·다운로드 폴더 등 볼트 밖의 파일을 골라 마크다운 노트로 바꿔 넣습니다. 원본 파일은 그대로 둡니다.',
    });

    // ── 파일 고르기·끌어다 놓기 ──
    this.dropZone = contentEl.createDiv({ cls: 'a4p-import-drop' });
    this.dropZone.createDiv({ text: '여기에 파일·폴더·압축 파일(zip)을 끌어다 놓거나', cls: 'a4p-import-drop-text' });
    const pickRow = this.dropZone.createDiv({ cls: 'a4p-import-pick-row' });
    this.pickButton = pickRow.createEl('button', { text: '파일 고르기', cls: 'mod-cta' });
    this.pickFolderButton = pickRow.createEl('button', { text: '폴더 고르기' });
    this.dropZone.createDiv({
      cls: 'a4p-import-formats',
      text: `받는 형식: ${this.plugin.supportedFormatSummary()}`,
    });

    // accept 를 걸지 않는다 — 맥에서 .hwp 같은 확장자가 회색으로 막히는 일이 있어, 모두 고르게 하고 목록에서 걸러 보여 준다
    this.fileInput = contentEl.createEl('input', {
      attr: { type: 'file', multiple: 'true', style: 'display: none;' },
    });
    this.pickButton.addEventListener('click', () => this.fileInput.click());
    this.fileInput.addEventListener('change', () => {
      void this.addIncoming(Array.from(this.fileInput.files ?? []).map((file) => fromFile(file)));
      this.fileInput.value = ''; // 같은 파일을 다시 골라도 change 가 나게
    });
    // 폴더 고르기 — 폴더 안(하위 폴더 포함)의 변환할 수 있는 파일만 받는다
    this.folderPickInput = contentEl.createEl('input', {
      attr: { type: 'file', webkitdirectory: 'true', style: 'display: none;' },
    });
    this.pickFolderButton.addEventListener('click', () => this.folderPickInput.click());
    this.folderPickInput.addEventListener('change', () => {
      const files = Array.from(this.folderPickInput.files ?? []);
      this.folderPickInput.value = '';
      const folderName = (files[0] as File & { webkitRelativePath?: string })?.webkitRelativePath?.split('/')[0];
      void this.addIncoming(
        files.map((file) => fromFile(file, folderName)),
        { fromFolder: true }
      );
    });

    this.dropZone.addEventListener('dragover', (evt) => {
      if (this.phase !== 'select') return;
      evt.preventDefault();
      this.dropZone.addClass('is-dragover');
    });
    this.dropZone.addEventListener('dragleave', () => this.dropZone.removeClass('is-dragover'));
    this.dropZone.addEventListener('drop', (evt) => {
      evt.preventDefault();
      this.dropZone.removeClass('is-dragover');
      if (this.phase !== 'select') return;
      void this.addDropped(evt.dataTransfer);
    });

    // ── 파일 목록 ──
    this.listEl = contentEl.createDiv({ cls: 'a4p-import-list' });

    // ── 넣을 폴더 ──
    const folderRow = contentEl.createDiv({ cls: 'a4p-import-row' });
    folderRow.createEl('label', { text: '넣을 폴더', cls: 'a4p-import-label' });
    this.folderInput = folderRow.createEl('input', {
      attr: { type: 'text', placeholder: '비워 두면 볼트 맨 위', spellcheck: 'false' },
      cls: 'a4p-import-folder',
    });
    this.folderInput.value = this.defaultFolder();
    new FolderSuggest(this.app, this.folderInput);
    folderRow
      .createEl('button', { text: '검증' })
      .addEventListener('click', () => this.verifyFolder());

    // ── 원본도 함께 넣기 ──
    const keepRow = contentEl.createDiv({ cls: 'a4p-import-row' });
    const keepLabel = keepRow.createEl('label', { cls: 'a4p-import-check' });
    this.keepOriginalInput = keepLabel.createEl('input', { attr: { type: 'checkbox' } });
    this.keepOriginalInput.checked = !!this.plugin.settings.importKeepOriginal;
    keepLabel.createSpan({ text: ' 원본 파일도 같은 폴더에 넣기 (끄면 변환한 노트와 그림만 넣습니다)' });

    // ── 요약·버튼 ──
    this.summaryEl = contentEl.createDiv({ cls: 'a4p-import-summary' });
    const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
    this.startButton = buttons.createEl('button', { text: '변환 시작', cls: 'mod-cta' });
    this.startButton.addEventListener('click', () => void (this.phase === 'done' ? this.retryFailed() : this.start()));
    this.closeButton = buttons.createEl('button', { text: '닫기' });
    this.closeButton.addEventListener('click', () => this.onCloseButton());

    this.render();
  }

  onClose() {
    // 변환 중에 창을 닫으면 지금 파일까지만 하고 남은 파일은 그만둔다
    if (this.phase === 'running') {
      this.cancelRequested = true;
      new Notice('가져오기 창을 닫았습니다 — 변환 중인 파일까지만 마치고 남은 파일은 그만둡니다.', 6000);
    }
    this.contentEl.empty();
  }

  // ── 폴더 ──────────────────────────────────────────────────────

  private defaultFolder(): string {
    if (this.initialFolder !== undefined) return cleanFolderPath(this.initialFolder);
    const remembered = cleanFolderPath(this.plugin.settings.importFolder || '');
    if (remembered && this.app.vault.getAbstractFileByPath(remembered) instanceof TFolder) {
      return remembered;
    }
    const active = this.app.workspace.getActiveFile();
    const parent = active?.parent?.path;
    return parent && parent !== '/' ? parent : '';
  }

  private verifyFolder() {
    const folderPath = cleanFolderPath(this.folderInput.value);
    if (!folderPath) {
      const notes = this.app.vault.getRoot().children.filter(
        (child) => child instanceof TFile && child.extension === 'md'
      ).length;
      new Notice(`✓ 볼트 맨 위에 넣습니다 — 지금 노트 ${notes}개`, 6000);
      return;
    }
    const folder = this.app.vault.getAbstractFileByPath(folderPath);
    if (folder instanceof TFolder) {
      const notes = folder.children.filter(
        (child) => child instanceof TFile && child.extension === 'md'
      ).length;
      new Notice(`✓ 폴더 확인: ${folderPath} — 지금 노트 ${notes}개`, 6000);
    } else if (folder) {
      new Notice(`"${folderPath}"은(는) 폴더가 아니라 파일입니다. 다른 이름을 골라 주세요.`, 8000);
    } else {
      new Notice(`아직 없는 폴더입니다: ${folderPath} — 변환을 시작하면 새로 만듭니다.`, 8000);
    }
  }

  // ── 파일 받기 ─────────────────────────────────────────────────

  private async addDropped(transfer: DataTransfer | null) {
    if (!transfer) return;
    // 끌어다 놓은 항목은 이 함수가 돌아가기 전에(같은 차례 안에서) 꺼내 두어야 한다
    const loose: File[] = [];
    const folders: FileSystemDirectoryEntry[] = [];
    const entries = Array.from(transfer.items ?? []);
    if (entries.length > 0) {
      for (const entry of entries) {
        if (entry.kind !== 'file') continue;
        const fsEntry = typeof entry.webkitGetAsEntry === 'function' ? entry.webkitGetAsEntry() : null;
        if (fsEntry?.isDirectory) {
          folders.push(fsEntry as FileSystemDirectoryEntry);
          continue;
        }
        const file = entry.getAsFile();
        if (file) loose.push(file);
      }
    } else {
      loose.push(...Array.from(transfer.files ?? []));
    }
    await this.addIncoming(loose.map((file) => fromFile(file)));
    for (const folder of folders) {
      const files = await this.filesInFolder(folder);
      await this.addIncoming(
        files.map((file) => fromFile(file, folder.name.normalize('NFC'))),
        { fromFolder: true }
      );
    }
  }

  /** 끌어다 놓은 폴더 안의 파일을 모은다(하위 폴더 포함, 숨김 파일 제외) */
  private async filesInFolder(root: FileSystemDirectoryEntry): Promise<File[]> {
    const out: File[] = [];
    let scanned = 0;
    const readAll = (directory: FileSystemDirectoryEntry) =>
      new Promise<FileSystemEntry[]>((resolve) => {
        const reader = directory.createReader();
        const collected: FileSystemEntry[] = [];
        const next = () =>
          reader.readEntries(
            (batch) => {
              if (batch.length === 0) resolve(collected);
              else {
                collected.push(...batch);
                next(); // 한 번에 100개씩만 주므로 빌 때까지 되풀이
              }
            },
            () => resolve(collected)
          );
        next();
      });
    const walk = async (directory: FileSystemDirectoryEntry, depth: number): Promise<void> => {
      if (depth > MAX_FOLDER_DEPTH) return;
      for (const entry of await readAll(directory)) {
        if (scanned >= MAX_FOLDER_SCAN) return;
        if (entry.name.startsWith('.')) continue;
        if (entry.isDirectory) {
          await walk(entry as FileSystemDirectoryEntry, depth + 1);
        } else if (entry.isFile) {
          scanned++;
          const file = await new Promise<File | null>((resolve) =>
            (entry as FileSystemFileEntry).file(resolve, () => resolve(null))
          );
          if (file) out.push(file);
        }
      }
    };
    await walk(root, 0);
    return out;
  }

  /** 압축 파일(zip)을 열어 안의 파일을 고른 것으로 바꾼다 — 실제 내용은 변환할 때 꺼낸다 */
  private async expandZip(archive: Incoming): Promise<Incoming[] | string> {
    try {
      const JSZip = (await import('jszip')).default;
      const zip = await JSZip.loadAsync(await archive.read(), { decodeFileName: decodeZipName });
      const out: Incoming[] = [];
      for (const entry of Object.values(zip.files)) {
        if (entry.dir) continue;
        const path = entry.name.normalize('NFC');
        const name = path.split('/').pop() || '';
        if (!name || name.startsWith('.') || path.startsWith('__MACOSX/')) continue;
        const size =
          (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
        if (size > MAX_ZIP_ENTRY_BYTES) continue;
        out.push({
          name,
          size,
          key: `${archive.key}>${path}`,
          read: () => entry.async('arraybuffer'),
          origin: archive.name,
        });
      }
      return out;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return /encrypt/i.test(message)
        ? '암호가 걸린 압축 파일이라 열 수 없습니다'
        : '압축 파일을 열지 못했습니다(손상됐거나 zip 형식이 아님)';
    }
  }

  /**
   * 고른 것을 목록에 넣는다. 압축 파일(zip)은 풀어서 안의 파일을 넣고,
   * 폴더·압축 파일에서 온 것은 변환할 수 있는 파일만 받는다(나머지는 수만 알린다).
   */
  private async addIncoming(incoming: Incoming[], options: { fromFolder?: boolean } = {}) {
    if (this.phase !== 'select' || incoming.length === 0) return;
    let duplicates = 0;
    let overflow = 0;
    let filtered = 0;
    const problems: string[] = [];

    const queue: { item: Incoming; filterUnsupported: boolean }[] = incoming
      .filter((item) => !item.name.startsWith('.'))
      .map((item) => ({ item, filterUnsupported: !!options.fromFolder }));
    for (const { item, filterUnsupported } of queue) {
      const { extension } = splitFileName(item.name);
      if (extension === 'zip' && !item.key.includes('>')) {
        // 압축 파일 안의 압축 파일은 풀지 않는다
        const inner = await this.expandZip(item);
        if (typeof inner === 'string') problems.push(`${item.name}: ${inner}`);
        else queue.push(...inner.map((entry) => ({ item: entry, filterUnsupported: true })));
        continue;
      }
      const supported = this.plugin.isConvertibleExtension(extension);
      if (!supported && filterUnsupported) {
        filtered++;
        continue;
      }
      if (this.items.some((other) => other.incoming.key === item.key)) {
        duplicates++;
        continue;
      }
      if (this.items.length >= MAX_FILES) {
        overflow++;
        continue;
      }
      this.items.push({
        incoming: item,
        name: item.name,
        extension,
        supported,
        state: supported ? 'waiting' : 'unsupported',
        detail: '',
      });
    }

    for (const problem of problems) new Notice(problem, 8000);
    if (overflow > 0) {
      new Notice(`한 번에 ${MAX_FILES}개까지 넣을 수 있습니다 — ${overflow}개는 빼고 받았습니다.`, 8000);
    } else if (filtered > 0) {
      new Notice(`변환할 수 없는 형식의 파일 ${filtered}개는 빼고 받았습니다.`, 6000);
    } else if (duplicates > 0) {
      new Notice(`이미 목록에 있는 파일 ${duplicates}개는 다시 넣지 않았습니다.`);
    }
    this.render();
  }

  // ── 화면 ──────────────────────────────────────────────────────

  private render() {
    this.listEl.empty();
    if (this.items.length === 0) {
      this.listEl.createDiv({ cls: 'a4p-import-empty', text: '아직 고른 파일이 없습니다.' });
    }
    for (const item of this.items) {
      const row = this.listEl.createDiv({ cls: 'a4p-import-item' });
      item.rowEl = row;
      const text = row.createDiv({ cls: 'a4p-import-item-text' });
      const nameEl = text.createDiv({ cls: 'a4p-import-item-name', text: item.name });
      if (item.incoming.origin) {
        nameEl.createSpan({ cls: 'a4p-import-item-origin', text: ` · ${item.incoming.origin}` });
      }
      item.statusEl = text.createDiv({ cls: 'a4p-import-item-status' });
      row.createDiv({ cls: 'a4p-import-item-size', text: formatSize(item.incoming.size) });
      if (this.phase === 'select') {
        const remove = row.createEl('button', {
          text: '빼기',
          cls: 'a4p-import-item-remove',
          attr: { 'aria-label': `${item.name} 목록에서 빼기` },
        });
        remove.addEventListener('click', () => {
          this.items = this.items.filter((other) => other !== item);
          this.render();
        });
      }
      this.renderItemStatus(item);
    }
    this.renderControls();
  }

  private renderItemStatus(item: ImportItem) {
    if (!item.rowEl || !item.statusEl) return;
    item.rowEl.setAttribute('data-state', item.state);
    const label = STATE_LABEL[item.state];
    item.statusEl.setText(item.detail ? `${label} — ${item.detail}` : label);
  }

  private renderControls() {
    const ready = this.items.filter((item) => item.supported && item.state === 'waiting').length;
    const retryable = this.items.filter((item) => item.state === 'failed' || item.state === 'cancelled').length;
    const unsupported = this.items.length - ready;
    const selecting = this.phase === 'select';

    this.dropZone.toggleClass('is-disabled', !selecting);
    this.pickButton.disabled = !selecting;
    this.pickFolderButton.disabled = !selecting;
    this.folderInput.disabled = !selecting;
    this.keepOriginalInput.disabled = !selecting;

    // 끝난 뒤에는 실패·취소한 파일이 있을 때만 「다시 시도」 단추로 남긴다
    this.startButton.style.display = this.phase === 'done' && retryable === 0 ? 'none' : '';
    this.startButton.disabled = this.phase === 'done' ? false : !selecting || ready === 0;
    this.startButton.setText(
      this.phase === 'done'
        ? `실패한 ${retryable}개 다시 시도`
        : this.phase === 'running'
        ? '변환 중…'
        : ready > 0
        ? `${ready}개 변환 시작`
        : '변환 시작'
    );
    this.closeButton.setText(this.phase === 'running' ? '남은 파일 취소' : '닫기');
    this.closeButton.disabled = this.phase === 'running' && this.cancelRequested;

    if (selecting) {
      const parts: string[] = [];
      if (ready > 0) parts.push(`변환할 파일 ${ready}개`);
      if (unsupported > 0) parts.push(`지원하지 않는 형식 ${unsupported}개(건너뜀)`);
      if (!Platform.isDesktopApp && ready > 0) {
        parts.push('이 기기에서는 글자 파일만 로컬로 변환됩니다');
      }
      this.summaryEl.setText(parts.join(' · '));
    }
  }

  private onCloseButton() {
    if (this.phase === 'running') {
      this.cancelRequested = true;
      this.summaryEl.setText('지금 변환 중인 파일까지만 마치고 멈춥니다…');
      this.renderControls();
      return;
    }
    this.close();
  }

  // ── 변환 ──────────────────────────────────────────────────────

  private async start() {
    if (this.phase !== 'select') return;
    const folder = cleanFolderPath(this.folderInput.value);
    const existing = folder ? this.app.vault.getAbstractFileByPath(folder) : null;
    if (existing && !(existing instanceof TFolder)) {
      new Notice(`"${folder}"은(는) 폴더가 아니라 파일입니다. 다른 폴더를 골라 주세요.`, 8000);
      return;
    }
    const folderPath = folder ? folder + '/' : '';
    const keepOriginal = this.keepOriginalInput.checked;

    let targets = this.items.filter((item) => item.supported && item.state === 'waiting');
    if (targets.length === 0) return;

    let sources = targets.map((item) => this.toSource(item, folderPath));
    this.plugin.makeBasenamesUnique(sources);

    // 같은 이름의 노트가 이미 있으면 한 번만 묻는다
    const collides = (source: ConversionSource) =>
      this.app.vault.getAbstractFileByPath(targetMdPath(source)) instanceof TFile;
    const collisionCount = sources.filter(collides).length;
    if (collisionCount > 0) {
      const choice = await new Promise<BatchOverwriteChoice>((resolve) =>
        new MarkerBatchOverwriteDialog(this.app, collisionCount, resolve).open()
      );
      if (choice === 'cancel') return;
      if (choice === 'skip') {
        const kept: ImportItem[] = [];
        const keptSources: ConversionSource[] = [];
        targets.forEach((item, index) => {
          if (collides(sources[index])) {
            item.state = 'skipped';
            item.detail = '같은 이름의 노트가 이미 있음';
          } else {
            kept.push(item);
            keptSources.push(sources[index]);
          }
        });
        targets = kept;
        sources = keptSources;
      }
    }

    // 고른 값을 기억해 둔다
    this.plugin.settings.importFolder = folder;
    this.plugin.settings.importKeepOriginal = keepOriginal;
    await this.plugin.saveSettings();

    this.phase = 'running';
    this.cancelRequested = false;
    this.render();
    if (targets.length === 0) {
      this.finish();
      return;
    }
    this.summaryEl.setText(
      this.plugin.isBusy() ? '앞선 변환이 끝나기를 기다리는 중…' : `0/${targets.length} 변환 중…`
    );

    let done = 0;
    await this.plugin.runBatch(sources, {
      openAfterConversion: sources.length === 1,
      isCancelled: () => this.cancelRequested,
      onItemStart: (index) => {
        const item = targets[index];
        item.state = 'running';
        item.detail = '';
        this.renderItemStatus(item);
        item.rowEl?.scrollIntoView({ block: 'nearest' });
        if (!this.cancelRequested) {
          this.summaryEl.setText(`${done + 1}/${targets.length} 변환 중…`);
        }
      },
      onItemStatus: (index, message) => {
        const item = targets[index];
        item.detail = message;
        this.renderItemStatus(item);
      },
      afterItem: async (index, source, ok) => {
        if (!ok || !keepOriginal) return undefined;
        try {
          const bytes = await targets[index].incoming.read();
          await copyOriginalIntoVault(this.app, folderPath, source.name, bytes);
          return undefined;
        } catch (error) {
          console.error('[A4P 문서 변환] 원본 넣기 실패:', error);
          return '원본 파일은 볼트에 넣지 못했습니다.';
        }
      },
      onItemDone: (index, result) => {
        const item = targets[index];
        item.state = result.status;
        item.detail = result.status === 'failed' ? result.error || '알 수 없는 오류' : result.notes.join(' ');
        this.renderItemStatus(item);
        done++;
      },
    });
    this.finish();
  }

  /** 실패했거나 취소된 파일만 다시 변환한다(이미 된 파일은 그대로 둔다) */
  private async retryFailed() {
    if (this.phase !== 'done') return;
    for (const item of this.items) {
      if (item.state === 'failed' || item.state === 'cancelled') {
        item.state = 'waiting';
        item.detail = '';
      }
    }
    this.phase = 'select';
    this.render();
    await this.start();
  }

  private finish() {
    this.phase = 'done';
    const count = (state: ItemState) => this.items.filter((item) => item.state === state).length;
    const parts = [`성공 ${count('ok')}개`];
    if (count('failed') > 0) parts.push(`실패 ${count('failed')}개`);
    const skipped = count('skipped') + count('unsupported');
    if (skipped > 0) parts.push(`건너뜀 ${skipped}개`);
    if (count('cancelled') > 0) parts.push(`취소 ${count('cancelled')}개`);
    const summary = `가져오기 완료: ${parts.join(', ')}`;
    // 창이 이미 닫혔으면(변환 중에 닫음) 알림으로 알려 준다
    if (!this.contentEl.isConnected) {
      new Notice(summary, 8000);
      return;
    }
    this.render();
    this.summaryEl.setText(summary);
  }

  private toSource(item: ImportItem, folderPath: string): ConversionSource {
    const { basename } = splitFileName(item.name);
    const cleanBase = sanitizeNoteName(basename);
    return {
      name: item.extension ? `${cleanBase}.${item.extension}` : cleanBase,
      basename: cleanBase,
      extension: item.extension,
      size: item.incoming.size,
      folderPath,
      read: () => item.incoming.read(),
    };
  }
}
