# 개발 볼트 자동 시험

플러그인을 실제 옵시디언(개발 볼트) 안에서 몰아 보는 시험입니다. 테스트 러너 없이 옵시디언 CLI(`obsidian eval`)만 씁니다.

```bash
npm run build
npm run dev-test -- --deploy          # 지금 빌드를 개발 볼트에 넣고 전체 시험
npm run dev-test -- --only import     # 묶음 하나만 (import,watch,batch,meta,rename,pages,photos,props,pagemarks,imagetext,templater,hidden,viewer)
npm run dev-test -- --docs ~/시험문서  # 실제 문서(hwp·hwpx·pdf·epub …)도 가져오기 시험에 넣기
npm run dev-test -- --only import --docs ~/시험문서 --docs-all   # 폴더 바로 안의 문서를 형식마다 하나가 아니라 모두
```

- 볼트 이름: `--vault <이름>` 또는 환경변수 `A4P_TEST_VAULT` (기본 `obsidian_dev_vault`). 옵시디언이 켜져 있어야 합니다.
- 시험 자료는 임시 폴더에 만들고 끝나면 지웁니다(`--keep` 으로 남김). 글자 파일·표·웹 문서는 항상 만들고,
  워드 계열은 맥 내장 `textutil`, 파워포인트·엑셀·글자 PDF는 LibreOffice(`soffice`)가 있을 때만 만듭니다.
  그림(png·jpg·webp)은 옵시디언 안에서 글을 그려 만들고, 맥에서는 `sips` 로 bmp·gif·tiff·heic·스캔 PDF도 만듭니다.
- 결과물은 볼트의 `A4P 자동 시험/` 폴더에 생깁니다(다음에 돌릴 때 이전 것은 휴지통으로 보냅니다).
- 플러그인 설정 파일(`data.json`)은 시험 전에 백업하고 끝나면 되돌립니다. 시험 중 설정은 메모리에서만 바꿉니다.

옵시디언 없이 도는 순수 함수 시험(성경 구절 링크·쪽 범위·마크다운 손질)은 따로 `npm run test:unit` 입니다(`scripts/unit-test.mjs`).

## 시험하는 것

| 묶음 | 내용 |
|---|---|
| `import` | 「컴퓨터에서 가져와 변환」 창에 모든 시험 자료를 넣고, 파일마다 기대한 결과(노트 내용·실패 까닭·그림 링크)를 확인 |
| `watch` | 감시 폴더가 플러그인이 만든 파일을 다시 변환하지 않는지, 한꺼번에·천천히 들어온 파일을 빠짐없이 한 번씩 변환하는지 |
| `batch` | 볼트 안 일괄 변환의 「남은 파일 취소」, 결과 창, 겹치는 이름, 그림 이름 |
| `meta` | 「메타데이터 기록」 — 속성에 원본 파일·형식·변환일·엔진(전자책은 책 제목·지은이)을 적는지, 속성으로 시작하는 템플릿과 한 블록으로 합쳐지는지 |
| `rename` | 같은 이름 노트가 있을 때 「새 이름으로 만들기」(일괄·파일 하나·가져오기 창), 그림 폴더 이름, 확인 창을 그냥 닫았을 때 |
| `pages` | PDF 일부 쪽만 변환 — 글자 PDF·스캔 PDF, 쪽수를 넘는 범위, Mistral 엔진 거절, 원본 유지, 가져오기 창의 쪽 범위 칸 (시험 PDF는 직접 짠다) |
| `photos` | 사진 여러 장을 한 노트로 — 이름순 잇기, 글자 없는 사진, 원본 함께 넣기, 볼트 안 그림 합치기(맥은 HEIC 포함) |
| `props` | 덮어쓸 때 「속성은 그대로 두기」 — 체크 칸이 보이는 조건, 속성 유지·본문 교체, 고른 값 기억, 일괄, 메타데이터와 한 칸으로 합치기, 속성을 지키면 템플릿을 다시 적용하지 않기 |
| `pagemarks` | 「PDF 쪽 번호 표시」 — 원본 쪽 링크, 일부 쪽만, 원본 삭제·가져온 파일은 글자만, 스캔 PDF, 끄면 없음 |
| `imagetext` | 그림 글자를 노트에 바로 넣기 — 커서 줄의 그림(위키 꼴·마크다운 꼴), 클립보드 그림(시험 중 클립보드에 그림을 올렸다가 글은 되돌린다), 새 파일을 만들지 않는지 |
| `templater` | 템플릿 적용 때 보던 탭·탭 수가 그대로인지 (Templater 가 있을 때만, 시험용 템플릿을 만들었다가 휴지통으로) |
| `hidden` | 창을 최소화한 채 스캔 PDF 글자 인식이 끝나는지 (창이 잠깐 최소화됩니다) |
| `viewer` | 변환 뒤 옵시디언 PDF 뷰어·전역 pdf.js·단축키 범위가 멀쩡한지 |

