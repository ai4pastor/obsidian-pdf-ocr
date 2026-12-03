// 옛 워드(.doc, 97-2003) → .docx 바이트. 변환은 이음오피스의 doc2docx(Apache-2.0)를 쓴다.
import { LegacyDocError } from '../vendor/ieumoffice/doc2docx/errors';
import { convertLegacyDocToDocx } from '../vendor/ieumoffice/doc2docx/docx-writer';

export interface LegacyDocResult {
  docx: ArrayBuffer;
  warnings: string[];
}

export async function convertLegacyDoc(bytes: ArrayBuffer): Promise<LegacyDocResult> {
  const converted = await convertLegacyDocToDocx(new Uint8Array(bytes));
  const out = converted.docx;
  return {
    docx: out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer,
    warnings: converted.warnings,
  };
}

/** 변환기의 오류 코드를 사용자에게 보일 한국어 문장으로 */
export function describeLegacyDocError(error: unknown): string {
  if (error instanceof LegacyDocError) {
    switch (error.code) {
      case 'encrypted':
        return '암호가 걸린 워드 문서입니다. 워드에서 암호를 풀고 다시 저장한 뒤 변환해 주세요.';
      case 'unsupported_version':
        return '워드 97 이전(워드 6·95)의 아주 오래된 형식은 읽지 못합니다. 워드에서 .docx 로 다시 저장한 뒤 변환해 주세요.';
      case 'not_cfb':
      case 'missing_stream':
      case 'bad_fib':
        return '워드 97-2003(.doc) 파일이 아닙니다. 워드에서 열어 .docx 로 다시 저장한 뒤 변환해 주세요.';
      case 'limits_exceeded':
        return '워드 문서가 너무 커서 변환할 수 없습니다. 워드에서 .docx 로 다시 저장한 뒤 변환해 주세요.';
      default:
        return '워드 문서가 손상되어 읽지 못했습니다. 워드에서 열어 .docx 로 다시 저장한 뒤 변환해 주세요.';
    }
  }
  return error instanceof Error ? error.message : String(error);
}
