import { App, Modal } from 'obsidian';
import { PageRange, parsePageRange } from './utils/pageRange';

export class MarkerOkayCancelDialog extends Modal {
  result: boolean;
  title: string;
  message: string;
  onSubmit: (result: boolean) => void;

  constructor(
    app: App,
    title: string,
    message: string,
    onSubmit: (result: boolean) => void
  ) {
    super(app);
    this.onSubmit = onSubmit;
    this.title = title;
    this.message = message;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.createEl('h2', { text: this.title });
    contentEl.createEl('p', {
      text: this.message,
    });

    const buttonContainer = contentEl.createEl('div', {
      attr: { class: 'modal-button-container' },
    });
    const yesButton = buttonContainer.createEl('button', {
      text: '확인',
      attr: { class: 'mod-cta' },
    });
    yesButton.addEventListener('click', () => {
      this.result = true;
      this.onSubmit(true);
      this.close();
    });
    const noButton = buttonContainer.createEl('button', {
      text: '취소',
    });
    noButton.addEventListener('click', () => {
      this.result = false;
      this.onSubmit(false);
      this.close();
    });
  }

  onClose() {
    const { contentEl } = this;
    contentEl.empty();
  }
}

export type ExistingNoteChoice = 'overwrite' | 'rename' | 'cancel';

/**
 * 「있던 노트의 속성은 그대로 두기」 체크 칸 — 덮어쓸 노트에 속성 칸이 있을 때만 그린다.
 * 돌려주는 함수는 지금 체크 상태를 알려 준다(칸을 그리지 않았으면 늘 false).
 */
function addKeepPropertiesCheck(
  containerEl: HTMLElement,
  initial: boolean | undefined,
  many: boolean
): () => boolean {
  if (initial === undefined) return () => false;
  const label = containerEl.createEl('label', { cls: 'a4p-keep-properties' });
  const input = label.createEl('input', { attr: { type: 'checkbox' }, cls: 'a4p-keep-properties-input' });
  input.checked = initial;
  label.createSpan({
    text: many
      ? ' 덮어쓸 때 있던 노트의 속성(맨 위 칸 — 분류·태그 등)은 그대로 두기'
      : ' 덮어쓸 때 이 노트의 속성(맨 위 칸 — 분류·태그 등)은 그대로 두기',
  });
  containerEl.createEl('p', {
    cls: 'a4p-modal-hint',
    text: '켜면 본문만 새로 변환한 내용으로 바꾸고, 변환 후 템플릿은 다시 적용하지 않습니다.',
  });
  return () => input.checked;
}

// 파일 하나를 변환하는데 같은 이름의 노트가 이미 있을 때 — 덮어쓰기 / 새 이름으로 만들기 / 취소
export class ExistingNoteDialog extends Modal {
  private submitted = false;

  constructor(
    app: App,
    private notePath: string,
    /** 「새 이름으로 만들기」를 고르면 쓰게 될 이름(확장자 없음) */
    private newName: string,
    private onSubmit: (choice: ExistingNoteChoice, keepProperties: boolean) => void,
    /** 있던 노트에 속성 칸이 있으면 「속성은 그대로 두기」의 처음 값, 없으면 undefined(칸을 그리지 않는다) */
    private keepPropertiesDefault?: boolean
  ) {
    super(app);
  }

  private keepProperties: () => boolean = () => false;

  private submit(choice: ExistingNoteChoice) {
    if (this.submitted) return;
    this.submitted = true;
    this.onSubmit(choice, choice === 'overwrite' && this.keepProperties());
    this.close();
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('a4p-existing-modal');
    contentEl.createEl('h2', { text: '같은 이름의 노트가 이미 있습니다' });
    contentEl.createEl('p', { text: `${this.notePath} 노트가 이미 있습니다. 어떻게 할까요?` });
    const list = contentEl.createEl('ul', { cls: 'a4p-existing-options' });
    list.createEl('li', { text: '덮어쓰기 — 있던 노트의 내용을 새로 변환한 내용으로 바꿉니다.' });
    list.createEl('li', {
      text: `새 이름으로 만들기 — 있던 노트는 그대로 두고 「${this.newName}」 노트를 새로 만듭니다.`,
    });
    this.keepProperties = addKeepPropertiesCheck(contentEl, this.keepPropertiesDefault, false);

    const buttonContainer = contentEl.createEl('div', {
      attr: { class: 'modal-button-container' },
    });
    buttonContainer
      .createEl('button', { text: '덮어쓰기', attr: { class: 'mod-cta' } })
      .addEventListener('click', () => this.submit('overwrite'));
    buttonContainer
      .createEl('button', { text: '새 이름으로 만들기' })
      .addEventListener('click', () => this.submit('rename'));
    buttonContainer
      .createEl('button', { text: '취소' })
      .addEventListener('click', () => this.submit('cancel'));
  }

