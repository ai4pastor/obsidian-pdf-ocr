import { execFile } from 'child_process';
import * as os from 'os';
import type { OcrPage } from './types';

/**
 * macOS 내장 Apple Vision 으로 OCR — 설치할 것 없음(파이썬·모델 다운로드 불필요).
 * osascript 의 JavaScript(JXA) ObjC 브리지로 VNRecognizeTextRequest 를 부른다.
 * 결과 좌표: Vision 은 왼쪽 아래 원점 → 여기서 왼쪽 위 원점으로 바꿔 돌려준다.
 */
const VISION_SCRIPT = `
ObjC.import('Foundation');
ObjC.import('Vision');
function makeRequest() {
  var r = $.VNRecognizeTextRequest.alloc.init;
  r.recognitionLevel = 0;
  r.usesLanguageCorrection = true;
  r.recognitionLanguages = $(['ko-KR', 'en-US']);
  return r;
}
function run(argv) {
  if (argv.length > 0 && argv[0] === 'A4P_CHECK_LANGUAGES') {
    var langs = [];
    try { langs = ObjC.deepUnwrap(makeRequest().supportedRecognitionLanguagesAndReturnError($())) || []; } catch (e) {}
    return JSON.stringify({ ok: true, languages: langs, korean: langs.indexOf('ko-KR') >= 0 });
  }
  var pages = [];
  for (var i = 0; i < argv.length; i++) {
    var req = makeRequest();
    var handler = $.VNImageRequestHandler.alloc.initWithURLOptions($.NSURL.fileURLWithPath(argv[i]), $({}));
    var ok = false;
    try { ok = handler.performRequestsError($([req]), $()); } catch (e) { ok = false; }
    if (!ok) { pages.push({ error: 'VISION_FAILED', lines: [] }); continue; }
    var results = req.results;
    var lines = [];
    var count = results ? results.count : 0;
    for (var j = 0; j < count; j++) {
      var obs = results.objectAtIndex(j);
      var cand = obs.topCandidates(1).firstObject;
      if (!cand) continue;
      var bb = obs.boundingBox;
      lines.push({
        text: ObjC.unwrap(cand.string),
        x: bb.origin.x,
        y: 1 - bb.origin.y - bb.size.height,
        w: bb.size.width,
        h: bb.size.height
      });
    }
    pages.push({ lines: lines });
  }
  return JSON.stringify({ ok: true, pages: pages });
}
`;

function runOsascript(args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', VISION_SCRIPT, ...args],
      { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`Apple Vision 실행 실패: ${stderr?.trim() || error.message}`));
          return;
        }
        resolve(stdout);
      }
    );
  });
}

// osascript 는 '-' 로 시작하는 인자를 자기 옵션으로 읽으므로 점검 신호는 '-' 없이 넘긴다
const CHECK_SIGNAL = 'A4P_CHECK_LANGUAGES';

export async function checkMacVision(): Promise<{ korean: boolean; languages: string[] }> {
  const out = JSON.parse(await runOsascript([CHECK_SIGNAL], 30_000));
  return { korean: !!out.korean, languages: out.languages ?? [] };
}

/** 한 번에 띄우는 글자 인식 프로세스 수 — Vision 은 한 쪽을 코어 하나로 읽으므로 나눠 돌리면 그만큼 빨리 끝난다 */
const MAX_PARALLEL = 4;

async function recognizeGroup(imagePaths: string[]): Promise<OcrPage[]> {
  const out = JSON.parse(await runOsascript(imagePaths, 60_000 + imagePaths.length * 30_000));
  const pages: OcrPage[] = (out.pages ?? []).map((p: any) => ({
    lines: Array.isArray(p.lines) ? p.lines : [],
    error: p.error,
  }));
  // 결과 수가 모자라면 빈 쪽으로 채워 순서를 지킨다
  return imagePaths.map((_, index) => pages[index] ?? { lines: [], error: 'NO_RESULT' });
}

/**
 * 그림 여러 장을 읽는다 — 들어온 순서대로 결과를 돌려준다.
 * 여러 장이면 프로세스 몇 개에 고루 나눠 함께 돌린다(8쪽 실측: 하나로 15초 → 넷으로 6초).
 */
export async function recognizeWithMacVision(imagePaths: string[]): Promise<OcrPage[]> {
  if (imagePaths.length === 0) return [];
  const cores = Math.max(1, os.cpus()?.length ?? 1);
  const workers = Math.max(1, Math.min(MAX_PARALLEL, imagePaths.length, Math.floor(cores / 2)));
  if (workers === 1) return recognizeGroup(imagePaths);
  // 이어진 쪽끼리 한 묶음 — 묶음 크기는 고르게
  const size = Math.ceil(imagePaths.length / workers);
  const groups: string[][] = [];
  for (let start = 0; start < imagePaths.length; start += size) groups.push(imagePaths.slice(start, start + size));
  // 한 프로세스가 실패해도 나머지가 끝나기를 기다린 뒤에 오류를 넘긴다(도는 중에 임시 폴더를 지우지 않게)
  const settled = await Promise.allSettled(groups.map((group) => recognizeGroup(group)));
  const failed = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failed) throw failed.reason;
  return settled.flatMap((result) => (result as PromiseFulfilledResult<OcrPage[]>).value);
}
