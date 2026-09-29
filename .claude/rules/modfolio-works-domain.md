# modfolio-works 도메인 — 옛 `CLAUDE.md` 의 repo 소유 구간 (원문 그대로)

> frontmatter 없음 = 항상 로드. 2026-09-30 fleet-4 에서 `.modfolio/context/CLAUDE.md` 의
> ECOSYSTEM_END 뒤 구간 중 이 repo 고유의 것(역할 · 모노레포 구조 · 하위 앱 레지스트리 · 디자인 상태 ·
> 스택 · 명령 · 품질 게이트 · 불변 원칙 · Paper.design 워크플로우)만 원문 그대로 옮겼다(MODFOLIO.md
> §Context map). 옛 공급자별 정책(Context Rot · 스킬/에이전트 목록 · Model Routing)은 은퇴한 정책이라
> 옮기지 않았다 — 원문은 `.modfolio/context/` 에 보존.
>
> 원문이 낡은 자리 (2026-09-30 실측 — 아래 본문보다 이쪽이 옳다):
> - 배포는 Cloudflare Pages 가 아니라 **Cloudflare Workers** 다. landing = `works.modfolio.io` (Astro
>   `output: "static"` · Workers Static Assets · Worker 코드 없음), app = `campus.modfolio.io`
>   (Astro SSR · `@astrojs/cloudflare` 14 · SESSION KV). 둘 다 main push → Workers Builds 가 배포한다.
>   app 은 레지스트리상 **의도적 미런치**(인증 호스트 소유는 오너 결정).
> - 글꼴은 Adobe Fonts 가 아니라 **자체 호스팅**이다(`@modfolio/fonts` · 가족 B + `--extra Gambetta`).
>   토큰 스택 = display `Gambetta, Freesent, Pretendard` · ui `Satoshi, Freesent, Pretendard`.
>   재생성은 앱마다 `bun run fonts`(landing 은 빌드 → fonts → 빌드 순서) — 결과물을 커밋한다.
> - 게이트는 이제 `bun run gate:quick` · `gate:full` 이 정본이고 `check`·`typecheck` 는 그 단계다.
> - landing 의 내부 링크는 **끝 슬래시 형태**(`/contact/`)다. 슬래시 없는 링크는 Workers Static Assets 가
>   307 로 한 번 더 돌린다 — `astro.config.mjs` `trailingSlash: "always"` 가 dev 에서 그것을 잡는다.

## 이 레포의 역할

Modfolio Works 자회사 그룹. 교육/학습 도메인 앱 그룹의 통합 랜딩 포탈.

## 모노레포 구조

```
apps/
  landing/   # 정적 랜딩 (port 4321) — teal 라이트 테마
  app/       # SSR 앱 (port 4322) — obsidian 다크 테마
```

각 앱은 독립적인 디자인 토큰 팔레트를 가진다:
- **Landing**: `apps/landing/src/styles/tokens.css` — Teal hue 175 기반 라이트
- **App**: `apps/app/src/styles/tokens.css` — Obsidian hue 275 기반 다크

## 하위 앱 도메인 레지스트리

소스: `apps/*/src/lib/apps.ts`

| 앱 | 도메인 | App URL | 상태 |
|----|--------|---------|------|
| Naviaca | naviaca.com | https://app.naviaca.com | active |
| GistCore | gistcore.com | https://app.gistcore.com | active |
| Fortiscribe | fortiscribe.com | https://app.fortiscribe.com | landing |

## 현재 디자인 상태

Landing v3: megamenu + gradient mesh hero + spacious sections (commit `eff735d`)
- Display font: Goldenbook (Adobe Fonts) + Georgia fallback with CLS metric overrides
- UI font: Pretendard

## Tech Stack

- **Runtime**: Bun
- **Language**: TypeScript (strict mode)
- **Framework**: Astro SSR (DB 없음)
- **Lint/Format**: Biome v2
- **Deployment**: Cloudflare Pages

## Commands

| Command | Description |
|---------|-------------|
| `bun run check` | Biome lint + format 검사 |
| `bun run check:fix` | Biome 자동 수정 |
| `bun run typecheck` | TypeScript strict mode 검사 |
| `bun run dev:landing` | Landing 개발 서버 (port 4321) |
| `bun run dev:app` | App 개발 서버 (port 4322) |
| `bun run build:landing` | Landing 빌드 |
| `bun run build:app` | App 빌드 |

## Quality Gate (필수)

모든 작업 완료 후 반드시 실행. 통과하지 않으면 commit 불가:

```bash
bun run check && bun run typecheck
```

## 불변 원칙

> 생태계 공통 원칙은 `~/.claude/CLAUDE.md`에 정의. 아래는 이 레포 전용 규칙.

### Tier 1: 절대 위반 불가

1. **생태계 3대 원칙**: House of Brands / Zero Physical Sharing / 100% CF Edge Native
2. **오류 정공법**: `@ts-ignore`, `biome-ignore`, 예외 처리 우회 금지
3. **Git 안전**: `--force`, `--no-verify` 금지, 시크릿 커밋 금지

### Tier 2: 운영 규칙 (판단 가능, 기록 필수)

1. Plan의 **목적(intent)**에 충실
2. 실행 중 발견한 더 나은 패턴/구조/도구 적용 가능

> **안 되는 것만 명시하고, 나머지는 다 된다.**

## Paper.design 워크플로우

이 프로젝트는 Paper.design MCP를 통해 비주얼 디자인 이터레이션을 수행한다.

### 코드 → Paper (푸시)
1. 컴포넌트를 구현한 후, `write_html`로 Paper 캔버스에 푸시
2. 전체 페이지가 아닌 개별 컴포넌트/섹션 단위로 푸시할 것
3. 아트보드 이름은 컴포넌트 이름과 일치시킬 것

### Paper → 코드 (풀)
1. 사용자가 Paper에서 비주얼 수정 후 "반영해줘"라고 요청하면:
2. `get_jsx`로 수정된 구조 확인
3. `get_computed_styles`로 변경된 스타일 값 확인
4. 변경사항을 코드에 반영

### 주의사항
- Paper 캔버스의 HTML/CSS는 참조용이며, 프로젝트 소스코드가 정본(source of truth)
- Paper에서의 수정은 "의도 전달"이지 코드 직접 반영이 아님
- 스타일 변경 시 디자인 토큰/변수 체계가 있다면 토큰 값을 우선 적용