  onClose() {
    this.contentEl.empty();
    // 버튼 없이 닫으면(X·ESC) 취소로 처리 — 기다리던 변환이 멈춰 서지 않게
    if (!this.submitted) {
      this.submitted = true;
      this.onSubmit('cancel', false);
    }
  }
}

export type BatchOverwriteChoice = 'overwrite' | 'rename' | 'skip' | 'cancel';

// 일괄 변환 시 이미 존재하는 MD 파일 처리를 한 번에 확인
export class MarkerBatchOverwriteDialog extends Modal {
  collisionCount: number;
  onSubmit: (choice: BatchOverwriteChoice, keepProperties: boolean) => void;
  private submitted = false;
  private keepProperties: () => boolean = () => false;

  constructor(
    app: App,
    collisionCount: number,
    onSubmit: (choice: BatchOverwriteChoice, keepProperties: boolean) => void,
    /** 덮어쓸 노트 가운데 속성 칸이 있는 것이 있으면 「속성은 그대로 두기」의 처음 값, 없으면 undefined */
    private keepPropertiesDefault?: boolean
  ) {
    super(app);
    this.collisionCount = collisionCount;
    this.onSubmit = onSubmit;
  }

  private submit(choice: BatchOverwriteChoice) {
    if (this.submitted) return;
    this.submitted = true;
    this.onSubmit(choice, choice === 'overwrite' && this.keepProperties());
    this.close();
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.createEl('h2', { text: '이미 존재하는 마크다운 파일' });
    contentEl.createEl('p', {
      text: `${this.collisionCount}개 파일은 같은 이름의 MD 파일이 이미 있습니다. 어떻게 처리할까요?`,
    });
    contentEl.createEl('p', {
      cls: 'a4p-modal-hint',
      text: '「새 이름으로 만들기」는 있던 노트를 그대로 두고 「이름 2」처럼 번호를 붙인 노트를 새로 만듭니다.',
    });
    this.keepProperties = addKeepPropertiesCheck(contentEl, this.keepPropertiesDefault, true);

    const buttonContainer = contentEl.createEl('div', {
      attr: { class: 'modal-button-container' },
    });
    buttonContainer
      .createEl('button', { text: '모두 덮어쓰기', attr: { class: 'mod-cta' } })
      .addEventListener('click', () => this.submit('overwrite'));
    buttonContainer
      .createEl('button', { text: '새 이름으로 만들기' })
      .addEventListener('click', () => this.submit('rename'));
    buttonContainer
      .createEl('button', { text: '해당 파일 건너뛰기' })
      .addEventListener('click', () => this.submit('skip'));
    buttonContainer
      .createEl('button', { text: '취소' })
      .addEventListener('click', () => this.submit('cancel'));
  }

  onClose() {
    const { contentEl } = this;
    contentEl.empty();
    // 버튼 없이 닫으면(X·ESC) 취소로 처리
    if (!this.submitted) {
      this.submitted = true;
      this.onSubmit('cancel', false);
    }
  }
}

// PDF 일부 쪽만 변환할 때 쪽 범위를 묻는 작은 창
export class PageRangeModal extends Modal {
  private submitted = false;

