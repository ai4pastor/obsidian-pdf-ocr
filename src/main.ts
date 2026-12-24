import { Plugin, TFile, TFolder, TAbstractFile, Menu, Notice } from 'obsidian';
import { MarkerSettings, DEFAULT_SETTINGS, MarkerSettingTab } from './settings';
import {
  BatchResultModal,
  BatchResultRow,
  MarkerOkayCancelDialog,
  MarkerBatchOverwriteDialog,
  BatchOverwriteChoice,
  PageRangeModal,
} from './modals';
import { convertBibleReferences } from './utils/bibleLinks';
import {
  ConversionReport,
  ConversionSource,
  Converter,
  ConvertOptions,
  sourceFromVaultFile,
} from './converter';
import { MistralAIConverter } from './converters/mistralaiConverter';
import {
  LEGACY_OFFICE_EXTENSIONS,
  LOCAL_DOCUMENT_EXTENSIONS,
  LOCAL_IMAGE_EXTENSIONS,
  LOCAL_TEXT_EXTENSIONS,
  LocalConverter,
} from './local/localConverter';
import { ImportModal } from './importModal';
import { hasImageAtCursor, insertTextOfImageAtCursor, pasteClipboardImageText } from './imageText';
import { isSelfWrite } from './utils/selfWrites';
import {
  applyKeepProperties,
  existingNoteHasProperties,
  noteExists,
  renameCollidingSources,
} from './utils/fileUtils';
import { cleanFolderPath } from './utils/names';
import { PageRange, parsePageRange } from './utils/pageRange';
import { sleep, yieldToUi } from './utils/yield';

// Mistral OCR 이 받는 형식 (이 밖의 형식은 Mistral 엔진을 골라도 로컬로 변환)
const MISTRAL_EXTENSIONS = ['pdf', 'docx', 'doc', 'pptx', 'ppt', 'png', 'jpg', 'jpeg'];
// 메뉴·감시 폴더·가져오기 창이 받는 전체 형식
const CONVERTIBLE_EXTENSIONS = [
  ...new Set([
    ...LOCAL_DOCUMENT_EXTENSIONS,
    ...LOCAL_IMAGE_EXTENSIONS,
    ...LOCAL_TEXT_EXTENSIONS,
    ...LEGACY_OFFICE_EXTENSIONS,
  ]),
];

/** 감시 폴더: 파일 크기를 재는 간격과, 다 들어왔다고 보기까지 기다리는 한도 */
const WATCH_POLL_MS = 750;
const WATCH_MAX_POLLS = 160; // 약 2분
/** 크기가 이만큼 연속으로 같아야 다 들어온 것으로 본다(약 3초) */
const WATCH_STABLE_POLLS = 3;
/** 변환 뒤 이만큼 지나 파일이 더 커졌는지 다시 본다 — 복사가 중간에 오래 멈췄다 이어진 경우 */
const WATCH_RECHECK_MS = 6000;

export interface BatchItemResult {
  source: ConversionSource;
  status: 'ok' | 'failed' | 'skipped' | 'cancelled';
  error?: string;
  notes: string[];
}

export interface BatchRunOptions {
  /** 파일이 하나일 때 변환한 노트를 열지 */
  openAfterConversion?: boolean;
  /** true 를 돌려주면 남은 파일을 그만둔다(지금 변환 중인 파일은 끝까지 한다) */
  isCancelled?: () => boolean;
  onItemStart?: (index: number, source: ConversionSource) => void;
  onItemStatus?: (index: number, message: string) => void;
  /** 변환 직후 덧붙일 일(원본 함께 넣기 등) — 알릴 말이 있으면 돌려준다 */
  afterItem?: (index: number, source: ConversionSource, ok: boolean) => Promise<string | undefined>;
  onItemDone?: (index: number, result: BatchItemResult) => void;
}

export default class Marker extends Plugin {
  settings: MarkerSettings;
  // 변환기 두 가지 — 파일 형식과 설정(conversionEngine)에 따라 고른다
  localConverter: LocalConverter = new LocalConverter();
  mistralConverter: MistralAIConverter = new MistralAIConverter();

  // 변환 대기열 — 어디서 시작한 변환이든 한 번에 하나씩 차례로 돈다
  private queueTail: Promise<unknown> = Promise.resolve();
  private queuedJobs = 0;
  // 감시 폴더에서 다 들어오기를 기다리는 파일
  private watchPending = new Set<string>();
  // 열려 있는 가져오기 창 — 플러그인을 끄면 함께 닫는다
  private importModal: ImportModal | null = null;

