import { App, Notice, TFile, WorkspaceLeaf } from 'obsidian';

/**
 * 지정 MD 파일에 Templater 템플릿을 적용 (모든 변환 엔진 공통).
 *
 * Templater 는 "지금 활성인 노트"에만 템플릿을 덧붙일 수 있어 대상 노트를 열어야 한다.
 * - 사용자가 보던 탭은 건드리지 않는다: 대상 노트가 이미 열려 있으면 그 탭을, 아니면 새 탭을 쓴다.
 * - keepOpen 이 false(일괄 변환)면 적용 뒤 그 탭을 닫고 보던 탭으로 돌아간다 — 파일마다 화면이 바뀌지 않게.
 */
export async function applyTemplaterTemplate(
  app: App,
  templatePath: string,
  targetPath: string,
  keepOpen = true
): Promise<void> {
  const templater = (app as any).plugins?.plugins?.['templater-obsidian'];
  if (!templater) {
    new Notice('Templater 플러그인이 설치돼 있지 않습니다');
    return;
  }

  const templateFile = app.vault.getAbstractFileByPath(templatePath);
  const targetFile = app.vault.getAbstractFileByPath(targetPath);
  if (!(templateFile instanceof TFile)) {
    new Notice(`템플릿 파일을 찾을 수 없습니다: ${templatePath}`);
    return;
  }
  if (!(targetFile instanceof TFile)) {
    new Notice(`대상 MD 파일을 찾을 수 없습니다: ${targetPath}`);
    return;
  }

  const previousLeaf: WorkspaceLeaf | null = app.workspace.getMostRecentLeaf();
  let leaf: WorkspaceLeaf | null = null;
  let openedHere = false;
  try {
    // 템플릿이 tp.file.content 등을 읽으려면 대상 파일이 활성 파일이어야 함
    leaf =
      app.workspace
        .getLeavesOfType('markdown')
        .find((candidate) => (candidate.view as any)?.file?.path === targetFile.path) ?? null;
    if (!leaf) {
      leaf = app.workspace.getLeaf('tab');
      await leaf.openFile(targetFile);
      openedHere = true;
    }
    app.workspace.setActiveLeaf(leaf, { focus: true });

    const api = templater.templater;
    if (typeof api?.append_template_to_active_file === 'function') {
      await api.append_template_to_active_file(templateFile);
    } else if (typeof api?.write_template_to_file === 'function') {
      await api.write_template_to_file(templateFile, targetFile);
    } else {
      new Notice('Templater API 호출 방식을 찾을 수 없습니다');
    }
  } catch (error: any) {
    console.error('Templater 적용 오류:', error);
    new Notice(`템플릿 적용 실패: ${error?.message || error}`);
  } finally {
    // 일괄 변환: 이번에 연 탭만 닫고(이미 열려 있던 탭은 그대로) 보던 탭으로 돌아간다
    if (!keepOpen && leaf && openedHere) {
      try {
        // 닫기 전에 편집 내용을 파일에 확실히 적는다
        const view = leaf.view as any;
        if (typeof view?.save === 'function') await view.save();
      } catch (error) {
        console.error('템플릿 적용 뒤 저장 오류:', error);
      }
      leaf.detach();
      if (previousLeaf && previousLeaf !== leaf && (previousLeaf as any).parent) {
        app.workspace.setActiveLeaf(previousLeaf, { focus: true });
      }
    }
  }
}