  constructor(
    app: App,
    private fileName: string,
    private onSubmit: (range: PageRange) => void
  ) {
    super(app);
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('a4p-pages-modal');
    contentEl.createEl('h2', { text: 'PDF 일부 쪽만 변환' });
    contentEl.createEl('p', {
      text: `${this.fileName} 에서 변환할 쪽을 적어 주세요. 노트는 「이름 (10-35쪽)」처럼 따로 만들어지고, 원본 PDF는 그대로 둡니다.`,
    });
    const input = contentEl.createEl('input', {
      cls: 'a4p-pages-input',
      attr: { type: 'text', placeholder: '예: 10-35 또는 1-3, 5, 10-12', spellcheck: 'false' },
    });
    const messageEl = contentEl.createDiv({ cls: 'a4p-pages-message' });

    const buttonContainer = contentEl.createEl('div', {
      attr: { class: 'modal-button-container' },
    });
    const submit = () => {
      const parsed = parsePageRange(input.value);
      if (!parsed.ok) {
        messageEl.setText(parsed.error);
        return;
      }
      if (!parsed.range) {
        messageEl.setText('변환할 쪽을 적어 주세요. (전체를 변환하려면 「PDF를 MD로 변환」을 쓰세요)');
        return;
      }
      this.submitted = true;
      this.close();
      this.onSubmit(parsed.range);
    };
    buttonContainer
      .createEl('button', { text: '변환', attr: { class: 'mod-cta' } })
      .addEventListener('click', submit);
    buttonContainer
      .createEl('button', { text: '취소' })
      .addEventListener('click', () => this.close());
    input.addEventListener('keydown', (evt) => {
      // 한글 입력 중의 Enter(조합 확정)는 넘긴다
      if (evt.key === 'Enter' && !evt.isComposing) {
        evt.preventDefault();
        submit();
      }
    });
    input.addEventListener('input', () => messageEl.setText(''));
    window.setTimeout(() => input.focus(), 0);
  }

  onClose() {
    this.contentEl.empty();
  }
}

export interface BatchResultRow {
  name: string;
  status: 'ok' | 'failed' | 'skipped' | 'cancelled';
  /** 실패 이유 또는 알릴 것 */
  detail?: string;
}

// 일괄 변환 결과 — 실패한 파일과 까닭, 알릴 것을 한 창에 모아 보여 준다
export class BatchResultModal extends Modal {
  /** onRetry 를 주면 실패한 파일이 있을 때 「다시 시도」 단추를 보여 준다 */
  constructor(
    app: App,
    private summary: string,
    private rows: BatchResultRow[],
    private onRetry?: () => void
  ) {
    super(app);
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('a4p-result-modal');
    contentEl.createEl('h2', { text: '변환 결과' });
    contentEl.createEl('p', { text: this.summary });

    const groups: { title: string; status: BatchResultRow['status'][]; onlyWithDetail?: boolean }[] = [
      { title: '변환하지 못한 파일', status: ['failed'] },
      { title: '변환했지만 확인할 것', status: ['ok'], onlyWithDetail: true },
      { title: '변환하지 않은 파일', status: ['skipped', 'cancelled'] },
    ];
    for (const group of groups) {
      const rows = this.rows.filter(
        (row) => group.status.includes(row.status) && (!group.onlyWithDetail || !!row.detail)
      );
      if (rows.length === 0) continue;
      contentEl.createEl('h3', { text: `${group.title} (${rows.length})` });
      const list = contentEl.createEl('ul', { cls: 'a4p-result-list' });
      for (const row of rows) {
        const item = list.createEl('li');
        item.createEl('strong', { text: row.name });
        const detail =
          row.detail ||
          (row.status === 'cancelled' ? '취소됨' : row.status === 'skipped' ? '건너뜀' : '');
        if (detail) item.createEl('div', { text: detail, cls: 'a4p-result-detail' });
      }
    }

    const buttonContainer = contentEl.createEl('div', {
      attr: { class: 'modal-button-container' },
    });
    const failed = this.rows.filter((row) => row.status === 'failed').length;
    if (this.onRetry && failed > 0) {
      const retry = this.onRetry;
      buttonContainer
        .createEl('button', { text: `실패한 ${failed}개 다시 시도` })
        .addEventListener('click', () => {
          this.close();
          retry();
        });
    }
    buttonContainer
      .createEl('button', { text: '닫기', attr: { class: 'mod-cta' } })
      .addEventListener('click', () => this.close());
  }

  onClose() {
    this.contentEl.empty();
  }
}
