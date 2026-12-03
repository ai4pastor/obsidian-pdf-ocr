import type { ConversionResult } from '../converter';

export interface LocalConversionResult extends ConversionResult {
  /** 변환은 됐지만 사용자에게 알릴 것(OCR 꺼짐 등) */
  notes: string[];
}
