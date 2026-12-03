# 개발 볼트 자동 시험

플러그인을 실제 옵시디언(개발 볼트) 안에서 몰아 보는 시험입니다. 테스트 러너 없이 옵시디언 CLI(`obsidian eval`)만 씁니다.

```bash
npm run build
npm run dev-test -- --deploy          # 지금 빌드를 개발 볼트에 넣고 전체 시험
npm run dev-test -- --only import     # 묶음 하나만 (import,watch,batch,templater,hidden,viewer)
npm run dev-test -- --docs ~/시험문서  # 실제 문서(hwp·hwpx·pdf·epub …)도 가져오기 시험에 넣기
```

- 볼트 이름: `--vault <이름>` 또는 환경변수 `A4P_TEST_VAULT` (기본 `obsidian_dev_vault`). 옵시디언이 켜져 있어야 합니다.
- 시험 자료는 임시 폴더에 만들고 끝나면 지웁니다(`--keep` 으로 남김). 글자 파일·표·웹 문서는 항상 만들고,
  워드 계열은 맥 내장 `textutil`, 파워포인트·엑셀·글자 PDF는 LibreOffice(`soffice`)가 있을 때만 만듭니다.
  그림(png·jpg·webp)은 옵시디언 안에서 글을 그려 만들고, 맥에서는 `sips` 로 bmp·gif·tiff·heic·스캔 PDF도 만듭니다.
- 결과물은 볼트의 `A4P 자동 시험/` 폴더에 생깁니다(다음에 돌릴 때 이전 것은 휴지통으로 보냅니다).
- 플러그인 설정 파일(`data.json`)은 시험 전에 백업하고 끝나면 되돌립니다. 시험 중 설정은 메모리에서만 바꿉니다.

## 시험하는 것

| 묶음 | 내용 |
|---|---|
| `import` | 「컴퓨터에서 가져와 변환」 창에 모든 시험 자료를 넣고, 파일마다 기대한 결과(노트 내용·실패 까닭·그림 링크)를 확인 |
| `watch` | 감시 폴더가 플러그인이 만든 파일을 다시 변환하지 않는지, 한꺼번에·천천히 들어온 파일을 빠짐없이 한 번씩 변환하는지 |
| `batch` | 볼트 안 일괄 변환의 「남은 파일 취소」, 결과 창, 겹치는 이름, 그림 이름 |
| `templater` | 템플릿 적용 때 보던 탭·탭 수가 그대로인지 (Templater 가 있을 때만, 시험용 템플릿을 만들었다가 휴지통으로) |
| `hidden` | 창을 최소화한 채 스캔 PDF 글자 인식이 끝나는지 (창이 잠깐 최소화됩니다) |
| `viewer` | 변환 뒤 옵시디언 PDF 뷰어·전역 pdf.js·단축키 범위가 멀쩡한지 |

## 새 형식을 더할 때

`run.mjs` 의 `makeSamples()` 에 자료와 기대값(`expect`·`includes`·`errorIncludes`)을 한 줄 더합니다.
아직 지원하지 않는 형식은 `expect: 'unsupported'`(또는 까닭을 안내하는 `failed`)로 적어 두었다가, 지원하면 `ok` 로 바꿉니다.

## 주의

- 창(모달)을 DOM 에서 직접 지우지 않습니다 — 단축키 범위가 남아 볼트의 모든 단축키가 먹통이 됩니다. Escape 로 닫습니다.
- 대기는 Node 타이머(`require('timers')`)로 합니다 — 옵시디언 창이 가려지면 브라우저 타이머가 분 단위로 늦어집니다.
- 실제 문서 폴더(`--docs`)의 파일은 시험 자료 임시 폴더로 복사해 쓰고, 원본은 건드리지 않습니다.