  async onload() {
    await this.loadSettings();
    this.addCommands();
    this.addSettingTab(new MarkerSettingTab(this.app, this));
    this.registerFileMenuEvents();
    this.registerWatchFolder();
    this.addRibbonIcon('folder-input', '컴퓨터에서 가져와 변환 (A4P 문서 변환)', () => {
      this.openImportModal();
    });
  }

  // ── 대기열 ────────────────────────────────────────────────────

  /** 변환 일을 대기열 끝에 건다 — 앞선 변환이 끝나야 시작한다 */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    this.queuedJobs++;
    const run = this.queueTail.then(job, job);
    this.queueTail = run.then(
      () => undefined,
      () => undefined
    );
    return run.finally(() => {
      this.queuedJobs--;
    });
  }

  /** 지금 돌고 있거나 기다리는 변환이 있는가 */
  public isBusy(): boolean {
    return this.queuedJobs > 0;
  }

  // ── 감시 폴더 ─────────────────────────────────────────────────

  private registerWatchFolder() {
    // onLayoutReady 이후 등록 — 볼트 초기 로딩 시 모든 파일에 대해 create가 발생하기 때문
    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(
        this.app.vault.on('create', (file: TAbstractFile) => {
          this.handleWatchedFileCreate(file);
        })
      );
    });
  }

  /** 감시 폴더 목록(다듬은 경로, 겹침 없음) — 옛 설정(watchFolder 하나)도 함께 본다 */
  public getWatchFolderList(): string[] {
    const list = [...(this.settings.watchFolders ?? []), this.settings.watchFolder ?? '']
      .map((folder) => cleanFolderPath(folder || ''))
      .filter(Boolean);
    return [...new Set(list)];
  }

  /** 감시 폴더 목록 바꾸기 — 첫 폴더는 옛 판과 맞추려고 watchFolder 에도 적는다 */
  public setWatchFolderList(folders: string[]): void {
    const list = [...new Set(folders.map((folder) => cleanFolderPath(folder || '')).filter(Boolean))];
    this.settings.watchFolders = list;
    this.settings.watchFolder = list[0] ?? '';
  }

  /** 이 파일이 감시 대상인가 — 감시 폴더 바로 안이거나, 「하위 폴더도 감시」를 켰으면 그 아래 어디든 */
  private isInWatchFolder(file: TFile): boolean {
    const parent = file.parent?.path ?? '';
    const deep = !!this.settings.watchSubfolders;
    return this.getWatchFolderList().some(
      (folder) => parent === folder || (deep && parent.startsWith(folder + '/'))
    );
  }

  private handleWatchedFileCreate(file: TAbstractFile) {
    if (!(file instanceof TFile) || !this.isValidFile(file)) return;
    // 이 플러그인이 만든 파일(추출 이미지·함께 넣은 원본)은 무시 — 무한 루프·중복 과금 방지
    if (isSelfWrite(file.path)) return;
    // 감시 폴더의 파일만 대상
    if (!this.isInWatchFolder(file)) return;
    if (this.watchPending.has(file.path)) return;

    const path = file.path;
    this.watchPending.add(path);
    new Notice(`감시 폴더: ${file.name} 자동 변환을 시작합니다`);
    // 외부 복사·동기화가 끝나기 전에 읽지 않도록, 파일 크기가 멈출 때까지 기다린다
    void this.waitUntilStable(path)
      .then((stable) => {
        // 기다리는 동안 삭제·이동됐을 수 있으므로 다시 확인
        const current = this.app.vault.getAbstractFileByPath(path);
        if (!(current instanceof TFile)) return;
        if (!stable) {
          new Notice(
            `감시 폴더: ${current.name} 파일이 다 들어오지 않아 변환하지 않았습니다. 다 들어온 뒤 우클릭으로 변환해 주세요.`,
            10000
          );
          return;
        }
        return this.convertWatchedFile(current);
      })
      .catch((error) => console.error('[A4P 문서 변환] 감시 폴더 변환 오류:', error))
      .finally(() => this.watchPending.delete(path));
  }

  /**
   * 감시 폴더 파일 변환. 복사가 중간에 몇 초 멈췄다 이어지면 덜 들어온 파일을 변환할 수 있으므로,
   * 변환 뒤 잠시 있다가 파일이 더 커졌는지 보고, 커졌으면 다 들어오기를 기다려 다시 변환한다(노트는 덮어쓴다).
   */
  private async convertWatchedFile(file: TFile): Promise<void> {
    const path = file.path;
    const sizeOf = async (): Promise<number | null> => {
      try {
        return (await this.app.vault.adapter.stat(path))?.size ?? null;
      } catch {
        return null;
      }
    };
    const sizeBefore = await sizeOf();
    // 같은 변환 대상을 뒤의 재변환에도 쓴다 — 같은 이름 노트가 있어 「새 이름으로 만들기」를 골랐다면 그 이름을 그대로 따른다
    const source = sourceFromVaultFile(this.app, file);
    const report: ConversionReport = { notes: [] };
    if (this.isBusy()) {
      new Notice(`${source.name}: 앞선 변환이 끝나면 이어서 변환합니다`);
    }
    await this.enqueue(() => this.convertSource(source, { openAfterConversion: true, report }));
    // 같은 이름 노트를 덮어쓰지 않기로 했으면 뒤늦게 다시 변환해 덮어쓰지도 않는다
    if (report.skipped) return;

    await sleep(WATCH_RECHECK_MS);
    const current = this.app.vault.getAbstractFileByPath(path);
    if (!(current instanceof TFile)) return; // 원본 삭제 설정 등으로 이미 없음
    const sizeAfter = await sizeOf();
    if (sizeBefore === null || sizeAfter === null || sizeAfter === sizeBefore) return;
    if (!(await this.waitUntilStable(path))) return;
    const again = this.app.vault.getAbstractFileByPath(path);
    if (!(again instanceof TFile)) return;
    new Notice(`감시 폴더: ${again.name} 파일이 뒤늦게 더 들어와 다시 변환합니다`, 8000);
    source.size = again.stat.size;
    source.read = () => this.app.vault.readBinary(again);
    source.vaultFile = again;
    await this.enqueue(() =>
      this.convertSource(source, { overwriteExisting: true, openAfterConversion: false })
    );
  }

  /** 파일 크기가 0 보다 크고 WATCH_STABLE_POLLS 번 연속 같으면 다 들어온 것으로 본다 */
  private async waitUntilStable(path: string): Promise<boolean> {
    let last = -1;
    let same = 0;
    for (let i = 0; i < WATCH_MAX_POLLS; i++) {
      await sleep(WATCH_POLL_MS);
      let size: number;
      try {
        const stat = await this.app.vault.adapter.stat(path);
        if (!stat) return false; // 사라짐
        size = stat.size;
      } catch {
        return false;
      }
      if (size > 0 && size === last) {
        same++;
        if (same >= WATCH_STABLE_POLLS) return true;
      } else {
        same = 0;
      }
      last = size;
    }
    return false;
  }

  // ── 메뉴 ──────────────────────────────────────────────────────

  private registerFileMenuEvents() {
    // Register "Convert to MD" menu item for single files and folders
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu: Menu, file: TAbstractFile) => {
        if (file instanceof TFolder) {
          this.addFolderMenuItem(menu, file);
          return;
        }
        if (!(file instanceof TFile) || !this.isValidFile(file)) return;
        menu.addItem((item) => {
          item.setIcon('pdf-file');
          item.setTitle(this.getMenuItemTitle(file));
          item.setSection('action');
          item.onClick(async () => {
            await this.convertFiles([file]);
          });
        });
        if (file.extension.toLowerCase() === 'pdf') {
          menu.addItem((item) => {
            item.setIcon('scissors');
            item.setTitle('PDF 일부 쪽만 MD로 변환…');
            item.setSection('action');
            item.onClick(() => this.askPdfPages(file));
          });
        }
      })
    );

    // 편집 화면 우클릭 — 커서가 놓인 줄에 그림이 있으면 그 그림의 글자를 읽어 아래에 넣는 메뉴
    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu: Menu, editor, info) => {
        if (!hasImageAtCursor(editor)) return;
        menu.addItem((item) => {
          item.setIcon('scan-text');
          item.setTitle('이 그림의 글자를 읽어 아래에 넣기');
          item.setSection('action');
          item.onClick(() => void insertTextOfImageAtCursor(this.app, this.settings, editor, info));
        });
      })
    );

    // Register "Convert to MD" menu item for multiple selected files
    this.registerEvent(
      this.app.workspace.on('files-menu', (menu: Menu, files: TAbstractFile[]) => {
        const validFiles = files.filter(
          (file): file is TFile => file instanceof TFile && this.isValidFile(file)
        );
        if (validFiles.length === 0) return;

        menu.addItem((item) => {
          item.setIcon('files');
          item.setTitle(validFiles.length + '개 파일을 MD로 변환');
          item.setSection('action');
          item.onClick(async (): Promise<void> => {
            await this.convertFiles(validFiles);
          });
        });

        // 사진·그림을 2장 이상 골랐으면 한 노트로 합치는 메뉴도 보여 준다
        const images = validFiles.filter((file) => this.isImageExtension(file.extension));
        if (images.length >= 2) {
          menu.addItem((item) => {
            item.setIcon('image-plus');
            item.setTitle(`사진 ${images.length}장을 한 노트로 합쳐 변환`);
            item.setSection('action');
            item.onClick(async (): Promise<void> => {
              await this.convertImageSet(images);
            });
          });
        }
      })
    );
  }

  private addFolderMenuItem(menu: Menu, folder: TFolder) {
    // 볼트 밖의 파일을 이 폴더로 가져와 변환
    menu.addItem((item) => {
      item.setIcon('folder-input');
      item.setTitle('컴퓨터 파일을 이 폴더로 가져와 변환');
      item.setSection('action');
      item.onClick(() => this.openImportModal(folder.path === '/' ? '' : folder.path));
    });

    // 폴더 바로 아래의 변환 가능 파일만 대상 (하위 폴더 미포함)
    const targetFiles = folder.children.filter(
      (child): child is TFile => child instanceof TFile && this.isValidFile(child)
    );
    if (targetFiles.length === 0) return;

    menu.addItem((item) => {
      item.setIcon('files');
      item.setTitle(`폴더 내 ${targetFiles.length}개 파일을 MD로 변환`);
      item.setSection('action');
      item.onClick(() => {
        const usesMistral = this.settings.conversionEngine === 'mistral';
        new MarkerOkayCancelDialog(
          this.app,
          '폴더 일괄 변환',
          usesMistral
            ? `${targetFiles.length}개 파일을 MD로 변환합니다. Mistral API 요금이 발생할 수 있습니다. 계속할까요?`
            : `${targetFiles.length}개 파일을 이 컴퓨터에서 MD로 변환합니다(무료). 계속할까요?`,
          async (confirmed) => {
            if (confirmed) await this.convertFiles(targetFiles);
          }
        ).open();
      });
    });
  }

  /** 「컴퓨터에서 가져와 변환」 창 열기 — folderPath 를 주면 그 폴더가 넣을 곳으로 미리 들어간다 */
  public openImportModal(folderPath?: string) {
    // 창은 하나만 — 이미 열려 있으면 닫고 새로 연다
    this.importModal?.close();
    this.importModal = new ImportModal(this.app, this, folderPath);
    this.importModal.open();
  }

  // ── 변환 ──────────────────────────────────────────────────────

  /**
   * 한 묶음 안에서 결과 노트 이름이 겹치면(예: 설교.pdf 와 설교.hwp → 둘 다 설교.md)
   * 뒤의 것에 확장자를 붙여 서로 덮어쓰지 않게 한다 — "설교 (hwp).md".
   */
  public makeBasenamesUnique(sources: ConversionSource[]): void {
    const seen = new Set<string>();
    for (const source of sources) {
      const key = (basename: string) => (source.folderPath + basename).normalize('NFC').toLowerCase();
      if (seen.has(key(source.basename))) {
        let candidate = `${source.basename} (${source.extension || '파일'})`;
        for (let n = 2; seen.has(key(candidate)); n++) {
          candidate = `${source.basename} (${source.extension || '파일'} ${n})`;
        }
        source.basename = candidate;
      }
      seen.add(key(source.basename));
    }
  }

  /** 볼트 안 파일 변환 — 우클릭 메뉴·폴더 일괄·감시 폴더·명령어가 모두 여기로 온다 */
  private async convertFiles(files: TFile[]) {
    const sources = files.map((file) => sourceFromVaultFile(this.app, file));
    this.makeBasenamesUnique(sources);

    // 파일 하나는 예전처럼 알림으로 진행을 보여 주고, 같은 이름 노트가 있으면 그때 묻는다
    if (sources.length === 1) {
      await this.convertSingle(sources[0]);
      return;
    }

    // 이미 같은 이름의 MD가 있는 파일은 다이얼로그 한 번으로 일괄 처리
    const collisions = new Set(sources.filter((source) => noteExists(this.app, source)));

    let targets = sources;
    const presetResults: BatchItemResult[] = [];

    if (collisions.size > 0) {
      const hasProperties = await Promise.all(
        [...collisions].map((source) => existingNoteHasProperties(this.app, source))
      );
      const anyProperties = hasProperties.some(Boolean);
      let keepProperties = false;
      const choice = await new Promise<BatchOverwriteChoice>((resolve) =>
        new MarkerBatchOverwriteDialog(
          this.app,
          collisions.size,
          (picked, keep) => {
            keepProperties = keep;
            resolve(picked);
          },
          anyProperties ? this.settings.keepPropertiesOnOverwrite ?? true : undefined
        ).open()
      );
      if (choice === 'cancel') return;
      if (choice === 'overwrite' && anyProperties) {
        await applyKeepProperties(this.app, [...collisions], keepProperties, this.settings);
        await this.saveSettings();
      }
      // 새 이름으로 — 있던 노트는 그대로 두고 「이름 2」처럼 번호를 붙여 만든다
      if (choice === 'rename') renameCollidingSources(this.app, sources);
      if (choice === 'skip') {
        targets = sources.filter((source) => !collisions.has(source));
        for (const source of collisions) {
          presetResults.push({
            source,
            status: 'skipped',
            notes: [],
            error: '같은 이름의 노트가 이미 있음',
          });
        }
      }
    }

    if (targets.length === 0) {
      new Notice('변환할 파일이 없습니다 (모두 건너뜀)');
      return;
    }

    // 일괄 변환 — 진행 알림 하나(취소 단추 포함)로 보여 주고, 끝나면 결과를 모아 알린다
    const progress = new BatchProgressNotice(targets.length);
    if (this.isBusy()) progress.update('앞선 변환이 끝나기를 기다리는 중…');
    let results: BatchItemResult[];
    try {
      results = await this.runBatch(targets, {
        isCancelled: () => progress.cancelled,
        onItemStart: (index, source) =>
          progress.update(`(${index + 1}/${targets.length}) ${source.name} 변환 중…`),
      });
    } finally {
      progress.hide();
    }
    this.showBatchSummary([...presetResults, ...results]);
  }

  /** 변환 대상 하나를 알림으로 진행을 보여 주며 변환한다 — 같은 이름 노트가 있으면 변환기가 묻는다 */
  private async convertSingle(source: ConversionSource): Promise<boolean> {
    if (this.isBusy()) {
      new Notice(`${source.name}: 앞선 변환이 끝나면 이어서 변환합니다`);
    }
    return this.enqueue(() => this.convertSource(source, { openAfterConversion: true }));
  }

  // ── PDF 일부 쪽만 ─────────────────────────────────────────────

  /** 쪽 범위를 묻는 창을 띄우고, 받으면 그 쪽만 변환한다 */
  private askPdfPages(file: TFile) {
    if (this.settings.conversionEngine === 'mistral') {
      new Notice(
        '쪽 범위 변환은 로컬 엔진에서만 됩니다. 설정에서 변환 엔진을 「로컬」로 바꾼 뒤 다시 해 주세요.',
        8000
      );
      return;
    }
    new PageRangeModal(this.app, file.name, (range) => void this.convertPdfPages(file, range)).open();
  }

  /**
   * 볼트 안 PDF 의 일부 쪽만 변환한다. 노트는 「강의안 (10-35쪽)」처럼 따로 만들어
   * 전체 변환본을 덮어쓰지 않고, 원본 삭제 설정은 적용하지 않는다. 범위는 「10-35」 같은 글로 줘도 된다.
   */
  public async convertPdfPages(file: TFile, range: PageRange | string): Promise<boolean> {
    let pages: PageRange;
    if (typeof range === 'string') {
      const parsed = parsePageRange(range);
      if (!parsed.ok || !parsed.range) {
        new Notice(parsed.ok ? '변환할 쪽을 적어 주세요.' : `PDF 쪽 범위: ${parsed.error}`, 8000);
        return false;
      }
      pages = parsed.range;
    } else {
      pages = range;
    }
    const source = sourceFromVaultFile(this.app, file);
    source.pages = pages;
    source.basename = `${source.basename} (${pages.label}쪽)`;
    return this.convertSingle(source);
  }

  // ── 사진 여러 장을 한 노트로 ──────────────────────────────────

  private isImageExtension(extension: string): boolean {
    return LOCAL_IMAGE_EXTENSIONS.includes((extension || '').toLowerCase());
  }

  /**
   * 볼트 안 사진·그림 여러 장을 이름순으로 읽어 한 노트로 합친다.
   * 노트는 첫 그림이 있는 폴더에 「첫 그림 이름 모음」으로 만들고, 원본 그림은 지우지 않는다.
   */
  public async convertImageSet(files: TFile[]): Promise<boolean> {
    const images = files
      .filter((file) => this.isImageExtension(file.extension))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
    if (images.length < 2) {
      new Notice('한 노트로 합치려면 사진·그림을 2장 이상 골라 주세요.');
      return false;
    }
    const first = sourceFromVaultFile(this.app, images[0]);
    const source: ConversionSource = {
      name: `${images[0].name} 외 ${images.length - 1}장`,
      basename: `${first.basename} 모음`,
      extension: first.extension,
      size: images.reduce((sum, file) => sum + file.stat.size, 0),
      folderPath: first.folderPath,
      read: first.read,
      parts: images.map((file) => ({
        name: file.name,
        extension: file.extension.toLowerCase(),
        size: file.stat.size,
        read: () => this.app.vault.readBinary(file),
      })),
    };
    return this.convertSingle(source);
  }

  /**
   * 여러 파일을 차례로 변환한다(대기열을 거친다). 같은 이름 노트 확인은 부르는 쪽이 먼저 끝내야 한다.
   * 파일별 알림은 띄우지 않고, 진행·결과를 콜백으로 돌려준다.
   */
  public runBatch(sources: ConversionSource[], run: BatchRunOptions = {}): Promise<BatchItemResult[]> {
    return this.enqueue(async () => {
      const results: BatchItemResult[] = [];
      for (const [index, source] of sources.entries()) {
        if (run.isCancelled?.()) {
          const cancelled: BatchItemResult = { source, status: 'cancelled', notes: [] };
          results.push(cancelled);
          run.onItemDone?.(index, cancelled);
          continue;
        }
        run.onItemStart?.(index, source);
        const report: ConversionReport = { notes: [] };
        const ok = await this.convertSource(source, {
          overwriteExisting: true,
          openAfterConversion: sources.length === 1 && (run.openAfterConversion ?? false),
          quiet: true,
          report,
          onStatus: (message) => run.onItemStatus?.(index, message),
        });
        if (run.afterItem) {
          try {
            const note = await run.afterItem(index, source, ok);
            if (note) report.notes.push(note);
          } catch (error) {
            console.error('[A4P 문서 변환] 변환 뒤 처리 오류:', error);
          }
        }
        const result: BatchItemResult = {
          source,
          status: !ok ? 'failed' : report.skipped ? 'skipped' : 'ok',
          error: ok ? undefined : report.error || '알 수 없는 오류',
          notes: report.notes,
        };
        results.push(result);
        run.onItemDone?.(index, result);
        // 화면이 한 번 그려질 틈을 준다(진행 표시·취소 단추가 눌리게)
        await yieldToUi(20);
      }
      return results;
    });
  }

  private showBatchSummary(results: BatchItemResult[]) {
    const count = (status: BatchItemResult['status']) =>
      results.filter((result) => result.status === status).length;
    const parts = [`성공 ${count('ok')}개`];
    if (count('failed') > 0) parts.push(`실패 ${count('failed')}개`);
    if (count('skipped') > 0) parts.push(`건너뜀 ${count('skipped')}개`);
    if (count('cancelled') > 0) parts.push(`취소 ${count('cancelled')}개`);
    const summary = `일괄 변환 완료: ${parts.join(', ')}`;

    const needsDetail = results.some(
      (result) => result.status === 'failed' || (result.status === 'ok' && result.notes.length > 0)
    );
    if (!needsDetail) {
      new Notice(summary, 6000);
      return;
    }
    const rows: BatchResultRow[] = results.map((result) => ({
      name: result.source.name,
      status: result.status,
      detail: result.status === 'ok' ? result.notes.join(' ') : result.error,
    }));
    // 실패한 파일이 볼트에 그대로 있으면 그 파일들만 다시 변환할 수 있게 한다
    const retryFiles = results
      .filter((result) => result.status === 'failed')
      .map((result) => result.source.vaultFile)
      .filter((file): file is TFile => !!file && this.app.vault.getAbstractFileByPath(file.path) instanceof TFile);
    new BatchResultModal(
      this.app,
      summary,
      rows,
      retryFiles.length > 0 ? () => void this.convertFiles(retryFiles) : undefined
    ).open();
  }

  private isValidFile(file: TFile): boolean {
    // 확장자 게이트는 여기 한 곳 — 로컬(kordoc) 형식 + 이미지 + 글자 파일 + 옛 오피스(Mistral 전용·로컬은 안내)
    return this.isConvertibleExtension(file.extension);
  }

  /** 확장자로 변환 가능 여부 확인(가져오기 창에서도 쓴다) */
  public isConvertibleExtension(extension: string): boolean {
    return CONVERTIBLE_EXTENSIONS.includes((extension || '').toLowerCase());
  }

  /** 설정 화면(감시 폴더 검증)에서 쓰는 공개 확인 함수 */
  public isConvertible(file: TFile): boolean {
    return this.isValidFile(file);
  }

  /** 가져오기 창에 보여 줄 받는 형식 요약 */
  public supportedFormatSummary(): string {
    return (
      '한글(hwp·hwpx) · PDF · 워드(docx·doc) · 파워포인트(pptx·ppt) · 엑셀(xlsx·xls) · ' +
      '전자책(epub) · odt · rtf · 글자 파일(txt·csv·html) · 그림(png·jpg·webp·heic 등, 글자 인식)'
    );
  }

  /** 파일마다 쓸 변환기 — Mistral 엔진을 골랐어도 Mistral 이 못 읽는 형식(HWP 등)과 여러 장 합치기는 로컬로 */
  private getConverterFor(source: ConversionSource): Converter {
    if (
      !source.parts &&
      this.settings.conversionEngine === 'mistral' &&
      MISTRAL_EXTENSIONS.includes(source.extension)
    ) {
      return this.mistralConverter;
    }
    return this.localConverter;
  }

  private getMenuItemTitle(file: TFile): string {
    const ext = file.extension.toLowerCase();
    const titles: Record<string, string> = {
      pdf: 'PDF를 MD로 변환',
      hwp: '한글(HWP)을 MD로 변환',
      hwpx: '한글(HWPX)을 MD로 변환',
      hml: '한글(HML)을 MD로 변환',
      hwt: '한글 서식(HWT)을 MD로 변환',
      docx: 'DOCX를 MD로 변환',
      pptx: 'PPTX를 MD로 변환',
      xlsx: '엑셀(XLSX)을 MD로 변환',
      xls: '엑셀(XLS)을 MD로 변환',
      ppt: 'PPT를 MD로 변환',
      pps: 'PPT 쇼를 MD로 변환',
      pot: 'PPT 서식을 MD로 변환',
      doc: 'DOC를 MD로 변환',
      dot: '워드 서식(DOT)을 MD로 변환',
      epub: '전자책(EPUB)을 MD로 변환',
      odt: '오픈 문서(ODT)를 MD로 변환',
      ott: '오픈 문서(ODT)를 MD로 변환',
      rtf: 'RTF를 MD로 변환',
      txt: '텍스트(TXT)를 MD로 변환',
      csv: '표(CSV)를 MD로 변환',
      tsv: '표(TSV)를 MD로 변환',
      html: '웹 문서(HTML)를 MD로 변환',
      htm: '웹 문서(HTML)를 MD로 변환',
    };
    if (titles[ext]) return titles[ext];
    if (LOCAL_IMAGE_EXTENSIONS.includes(ext)) return '이미지를 MD로 변환 (OCR)';
    if (['docm', 'dotx', 'dotm'].includes(ext)) return '워드 문서를 MD로 변환';
    if (['pptm', 'ppsx', 'ppsm', 'potx', 'potm'].includes(ext)) return '파워포인트를 MD로 변환';
    if (['xlsm', 'xltx', 'xltm'].includes(ext)) return '엑셀을 MD로 변환';
    return 'MD로 변환';
  }

  /** 변환 대상 하나를 알맞은 변환기로 변환 — 반드시 대기열 안에서 부른다 */
  private async convertSource(
    source: ConversionSource,
    options?: ConvertOptions
  ): Promise<boolean> {
    const converter = this.getConverterFor(source);
    const keepBefore = this.settings.keepPropertiesOnOverwrite;
    try {
      return await converter.convert(this.app, this.settings, source, options);
    } catch (error) {
      console.error(`Conversion failed for ${source.name}:`, error);
      const message = error instanceof Error ? error.message : String(error);
      if (options?.report && !options.report.error) options.report.error = message;
      if (!options?.quiet) new Notice(`변환 실패: ${source.name} — ${message}`, 8000);
      return false;
    } finally {
      // 확인 창에서 「속성은 그대로 두기」를 바꿔 골랐으면 다음에도 그 값이 처음 값이 되게 적어 둔다
      if (this.settings.keepPropertiesOnOverwrite !== keepBefore) {
        void this.saveSettings().catch(() => undefined);
      }
    }
  }

  private addCommands() {
    this.addCommand({
      id: 'marker-convert-to-md',
      name: 'MD로 변환',
      checkCallback: (checking: boolean) => {
        const activeFile = this.app.workspace.getActiveFile();
        if (!activeFile || !this.isValidFile(activeFile)) return false;

        if (checking) return true;

        void this.convertFiles([activeFile]);
      },
    });

    this.addCommand({
      id: 'convert-pdf-pages',
      name: 'PDF 일부 쪽만 MD로 변환',
      checkCallback: (checking: boolean) => {
        const activeFile = this.app.workspace.getActiveFile();
        if (!activeFile || activeFile.extension.toLowerCase() !== 'pdf') return false;

        if (checking) return true;

        this.askPdfPages(activeFile);
      },
    });

    this.addCommand({
      id: 'import-from-computer',
      name: '컴퓨터에서 파일을 가져와 MD로 변환',
      callback: () => this.openImportModal(),
    });

    // 그림의 글자를 읽어 지금 노트에 바로 넣기 (새 노트·그림 파일을 만들지 않는다)
    this.addCommand({
      id: 'paste-clipboard-image-text',
      name: '클립보드 그림의 글자를 읽어 붙여넣기',
      editorCallback: (editor, info) => void pasteClipboardImageText(this.settings, editor, info),
    });
    this.addCommand({
      id: 'insert-image-text-at-cursor',
      name: '이 줄의 그림에서 글자를 읽어 아래에 넣기',
      editorCheckCallback: (checking, editor, info) => {
        if (!hasImageAtCursor(editor)) return false;
        if (checking) return true;
        void insertTextOfImageAtCursor(this.app, this.settings, editor, info);
      },
    });

    // 이미 존재하는 노트에도 성경 구절 wikilink 변환을 적용할 수 있는 명령
    this.addCommand({
      id: 'convert-bible-links-in-note',
      name: '현재 노트의 성경 구절을 wikilink로 변환',
      editorCallback: (editor) => {
        // 글을 골라 두었으면 고른 부분만, 아니면 노트 전체를 바꾼다
        const onlySelection = editor.somethingSelected();
        const before = onlySelection ? editor.getSelection() : editor.getValue();
        // 노트 전체일 때만 맨 위 속성 칸을 그대로 둔다
        const after = convertBibleReferences(before, { frontmatter: !onlySelection });
        if (before === after) {
          new Notice(onlySelection ? '고른 부분에 변환할 성경 구절이 없습니다' : '변환할 성경 구절이 없습니다');
          return;
        }
        const added =
          (after.match(/\[\[/g)?.length ?? 0) -
          (before.match(/\[\[/g)?.length ?? 0);
        // 링크를 감싸 편집 화면에서 링크가 안 눌리던 밑줄(<u>) 정리 수
        const unwrapped =
          (before.match(/<u>/g)?.length ?? 0) -
          (after.match(/<u>/g)?.length ?? 0);
        if (onlySelection) {
          editor.replaceSelection(after);
        } else {
          // 전체를 바꿔도 보던 자리(커서·스크롤)는 그대로 둔다
          const cursor = editor.getCursor();
          const scroll = editor.getScrollInfo();
          editor.setValue(after);
          editor.setCursor({ line: Math.min(cursor.line, editor.lastLine()), ch: 0 });
          editor.scrollTo(scroll.left, scroll.top);
        }
        const parts: string[] = [];
        if (added > 0) parts.push(`성경 구절 wikilink ${added}개 변환`);
        if (unwrapped > 0) parts.push(`링크를 감싼 밑줄 ${unwrapped}곳 정리`);
        new Notice(`${onlySelection ? '고른 부분 — ' : ''}${parts.join(' · ') || '정리'} 완료`);
      },
    });
  }

  async onunload() {
    this.importModal?.close();
    this.importModal = null;
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  /** 설정 화면의 Mistral "연결 테스트" 단추 */
  public async testConnection(silent: boolean | undefined): Promise<boolean> {
    return this.mistralConverter.testConnection(this.settings, silent);
  }
}

/** 일괄 변환 진행 알림 — 「남은 파일 취소」 단추가 달린 알림 하나를 계속 고쳐 쓴다 */
class BatchProgressNotice {
  cancelled = false;
  private notice: Notice | null = null;
  private lastText = '';

  constructor(private total: number) {
    this.update(`${total}개 파일 변환을 준비하는 중…`);
  }

  update(text: string) {
    this.lastText = text;
    const fragment = createFragment((frag) => {
      frag.createDiv({ text: this.cancelled ? `${text} (이 파일까지만 하고 멈춥니다)` : text });
      if (!this.cancelled && this.total > 1) {
        const button = frag.createEl('button', { text: '남은 파일 취소', cls: 'a4p-notice-cancel' });
        button.addEventListener('click', (evt) => {
          evt.stopPropagation(); // 알림이 눌려 닫히지 않게
          this.cancelled = true;
          this.update(this.lastText);
        });
      }
    });
    // 사용자가 알림을 눌러 닫았으면 새로 띄운다
    if (!this.notice || !this.notice.noticeEl.isConnected) {
      this.notice = new Notice(fragment, 0);
    } else {
      this.notice.setMessage(fragment);
    }
  }

  hide() {
    this.notice?.hide();
    this.notice = null;
  }
}