## 윈도우에서 돌리기

윈도우에도 옵시디언(설정 → 일반 → 명령줄 도구 켜기)과 Node 가 있으면 같은 시험이 돕니다.
수강생용·개인 볼트를 건드리지 않게 **시험 전용 볼트**를 따로 만들어 씁니다(`win-vault.mjs`).

```bat
:: 윈도우 안에서 (옵시디언은 꺼 둔 채)
node scripts\dev-test\win-vault.mjs prepare        & :: C:\Obsidian\a4p-dev-test 를 만들고 지금 빌드를 넣는다
start "" "C:\Program Files\Obsidian\Obsidian.exe"  & :: 처음 한 번은 「Trust author and enable plugins」를 누른다
node scripts\dev-test\run.mjs --vault a4p-dev-test
:: 끝나면 옵시디언을 끄고
node scripts\dev-test\win-vault.mjs restore        & :: 원래 열려 있던 볼트가 다시 열리게 되돌린다
```

- 맥의 Parallels 윈도우라면 리포가 `C:\Mac\Home\Projects\obsidian-pdf-ocr` 로 보이므로 복사 없이 그대로 돌립니다.
  맥 쪽에서 몰 때는 `prlctl exec "Windows 11" --current-user cmd /c "cd /d <리포> && node scripts\dev-test\run.mjs --vault a4p-dev-test"`.
  옵시디언을 띄울 때 `cmd /c start …` 는 돌아오지 않으니 `powershell -Command "Start-Process '…\Obsidian.exe'"` 를 씁니다.
  화면이 잠들어 있으면 `prlctl exec` 가 「Unable to open new session」으로 실패합니다 — 키를 한 번 보내 깨웁니다(`prlctl send-key-event`).
- 윈도우에는 `textutil`·LibreOffice·`sips` 가 없어 워드·파워포인트·엑셀·HEIC 자료는 건너뜁니다(2026-12-03 기준 89개 · 2026-12-24 0.12.0 기준 121개 확인).
  한글(hwp) 등은 `--docs <폴더> --docs-all` 로 실제 문서를 넣어 봅니다(맥 홈 폴더는 윈도우에서 `C:\\Mac\\Home\\…` 로 보입니다).
  2026-12-03: 실제 문서 12개(한글 3·PDF 7·워드·파워포인트)를 맥과 윈도우에서 변환해 견주니 11개는 글자 하나까지 같았고, 스캔본만 OCR 엔진이 달라 달랐습니다.
- 윈도우 내장 OCR 은 굵은 글씨의 「사」를 「지」로 읽는 일이 있어(감사 → 감지), 글자 인식 확인에는 두 엔진이 모두 바로 읽는 낱말을 씁니다.
- 설정 창이 열려 있으면 시험이 먼저 닫습니다 — 새 옵시디언은 설정을 따로 뜨는 창으로 열고, 그 창에 초점이 있으면 플러그인 창이 그쪽에 떠서 찾지 못합니다.

## 새 형식을 더할 때

`run.mjs` 의 `makeSamples()` 에 자료와 기대값(`expect`·`includes`·`errorIncludes`)을 한 줄 더합니다.
아직 지원하지 않는 형식은 `expect: 'unsupported'`(또는 까닭을 안내하는 `failed`)로 적어 두었다가, 지원하면 `ok` 로 바꿉니다.

## 주의

- 맥 시험과 윈도우(Parallels) 시험은 **따로** 돌립니다 — 함께 돌리던 중 맥 옵시디언이 꺼진 일이 있습니다(2026-12-24, 메모리가 빠듯할 때). 옵시디언이 도중에 꺼지면 실행기가 알아채고 끝내지만 `data.json` 은 되돌리지 못할 수 있으니, 시험 자료 임시 폴더의 `_data.json.bak` 을 플러그인 폴더의 `data.json` 으로 직접 되돌립니다.
- 개발 볼트에 Linter 가 켜져 있으면 시험 동안 「저장할 때·파일을 떠날 때 고치기」를 메모리에서만 끄고 끝나면 되돌립니다(Linter 가 방금 변환한 노트를 옛 내용으로 덮어써 시험이 들쭉날쭉해지는 것을 막음).
- `imagetext` 묶음은 클립보드에 시험 그림을 올립니다 — 끝나면 클립보드의 글은 되돌리지만, 그림·파일을 복사해 둔 상태였다면 사라집니다.

- 창(모달)을 DOM 에서 직접 지우지 않습니다 — 단축키 범위가 남아 볼트의 모든 단축키가 먹통이 됩니다. Escape 로 닫습니다.
- 대기는 Node 타이머(`require('timers')`)로 합니다 — 옵시디언 창이 가려지면 브라우저 타이머가 분 단위로 늦어집니다.
- 실제 문서 폴더(`--docs`)의 파일은 시험 자료 임시 폴더로 복사해 쓰고, 원본은 건드리지 않습니다.
