import { AbstractInputSuggest, App, TFolder } from 'obsidian';

/** 텍스트 입력란에 볼트 폴더 경로 자동완성을 붙이는 서제스트 (설정 화면·가져오기 창 공용) */
export class FolderSuggest extends AbstractInputSuggest<TFolder> {
  private textInputEl: HTMLInputElement;

  constructor(app: App, inputEl: HTMLInputElement) {
    super(app, inputEl);
    this.textInputEl = inputEl;
    // AbstractInputSuggest 는 타이핑할 때만 목록을 띄운다 — 빈 칸을 클릭만 해도 전체 폴더가 보이도록 input 을 한 번 흘린다
    inputEl.addEventListener('focus', () => {
      inputEl.dispatchEvent(new Event('input'));
    });
  }

  getSuggestions(query: string): TFolder[] {
    const lowerQuery = query.toLowerCase();
    return this.app.vault
      .getAllLoadedFiles()
      .filter(
        (f): f is TFolder =>
          f instanceof TFolder && f.path !== '/' // 볼트 맨 위는 목록에서 뺀다(빈 칸이 곧 맨 위)
      )
      .filter((f) => f.path.toLowerCase().includes(lowerQuery))
      .sort((a, b) => a.path.localeCompare(b.path))
      .slice(0, 50);
  }

  renderSuggestion(folder: TFolder, el: HTMLElement) {
    el.setText(folder.path);
  }

  selectSuggestion(folder: TFolder) {
    this.textInputEl.value = folder.path;
    this.textInputEl.trigger('input'); // onChange 발화 → 설정 저장
    this.close();
  }
}
