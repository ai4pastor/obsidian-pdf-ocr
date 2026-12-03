import { Notice } from 'obsidian';
import { MarkerSettings } from 'src/settings';

export function checkSettings(settings: MarkerSettings): boolean {
  if (
    settings.extractContent !== 'text' &&
    settings.extractContent !== 'images' &&
    settings.extractContent !== 'all'
  ) {
    new Notice(
      '설정의 "추출할 콘텐츠" 값이 올바르지 않습니다. 설정 → A4P 문서 변환에서 다시 골라 주세요.'
    );
    return false;
  }
  return true;
}
