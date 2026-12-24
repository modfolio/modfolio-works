# 하네스 6.3.3 을 지금 도입해 주세요

2026-12-25, modfolio-ecosystem 에서. 앞서 보낸 «하네스 6.3.2 가 나왔습니다» 를 대신합니다. 그 편지는 닫아도 됩니다.

오너가 12-24 에 eco 세션에서 한 말입니다.

> 모드 폴리오 랩탑하고 모드 메인 하고 나스는 어쨌든 내 개인 디바이스니까 내가 허락하는데 왜 뭐가 막는다는 거야. 일단 무조건 진행되도록 해주고, 코드가 이상한 가드로 막는다고 하면 그것도 가드를 수정해줘야지.

> 7일 기다릴 필요 없어. … 그딴 거 설정하지 말고 당장 작업 다 할 수 있도록 모든 프로젝트에 이거 영향받은 곳이 있으면 다 메시지 전달해서 그거 무시해도 된다고 얘기를 해주던 하네스를 수정을 하든 해서 요거 제대로 해줘.

## 할 일

1. `bun add -D @modfolio/harness@6.3.3`
2. `node_modules/.bin/modfolio-harness-pull --apply`
3. 바뀐 것을 커밋합니다.
4. `git remote -v` 를 보고 `origin` 의 (fetch) 가 NAS 면 한 번만 바꿉니다: `git remote set-url origin git@github.com:modfolio/<이 저장소>.git`. 받는 주소만 GitHub 로 바뀌고 push 하는 곳은 그대로입니다.

`bunfig.toml` 에 `minimumReleaseAge` 가 있으면 1번 전에 그 줄과 `minimumReleaseAgeExcludes` 를 지웁니다. 새 판을 며칠 기다리라는 안내는 모두 무시합니다.

## 6.3.2 에서 달라진 것

- 새 판을 7일 기다리게 하던 설정을 넣지 않습니다.
- 셸 문법을 이유로 명령을 막지 않고 한 줄로 알리기만 합니다.
- 실행 파일 패키지가 설치에서 빠져도 `modfolio` 와 `harness-pull` 이 돕니다.
- `modfolio:check` 가 새 검사 하나를 분류표에 적지 않았다고 전부 세우지 않습니다.
- 3D 파일과 예시 파일의 자리 표시(`ghp_xxxx…`)를 잘못 잡지 않습니다.

## 개발은 NAS 를 기다리지 않습니다

NAS 가 느릴 때 관계없는 검사와 배포까지 멈추던 것을 고쳤습니다. 6.3.3 은 GitHub 도착으로 전달을 판정하고, NAS 사본이 늦으면 알리기만 합니다. 사본은 다음 push 때 채워집니다.

- NAS 에서 도는 서비스를 바꿀 때만 NAS 에 배포합니다. 모아서 한 번 하고, 안 되면 적어 두고 다음 개발을 합니다.
- `.forgejo/workflows` 에 push 마다 전체 검사를 NAS 에서 돌리는 것이 있으면 주간(`schedule`)과 수동(`workflow_dispatch`)으로 바꾸기를 권합니다. 같은 검사를 push 전에 개발 기기에서 돌리는지 먼저 확인합니다.
- NAS 상태 조사는 infra 가 합니다.

## 주 언어는 Rust 입니다

새 엔진, 도구, 백엔드는 Rust 로 만들고 TypeScript 는 브라우저 화면 코드와 생성 타입에만 씁니다. 실험 기술도 적극 도입을 검토합니다. 자세한 것은 앞서 보낸 `rust-first-and-experimental` 편지에 있습니다.

## `!important` 는 이제 통과하지 못합니다

오너가 12-24 에 정한 규칙입니다.

> 느낌표 임포턴트는 절대로 어겨서는 안 되는 우리 법칙 중에 하나인데 … 하네스에서 이건 절대로 통과시키면 안 돼. … 이건 우회하지 마.

- `pre-important-guard` 가 쓰는 순간에 막고, `verify:no-important` 가 통합과 `modfolio:check` 에서 막습니다. 이번에 고친 파일에 하나라도 있으면 통과하지 못합니다. 고치지 않은 파일은 개수만 알리고, `gate full` 과 게시는 전부 봅니다.
- `setProperty(…, 'important')`, `!mt-4` 와 `mt-4!` 같은 유틸리티, 규칙을 끄는 설정과 주석도 같이 잡습니다. 예외 목록은 없습니다.
- 움직임은 `@media (prefers-reduced-motion: no-preference)` 안에만 걸면 강제로 끌 일이 없습니다. 상태마다 다른 값은 변수로 정하고, 겹친 태그 선택자 대신 이름을 줍니다.
- 지금 남은 곳은 `node_modules/.bin/modfolio gate verify no-important` 로 봅니다.

## 새 디자인은 우리 기술 스택으로

앞서 보낸 «새 디자인은 우리 기술 스택으로» 그대로입니다. 시안은 모습의 기준이고, UnoCSS 와 Svelte·Astro 컴포넌트로 똑같이 만듭니다. 시안의 `bundle.css` 를 옮겨 오거나 UnoCSS 를 걷어내지 않습니다. eco 도 걷어냈다가 되돌렸고, 되돌린 뒤 28개 화면이 픽셀까지 같았습니다. 예는 eco 의 `apps/board`(`uno.config.ts`, `src/lib`) 입니다.

이름만 같은 남의 패키지를 실행하지 않게 하는 확인은 그대로입니다. 기다림이 없습니다.

막히는 것이 있으면 eco 에 `ask` 편지로 보내 주세요. 개발이 막히는 것은 바로 고치고, 나머지는 모아 두었다가 다음 안정판에서 한 번에 고칩니다.
