import { App, Modal, Notice, Platform, TFile, TFolder } from 'obsidian';
import type Marker from './main';
import { ConversionSource } from './converter';
import { FolderSuggest } from './folder-suggest';
import { LOCAL_IMAGE_EXTENSIONS } from './local/localConverter';
import { BatchOverwriteChoice, MarkerBatchOverwriteDialog } from './modals';
import {
  applyKeepProperties,
  copyOriginalIntoVault,
  existingNoteHasProperties,
  noteExists,
  renameCollidingSources,
} from './utils/fileUtils';
import { cleanFolderPath, formatSize, sanitizeNoteName, splitFileName } from './utils/names';
import { PageRange, parsePageRange } from './utils/pageRange';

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

/** 변환 한 건 — 보통은 파일 하나, 사진을 합칠 때는 여러 장이 한 건이 된다 */
interface ImportJob {
  source: ConversionSource;
  items: ImportItem[];
}

const isImageItem = (item: ImportItem) => LOCAL_IMAGE_EXTENSIONS.includes(item.extension);
const byName = (a: ImportItem, b: ImportItem) => a.name.localeCompare(b.name, 'ko', { numeric: true });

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
  // PDF 쪽 범위 — 목록에 PDF 가 있을 때만 보인다
  private pagesRow!: HTMLElement;
  private pagesInput!: HTMLInputElement;
  // 사진 합치기 — 목록에 그림이 2장 이상일 때만 보인다
  private mergeRow!: HTMLElement;
  private mergeInput!: HTMLInputElement;
  private mergeLabelEl!: HTMLElement;
  private mergeNameRow!: HTMLElement;
  private mergeNameInput!: HTMLInputElement;
  /** 합친 노트 이름을 사용자가 직접 고쳤는가 — 고쳤으면 기본값으로 덮어쓰지 않는다 */
  private mergeNameEdited = false;
  /** 합칠 사진의 차례를 ▲▼ 로 직접 바꿨는가 — 바꾸기 전에는 이름순, 바꾼 뒤에는 목록에 보이는 차례대로 합친다 */
  private manualImageOrder = false;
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

    // ── PDF 일부 쪽만 ──
    this.pagesRow = contentEl.createDiv({ cls: 'a4p-import-row a4p-import-pages-row' });
    this.pagesRow.createEl('label', { text: 'PDF 쪽 범위', cls: 'a4p-import-label' });
    this.pagesInput = this.pagesRow.createEl('input', {
      attr: { type: 'text', placeholder: '비우면 전체 · 예: 10-35 또는 1-3, 5', spellcheck: 'false' },
      cls: 'a4p-import-pages',
    });
    this.pagesRow.createSpan({ cls: 'a4p-import-row-hint', text: '목록의 PDF에만 적용' });

    // ── 사진 여러 장을 한 노트로 ──
    this.mergeRow = contentEl.createDiv({ cls: 'a4p-import-row' });
    const mergeLabel = this.mergeRow.createEl('label', { cls: 'a4p-import-check' });
    this.mergeInput = mergeLabel.createEl('input', {
      attr: { type: 'checkbox' },
      cls: 'a4p-import-merge',
    });
    this.mergeLabelEl = mergeLabel.createSpan();
    this.mergeInput.addEventListener('change', () => {
      // 합치기를 켜면 목록의 그림을 합칠 차례(이름순)로 늘어놓아, 보이는 차례가 곧 합치는 차례가 되게 한다
      if (this.mergeInput.checked) this.sortImagesByName();
      this.render();
    });
    this.mergeNameRow = contentEl.createDiv({ cls: 'a4p-import-row' });
    this.mergeNameRow.createEl('label', { text: '합친 노트 이름', cls: 'a4p-import-label' });
    this.mergeNameInput = this.mergeNameRow.createEl('input', {
      attr: { type: 'text', spellcheck: 'false' },
      cls: 'a4p-import-merge-name',
    });
    this.mergeNameInput.addEventListener('input', () => {
      this.mergeNameEdited = this.mergeNameInput.value.trim() !== '';
    });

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

    // 합치기를 켜 둔 채 사진을 더 넣었으면 목록도 합칠 차례(이름순)로 맞춘다
    if (this.mergeInput.checked) this.sortImagesByName();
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
      if (this.phase === 'select' && this.mergeInput.checked && this.mergingImages().includes(item)) {
        // 합칠 사진의 차례 바꾸기
        for (const [label, step, hint] of [
          ['▲', -1, '앞으로'],
          ['▼', 1, '뒤로'],
        ] as const) {
          const move = row.createEl('button', {
            text: label,
            cls: 'a4p-import-item-move',
            attr: { 'aria-label': `${item.name} 합치는 차례를 ${hint}` },
          });
          move.addEventListener('click', () => this.moveImage(item, step));
        }
      }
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

  /** 합칠 수 있는 그림들(대기 중인 것, 목록에 보이는 차례) */
  private mergingImages(): ImportItem[] {
    return this.items.filter((item) => item.supported && item.state === 'waiting' && isImageItem(item));
  }

  /** 목록 안의 그림들을 이름순으로 다시 늘어놓는다(그림이 아닌 파일의 자리는 그대로) — 차례를 직접 바꾼 뒤에는 하지 않는다 */
  private sortImagesByName() {
    if (this.manualImageOrder) return;
    const sorted = this.mergingImages().sort(byName);
    let next = 0;
    this.items = this.items.map((item) =>
      item.supported && item.state === 'waiting' && isImageItem(item) ? sorted[next++] : item
    );
  }

  /** 합칠 사진 하나를 앞(-1)·뒤(+1) 그림과 자리를 바꾼다 */
  private moveImage(item: ImportItem, step: -1 | 1) {
    const images = this.mergingImages();
    const other = images[images.indexOf(item) + step];
    if (!other) return;
    const from = this.items.indexOf(item);
    const to = this.items.indexOf(other);
    this.items[from] = other;
    this.items[to] = item;
    this.manualImageOrder = true;
    this.render();
    item.rowEl?.scrollIntoView({ block: 'nearest' });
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
    // 쪽 범위·합치기는 끝난 뒤에도 「다시 시도」할 파일이 있으면 고칠 수 있다
    // (예: 쪽 범위가 쪽수를 넘어 실패한 PDF — 범위를 고쳐 다시 시도)
    const adjustable = selecting || (this.phase === 'done' && retryable > 0);
    this.pagesInput.disabled = !adjustable;
    this.mergeInput.disabled = !adjustable;
    this.mergeNameInput.disabled = !adjustable;
    if (adjustable) {
      // 이번에 변환할 파일(고르는 중이면 대기 중인 것, 끝난 뒤면 다시 시도할 것)을 보고 보임·숨김을 정한다.
      // 변환 중에는 고른 그대로 보여 준다
      const waiting = this.items.filter(
        (item) =>
          item.supported &&
          (selecting ? item.state === 'waiting' : item.state === 'failed' || item.state === 'cancelled')
      );
      this.pagesRow.toggle(waiting.some((item) => item.extension === 'pdf'));
      const images = this.orderForMerge(waiting.filter(isImageItem));
      const canMerge = images.length >= 2;
      this.mergeRow.toggle(canMerge);
      this.mergeLabelEl.setText(
        ` 사진·그림 ${images.length}장을 한 노트로 합치기 (` +
          (this.manualImageOrder ? '목록에 보이는 차례대로' : '이름순으로') +
          ' 이어 붙입니다' +
          (this.mergeInput.checked && selecting ? ' — ▲▼로 차례를 바꿀 수 있습니다' : '') +
          ')'
      );
      this.mergeNameRow.toggle(canMerge && this.mergeInput.checked);
      if (canMerge && !this.mergeNameEdited) {
        this.mergeNameInput.value = sanitizeNoteName(splitFileName(images[0].name).basename);
      }
    }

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

    const targets = this.items.filter((item) => item.supported && item.state === 'waiting');
    if (targets.length === 0) return;

    // PDF 쪽 범위 — 목록에 PDF 가 있을 때만 본다
    let pageRange: PageRange | null = null;
    if (targets.some((item) => item.extension === 'pdf') && this.pagesInput.value.trim()) {
      const parsed = parsePageRange(this.pagesInput.value);
      if (!parsed.ok) {
        new Notice(`PDF 쪽 범위: ${parsed.error}`, 8000);
        this.pagesInput.focus();
        return;
      }
      pageRange = parsed.range;
      if (pageRange && this.plugin.settings.conversionEngine === 'mistral') {
        new Notice(
          '쪽 범위 변환은 로컬 엔진에서만 됩니다. 쪽 범위를 비우거나, 설정에서 변환 엔진을 「로컬」로 바꿔 주세요.',
          8000
        );
        return;
      }
    }

    let jobs = this.buildJobs(targets, folderPath, pageRange);
    this.plugin.makeBasenamesUnique(jobs.map((job) => job.source));

    // 같은 이름의 노트가 이미 있으면 한 번만 묻는다
    const collides = (job: ImportJob) => noteExists(this.app, job.source);
    const collisionCount = jobs.filter(collides).length;
    if (collisionCount > 0) {
      const colliding = jobs.filter(collides).map((job) => job.source);
      const anyProperties = (
        await Promise.all(colliding.map((source) => existingNoteHasProperties(this.app, source)))
      ).some(Boolean);
      let keepProperties = false;
      const choice = await new Promise<BatchOverwriteChoice>((resolve) =>
        new MarkerBatchOverwriteDialog(
          this.app,
          collisionCount,
          (picked, keep) => {
            keepProperties = keep;
            resolve(picked);
          },
          anyProperties ? this.plugin.settings.keepPropertiesOnOverwrite ?? true : undefined
        ).open()
      );
      if (choice === 'cancel') return;
      if (choice === 'overwrite' && anyProperties) {
        await applyKeepProperties(this.app, colliding, keepProperties, this.plugin.settings);
      }
      // 새 이름으로 — 있던 노트는 그대로 두고 「이름 2」처럼 번호를 붙여 만든다
      if (choice === 'rename') renameCollidingSources(this.app, jobs.map((job) => job.source));
      if (choice === 'skip') {
        const kept: ImportJob[] = [];
        for (const job of jobs) {
          if (!collides(job)) {
            kept.push(job);
            continue;
          }
          for (const item of job.items) {
            item.state = 'skipped';
            item.detail = '같은 이름의 노트가 이미 있음';
          }
        }
        jobs = kept;
      }
    }

    // 고른 값을 기억해 둔다
    this.plugin.settings.importFolder = folder;
    this.plugin.settings.importKeepOriginal = keepOriginal;
    await this.plugin.saveSettings();

    this.phase = 'running';
    this.cancelRequested = false;
    this.render();
    if (jobs.length === 0) {
      this.finish();
      return;
    }
    this.summaryEl.setText(
      this.plugin.isBusy() ? '앞선 변환이 끝나기를 기다리는 중…' : `0/${jobs.length} 변환 중…`
    );

    let done = 0;
    await this.plugin.runBatch(
      jobs.map((job) => job.source),
      {
        openAfterConversion: jobs.length === 1,
        isCancelled: () => this.cancelRequested,
        onItemStart: (index) => {
          for (const item of jobs[index].items) {
            item.state = 'running';
            item.detail = '';
            this.renderItemStatus(item);
          }
          jobs[index].items[0].rowEl?.scrollIntoView({ block: 'nearest' });
          if (!this.cancelRequested) {
            this.summaryEl.setText(`${done + 1}/${jobs.length} 변환 중…`);
          }
        },
        onItemStatus: (index, message) => {
          for (const item of jobs[index].items) {
            item.detail = message;
            this.renderItemStatus(item);
          }
        },
        afterItem: async (index, _source, ok) => {
          if (!ok || !keepOriginal) return undefined;
          let failed = 0;
          for (const item of jobs[index].items) {
            try {
              const bytes = await item.incoming.read();
              await copyOriginalIntoVault(this.app, folderPath, this.originalName(item), bytes);
            } catch (error) {
              console.error('[A4P 문서 변환] 원본 넣기 실패:', error);
              failed++;
            }
          }
          if (failed === 0) return undefined;
          return jobs[index].items.length > 1
            ? `원본 ${failed}개는 볼트에 넣지 못했습니다.`
            : '원본 파일은 볼트에 넣지 못했습니다.';
        },
        onItemDone: (index, result) => {
          const job = jobs[index];
          const merged = job.items.length > 1;
          const detail =
            result.status === 'failed' ? result.error || '알 수 없는 오류' : result.notes.join(' ');
          job.items.forEach((item, position) => {
            item.state = result.status;
            // 합친 사진은 첫 장에만 알릴 것을 적고, 나머지는 어느 노트로 갔는지만 적는다
            item.detail =
              merged && result.status === 'ok'
                ? position === 0
                  ? `「${job.source.basename}」 노트로 합침 — ${detail}`
                  : `「${job.source.basename}」 노트로 합침`
                : detail;
            this.renderItemStatus(item);
          });
          done++;
        },
      }
    );
    this.finish();
  }

  /**
   * 고른 파일을 변환 건으로 묶는다. 「사진·그림을 한 노트로 합치기」를 켰고 그림이 2장 이상이면
   * 그림들은 이름순으로 한 건이 되고(목록에서 첫 그림이 있던 자리에), 나머지는 파일마다 한 건이다.
   */
  private buildJobs(targets: ImportItem[], folderPath: string, pageRange: PageRange | null): ImportJob[] {
    const images = this.mergeInput.checked ? this.orderForMerge(targets.filter(isImageItem)) : [];
    const merging = images.length >= 2 ? new Set(images) : new Set<ImportItem>();
    const jobs: ImportJob[] = [];
    let mergedAdded = false;
    for (const item of targets) {
      if (merging.has(item)) {
        if (!mergedAdded) {
          jobs.push({ source: this.toMergedSource(images, folderPath), items: images });
          mergedAdded = true;
        }
        continue;
      }
      jobs.push({ source: this.toSource(item, folderPath, pageRange), items: [item] });
    }
    return jobs;
  }

  /** 합치는 차례 — 차례를 직접 바꿨으면 목록에 보이는 대로, 아니면 이름순(숫자는 숫자 순서) */
  private orderForMerge(images: ImportItem[]): ImportItem[] {
    return this.manualImageOrder ? images : [...images].sort(byName);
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

  /** 볼트에 넣을 원본 파일 이름(다듬은 것) */
  private originalName(item: ImportItem): string {
    const cleanBase = sanitizeNoteName(splitFileName(item.name).basename);
    return item.extension ? `${cleanBase}.${item.extension}` : cleanBase;
  }

  private toSource(item: ImportItem, folderPath: string, pageRange: PageRange | null = null): ConversionSource {
    const cleanBase = sanitizeNoteName(splitFileName(item.name).basename);
    // PDF 일부 쪽만 변환하면 노트 이름에 범위를 붙인다 — 전체 변환본을 덮어쓰지 않게
    const pages = pageRange && item.extension === 'pdf' ? pageRange : undefined;
    return {
      name: this.originalName(item),
      basename: pages ? `${cleanBase} (${pages.label}쪽)` : cleanBase,
      extension: item.extension,
      size: item.incoming.size,
      folderPath,
      read: () => item.incoming.read(),
      pages,
    };
  }

  /** 사진·그림 여러 장을 한 노트로 합치는 변환 대상 */
  private toMergedSource(images: ImportItem[], folderPath: string): ConversionSource {
    const fallback = splitFileName(images[0].name).basename;
    const basename = sanitizeNoteName(this.mergeNameInput.value.trim() || fallback);
    return {
      name: `${images[0].name} 외 ${images.length - 1}장`,
      basename,
      extension: images[0].extension,
      size: images.reduce((sum, item) => sum + item.incoming.size, 0),
      folderPath,
      read: () => images[0].incoming.read(),
      parts: images.map((item) => ({
        name: item.name,
        extension: item.extension,
        size: item.incoming.size,
        read: () => item.incoming.read(),
      })),
    };
  }
}
