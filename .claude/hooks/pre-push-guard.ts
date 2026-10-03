/**
 * scripts/hooks/pre-push-guard.ts
 *
 * PreToolUse Bash hook for `git push`.
 *
 * v3.1 (2026-05-18 — solo pre-production speed). This is where the project
 * quality gate moved to after it was removed from pre-commit-guard.ts. It
 * runs `quality:all` (or `check` + `typecheck`) once, right before code
 * leaves the machine, and prints a concise summary the model and user can
 * see — but it NEVER exits 2, so a push is never blocked.
 *
 * Rationale (정공법 정합): code-quality enforcement is not deleted, only
 * moved off the per-commit hot path. The HARD gate remains the `/release`
 * pipeline (`bun run release:gate`). Pre-push gives an early, visible signal
 * without taxing every commit and without an inescapable block (--no-verify
 * is also no longer blocked by pre-destructive-guard).
 *
 * Cross-platform: preserves the WSL PATH-sanitisation and Windows-UNC skip
 * that the old pre-commit gate carried (2026-04-26 WSL regression fix) so we
 * do not regress those environments.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * ## v3.44 (2026-07-29) — 판정 불능은 위반이 아니다 (pdgd 실측)
 *
 * pdgd 보고: `quality:all` 이 부하 시 15분까지 가는데 훅 러너 timeout 은 600초다.
 * 게이트는 build 도중 잘렸고 훅은 그것을 **FAILED 로** 출력했다. 즉
 * *"검사가 끝나지 않았다"* 가 *"검사가 실패했다"* 로 보고됐다. 사람은 없는
 * 결함을 찾아 나서고, 진짜 원인(예산 부족)은 화면 어디에도 없다.
 *
 * 원인은 한 줄이었다 — 구 구현은 `run.status === 0` 만 성공으로 보고 **나머지
 * 전부**를 FAILED 로 뭉갰다. `status === null`(시그널로 죽음)·`ETIMEDOUT`(예산
 * 소진)·`ENOENT`(spawn 실패)는 게이트가 red 라는 뜻이 아니라 **게이트가 판정을
 * 내리지 않았다**는 뜻이다. `.claude/rules/agent-evidence.md` 의 「판정 불능과
 * 위반은 다른 종료 코드여야 한다」를 훅 층에서 재생산한 셈.
 *
 * 두 층위가 있었고 둘 다 고쳤다:
 *
 *   ① **바깥(러너)** — 훅이 자식에 timeout 을 주지 않아 예산을 소유한 쪽이
 *      Claude Code 뿐이었다. 러너가 훅째로 죽이면 stderr 는 **빈 문자열**이라
 *      아무 설명도 남지 않는다(실측 확인). 이제 훅이 러너 예산보다 조금 짧은
 *      자기 예산을 들고 돌아, 잘리기 **전에** 스스로 진단을 남긴다.
 *   ② **안(분류)** — 위 3-way 분류. 아래 종료 코드 계약 참조.
 *
 * ## 종료 코드 계약
 *
 *   0 = 판정 완료 · 게이트 green
 *   1 = 판정 완료 · 게이트 red (위반)
 *   3 = **판정 불능** — 게이트가 판정을 내리지 않았다 (시간 초과 / 시그널 /
 *       spawn 실패 / 검사 대상 0건)
 *   2 = 쓰지 않는다. Claude Code 는 **2 만** "이 도구 호출을 취소"로 읽는다.
 *
 * 1 과 3 은 둘 다 비차단이다("non-blocking error: stderr 를 사용자에게 보여주고
 * 실행은 계속"). 즉 v3.1 의 「push 를 절대 막지 않는다」는 그대로고, 바뀐 것은
 * **세 상태가 서로 구분된다**는 점뿐이다. 덤으로 exit 0 의 stderr 는 전사(轉寫)
 * 모드에서만 보이므로, 비-green 을 비-0 으로 내보내야 사람에게 실제로 닿는다.
 *
 * ⚠ 판정 불능을 "통과"로 만들지 않는다(그건 반대쪽 결함). 그렇다고 push 를
 * 막지도 않는다 — 느린 머신 하나가 푸시 불능이 되는 것은 이 훅의 계약이 아니다.
 * 목적은 **사람이 보고 판단할 수 있게 구분해서 보이는 것**이다.
 *
 * ## 예산은 멤버가 정한다
 *
 * 하드코딩하지 않는다. 우선순위:
 *   1. `MODFOLIO_PRE_PUSH_TIMEOUT_MS` (ms, 그대로 자식 예산 — 마진 미적용)
 *   2. `.claude/settings*.json` 에 **실제 배선된** 훅 `timeout`(초) — 러너가
 *      강제하는 진짜 예산이므로 가장 참되다
 *   3. `.claude/harness-lock.json` `extraHooks[{file:"pre-push-guard.ts",timeout}]`
 *      — 오너 선언 SoT (harness-pull 이 이 값으로 settings 를 배선한다)
 *   4. 없으면 60초 (Claude Code 훅 기본 timeout)
 *
 * 2~4 는 러너 예산이므로 `SAFETY_MARGIN_MS` 를 빼고 자식에 준다 — 훅이 먼저
 * 끊고 진단을 출력한 뒤 러너가 도착해야 메시지가 살아남는다.
 *
 * OWASP Agentic 2026 매핑:
 *   - ASI02 Tool Misuse — quality 가시화 (비차단, 사용자 판단 보존)
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { contentTree, judgeReceipt, readReceipt } from "../lib/gate-receipt.ts";
import { judgeL0Carry } from "../lib/l0-carry.ts";
import {
	isGitPushCommand,
	plainPushTargetsAll,
	pushWorkdir,
} from "./_git-push-detect.ts";
import {
	bashCommand,
	guardClass,
	isSvelteKitProject,
	readHookInput,
	recordGuardSignal,
	spawnSyncWithSvelteKitRetry,
} from "./_lib.ts";
import { gitPrePushMode, looksLikeSweepOnlyPush } from "./_wip-push.ts";

/** 판정 완료 · 게이트 green. */
const EXIT_GREEN = 0;
/** 판정 완료 · 게이트 red. 비차단 — Claude Code 는 2 만 차단으로 읽는다. */
const EXIT_GATE_RED = 1;
/** 판정 불능 — 게이트가 판정을 내리지 않았다. 통과도 위반도 아니다. */
const EXIT_INDETERMINATE = 3;

/** Claude Code 훅의 기본 timeout(초). 멤버가 아무것도 선언하지 않았을 때의 러너 예산. */
const DEFAULT_RUNNER_TIMEOUT_SEC = 60;
/** 러너보다 이만큼 먼저 끊는다 — 진단을 출력할 시간을 확보하기 위해. */
const SAFETY_MARGIN_MS = 5_000;
/** 예산이 아무리 작아도 이보다 짧게는 주지 않는다(선언 실수로 0초가 되는 것 방지). */
const MIN_BUDGET_MS = 1_000;

recordGuardSignal("pre-push-guard");
const input = await readHookInput();
const cmd = bashCommand(input);
// Only act on a command that **executes** `git push`. `git push --help`, `git push-something`,
// a `grep` pattern that contains the words, a heredoc body that mentions them — fall through
// untouched. 3.89.0 and earlier used a substring regex here and blocked four non-transfers on
// 2026-09-16 alone (`_git-push-detect.ts` header) — the exact shape that gets a hook switched off.
// ⚠ Still unseen by design: `G=git; $G push`, aliases, scripts on disk (values unknown before run).
// CLI 동작 불변 — `bun run <file>` 은 `import.meta.main` 이 참이다.
// 가드가 없으면 이 모듈을 **import 하는 테스트가 프로세스째 종료**된다
// (2026-08-25 실측: `payment-ledger-clean` 을 import 하자 훅 스위트 15개가 돌았다).
if (import.meta.main) {
	if (!cmd || !isGitPushCommand(cmd)) process.exit(EXIT_GREEN);

	/**
	 * 이 훅이 읽는 모든 것 — `package.json` 의 게이트 스크립트, `.claude/harness-lock.json`,
	 * `.claude/settings*.json` 의 timeout, **그리고 완주 영수증** — 은 이 한 경로에 달려 있다.
	 *
	 * ⚠ **정박점은 «지금 밀어 올리는 트리»이지 «세션의 프로젝트»가 아니다.** 둘은 갈린다:
	 * 허브 세션이 sibling 디렉터리 안에서 원격 전송 명령을 내면 `CLAUDE_PROJECT_DIR` 는
	 * **허브**를 가리킨다. 그걸 먼저 믿으면 sibling 의 전송이 **허브의 영수증**으로 통과한다 —
	 * 전파가 32 repo 에 밀어 올리는 이 저장소에서는 이론이 아니라 일상 경로다.
	 * (첫 수정판이 `CLAUDE_PROJECT_DIR` 를 먼저 봤고, 훅 스위트 10건이 그것을 잡았다.)
	 *
	 * 그래서 순서는 git 최상위(cwd 기준) → cwd → `CLAUDE_PROJECT_DIR` 다.
	 *
	 * ⚠ 그 «cwd» 는 훅 프로세스의 것이 아니라 **명령이 push 하는 자리**다(`pushWorkdir`). PreToolUse 훅은 명령이
	 * 돌기 전에 세션 cwd 에서 뜬다 — `cd <워크트리> && git push …` 를 훅의 cwd 로 읽으면 주 체크아웃의 영수증·트리로
	 * 판정한다(2026-09-24 인계 지뢰: 워크트리 gate:full 영수증 tree 3eba7607 을 두고 메인 체크아웃 트리로 세 번 막았다).
	 * 명령이 자리를 **바꿨는데** 그곳에 저장소가 없으면 세션 프로젝트로 물러서지 않는다 — 판정 불능.
	 * 예전에는 `process.cwd()` 한 줄이었고 **틀렸을 때 그렇게 말하지 않았다**: 엉뚱한
	 * 루트를 잡으면 `package.json` 이 없어 판정 불능(비차단)으로 새거나, 영수증이 없어
	 * 「게이트를 안 돌렸다」로 보인다. 둘 다 **전송을 통과시키는 방향**이다.
	 * 이제 마지막 후보까지 실패하면 추측 대신 **판정 불능**을 말한다.
	 */
	function hasManifest(dir: string | undefined): dir is string {
		return (
			dir !== undefined &&
			dir.length > 0 &&
			existsSync(join(dir, "package.json"))
		);
	}

	const where = pushWorkdir(cmd, input.cwd ?? process.cwd());
	if (where.kind === "unknown") {
		console.error(
			`[pre-push-guard] ⚠ 판정 불능 — push 하는 자리를 정하지 못했다(${where.reason}). ` +
				"추측해서 다른 저장소의 영수증을 읽지 않는다. 전송은 진행(비차단) — git pre-push 훅이 실제 저장소에서 다시 판정한다.",
		);
		process.exit(EXIT_INDETERMINATE);
	}
	const pushDir = where.dir;
	const pushDirExplicit = where.explicit;

	function resolveProjectRoot(): string | undefined {
		const top = spawnSync("git", ["rev-parse", "--show-toplevel"], {
			cwd: pushDir,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		});
		const gitTop = top.status === 0 ? (top.stdout ?? "").trim() : "";
		const candidates = pushDirExplicit
			? [gitTop, pushDir]
			: [gitTop, pushDir, process.env.CLAUDE_PROJECT_DIR];
		for (const candidate of candidates) {
			if (hasManifest(candidate)) return candidate;
		}
		return undefined;
	}

	const resolvedRoot = resolveProjectRoot();
	if (resolvedRoot === undefined) {
		console.error(
			"[pre-push-guard] ⚠ 판정 불능 — 프로젝트 루트를 정하지 못했다 " +
				"(git 최상위·cwd·CLAUDE_PROJECT_DIR 어디에도 package.json 이 없다). " +
				"추측해서 영수증을 읽지 않는다 — 잘못 읽으면 통과로 보인다. 전송은 진행(비차단).",
		);
		process.exit(EXIT_INDETERMINATE);
	}
	const projectRoot: string = resolvedRoot;

	// ── `wip/*` push — 판정은 git pre-push 훅이 git 이 준 **실제 ref 목록**으로 한다 (ADR-029 §7) ──
	// 명령줄은 실제 대상이 아니다(`push.default=upstream`·`remote.<n>.push`·`push.followTags`) — 여기서 판정하면 main 으로
	// 가는 push 가 wip 로 통과한다(3.93.0 후보 리뷰 P1). 그래서 **보이면 넘기기만** 하고, 넘길 곳(우리 래퍼 훅)이 없으면
	// 평소 규칙을 쓴다. 해석이 틀려도 git 훅이 실제 ref 로 다시 가르므로 틀림은 «넘길까 말까» 에만 영향을 준다.
	{
		// 한 명령에 push 가 여럿이어도(두 원격) 전부 wip 로 보이면 넘긴다 — 각 push 가 git 훅을 따로 거친다.
		const all = plainPushTargetsAll(cmd);
		if (all?.every((t) => looksLikeSweepOnlyPush(projectRoot, t))) {
			const targets = { verify: all.every((t) => t.verify) };
			// `--no-verify` 면 git 이 그 훅을 건너뛴다 — 넘기면 아무도 스윕하지 않는다(리뷰 dA P2). 하나라도 그러면 넘기지 않는다.
			const mode = targets.verify ? gitPrePushMode(projectRoot) : "none";
			if (mode === "wrapper") {
				console.error(
					"[pre-push-guard] wip/* · 보관 태그 · 브랜치 삭제 push 로 보인다 — 판정은 git pre-push 훅이 한다(git 이 준 ref 목록 · 원격에 없는 커밋의 추가 줄 비밀 스윕). " +
						"다른 ref(main·태그)가 섞이면 그 훅이 풀 영수증을 요구한다.",
				);
				process.exit(EXIT_GREEN);
			}
			console.error(
				`[pre-push-guard] wip/* push 로 보이지만 ${
					!targets.verify
						? "`--no-verify` 라 git pre-push 훅이 돌지 않는다"
						: `git pre-push 훅이 ${mode === "chain" ? "체인 설치라 ref 목록을 못 받는다" : mode === "foreign" ? "우리 훅이 아니다" : "없다(또는 실행 비트가 없다)"}`
				} — wip 규칙을 쓸 수 없어 풀 영수증 규칙을 쓴다${targets.verify ? " (`bun run modfolio:install-guards`)" : ""}.`,
			);
		}
	}

	function readJsonSafe(path: string): unknown {
		try {
			return JSON.parse(readFileSync(path, "utf-8"));
		} catch {
			return undefined;
		}
	}

	function availableScripts(): Set<string> {
		const pkg = readJsonSafe(join(projectRoot, "package.json")) as
			| { scripts?: Record<string, string> }
			| undefined;
		return new Set(Object.keys(pkg?.scripts ?? {}));
	}

	/**
	 * settings JSON 안에서 이 훅을 배선한 엔트리의 `timeout`(초) 을 찾는다.
	 *
	 * 형태를 가정하지 않고 재귀로 훑는다 — `hooks.PreToolUse[].hooks[]` 구조가
	 * 바뀌어도, 오너가 손으로 다른 위치에 적어도 찾는다. 앵커는 커맨드 문자열에
	 * 이 훅 파일 이름이 들어 있는 객체.
	 */
	function scanWiredTimeoutSec(node: unknown): number | undefined {
		if (Array.isArray(node)) {
			for (const item of node) {
				const found = scanWiredTimeoutSec(item);
				if (found !== undefined) return found;
			}
			return undefined;
		}
		if (!node || typeof node !== "object") return undefined;
		const rec = node as Record<string, unknown>;
		if (
			typeof rec.command === "string" &&
			rec.command.includes("pre-push-guard") &&
			typeof rec.timeout === "number" &&
			Number.isFinite(rec.timeout) &&
			rec.timeout > 0
		) {
			return rec.timeout;
		}
		for (const value of Object.values(rec)) {
			const found = scanWiredTimeoutSec(value);
			if (found !== undefined) return found;
		}
		return undefined;
	}

	/** `.claude/harness-lock.json` `extraHooks` 의 오너 선언(초). */
	function lockDeclaredTimeoutSec(): number | undefined {
		const lock = readJsonSafe(
			join(projectRoot, ".claude", "harness-lock.json"),
		) as
			| { extraHooks?: Array<string | { file?: string; timeout?: number }> }
			| undefined;
		for (const raw of lock?.extraHooks ?? []) {
			if (typeof raw === "string" || !raw) continue;
			if (raw.file !== "pre-push-guard.ts") continue;
			if (
				typeof raw.timeout === "number" &&
				Number.isFinite(raw.timeout) &&
				raw.timeout > 0
			) {
				return raw.timeout;
			}
		}
		return undefined;
	}

	/** 러너 예산(초) → 자식 예산(ms). 진단 출력 몫을 남긴다. */
	function withMargin(seconds: number): number {
		return Math.max(
			MIN_BUDGET_MS,
			Math.round(seconds * 1000) - SAFETY_MARGIN_MS,
		);
	}

	function resolveBudget(): { ms: number; source: string } {
		const raw = process.env.MODFOLIO_PRE_PUSH_TIMEOUT_MS;
		if (raw !== undefined) {
			const parsed = Number.parseInt(raw, 10);
			if (Number.isFinite(parsed) && parsed > 0) {
				return {
					ms: parsed,
					source: `env MODFOLIO_PRE_PUSH_TIMEOUT_MS=${parsed}ms`,
				};
			}
		}
		for (const file of ["settings.local.json", "settings.json"]) {
			const wired = scanWiredTimeoutSec(
				readJsonSafe(join(projectRoot, ".claude", file)),
			);
			if (wired !== undefined) {
				return {
					ms: withMargin(wired),
					source: `.claude/${file} 배선 timeout=${wired}s`,
				};
			}
		}
		const declared = lockDeclaredTimeoutSec();
		if (declared !== undefined) {
			return {
				ms: withMargin(declared),
				source: `.claude/harness-lock.json extraHooks timeout=${declared}s`,
			};
		}
		return {
			ms: withMargin(DEFAULT_RUNNER_TIMEOUT_SEC),
			source: `기본값 ${DEFAULT_RUNNER_TIMEOUT_SEC}s (Claude Code 훅 기본 timeout — 선언 없음)`,
		};
	}

	const budget = resolveBudget();

	/**
	 * 예산을 늘리는 법. 시간 초과·예산 소진 메시지에 항상 붙인다 — 원인이 코드가
	 * 아니라 예산일 때 사람이 다음에 무엇을 할지 알아야 한다.
	 */
	const BUDGET_ADVICE = [
		"→ 예산을 자기 실측에 맞춘다 — `.claude/harness-lock.json`:",
		'     { "extraHooks": [{ "file": "pre-push-guard.ts", "timeout": 1200 }] }',
		"   (초 단위. harness-pull 이 이 값으로 settings.json 훅 timeout 을 배선하고,",
		"    훅은 그보다 5초 일찍 끊어 이 진단을 남긴다.)",
		"→ 즉시 판정이 필요하면 수동으로: `bun run quality:all`",
	].join("\n");

	const scripts = availableScripts();
	const steps: string[][] = [];
	if (scripts.has("quality:all")) {
		steps.push(["bun", "run", "quality:all"]);
	} else {
		if (scripts.has("check")) steps.push(["bun", "run", "check"]);
		if (scripts.has("typecheck")) steps.push(["bun", "run", "typecheck"]);
	}

	// 하네스 기본 게이트 세트 — `quality:all` 이 없는 repo 에서 특히 중요하다.
	//
	// 2026-09-09 실측: `quality:all` 을 가진 repo 는 **13/33** 뿐이고, velocity(기본) 프로필은
	// 이 훅조차 배선하지 않는다(PreToolUse 는 pre-destructive·pre-payment 둘뿐). 그래서
	// dle-desk 는 `verify:*` 5개를 배선해 두고도 **자동으로는 한 번도 돌리지 않았다**.
	// 배선은 실행이 아니다 — 「돌 수 있게 만드는 것」과 「도는 것」은 다른 문장이다.
	//
	// ⚠ `quality:all` 이 이미 이걸 포함하면 두 번 돌게 된다. 허브가 그 경우라 자기 체인에는
	//   넣지 않았다(`unwired-gates.ts` INTENTIONALLY_MANUAL 참조) — 여기서도 중복을 피한다.
	if (scripts.has("verify:gates") && !scripts.has("quality:all")) {
		steps.push(["bun", "run", "verify:gates"]);
	}

	// 검사 대상 0건은 "통과"가 아니다 (`agent-evidence.md` — 빈 대상은 통과가 아니라
	// 실패다). 이 훅이 배선돼 있다는 것은 이 repo 가 push 게이트를 원한다는 뜻인데
	// 돌릴 게이트가 없으면 그건 green 이 아니라 **판정 불능**이다.
	if (steps.length === 0) {
		console.error(
			"[pre-push-guard] ⚠ 판정 불능 — quality 게이트 스크립트가 없다 " +
				"(package.json 에 `quality:all` 도 `check`/`typecheck` 도 없음). " +
				"검사 대상 0건을 green 으로 읽지 않는다. push 는 진행(비차단).",
		);
		process.exit(EXIT_INDETERMINATE);
	}

	// ── 완주 영수증 — 게이트를 두 번 돌지 않는다 (atelier-and-folio 2026-09-15) ──────
	//
	// 그쪽 실측: `quality:all` 이 **~40분**인데 훅 러너 예산은 **60초**다. 40분짜리를 60초
	// 예산으로 부르니 **매 `git push` 가 60초를 태우고 «판정 불능»** 으로 끝난다 —
	// 아무것도 말해 주지 않으면서 비용만 낸다. 그리고 그런 훅은 «무시하도록 훈련»시킨다.
	//
	// ⚠ 제공된 레버(`extraHooks.timeout`)로는 못 푼다 — 예산을 40분으로 올리면 push 마다
	// 40분이다. 「좁은 게이트 + push 직전 1회」 정책과 정면으로 어긋난다.
	//
	// → 러너(`gate:full`·`gate:release`)가 완주하면 영수증을 남긴다. 여기서는 그 지문이
	//   **지금 push 하는 트리와 같은지만** 본다(밀리초). 그러면 ① 타임아웃이 초록을 위장할
	//   수 없고 ② 무엇이 검사됐는지가 기록에 남는다.
	//
	// ⚠ **좁은 수트의 영수증은 인정하지 않는다** — `gate:quick` 은 여기 없다. 그것을 받으면
	//   그게 바로 초록의 위장이다.
	const PUSH_GRADE_SUITES = ["gate:release", "gate:full"] as const;
	{
		const receipt = readReceipt(projectRoot);
		// 정체는 HEAD 가 아니라 **내용**이다 — 같은 내용을 커밋한 뒤의 push 도 같은 영수증으로 통과한다.
		const now = { tree: contentTree(projectRoot) };
		let accepted: ReturnType<typeof judgeReceipt> | null = null;
		let lastWhy = "영수증이 없다 — 아직 완주한 적이 없다";
		const whyBySuite = new Map<string, string>();
		for (const suite of PUSH_GRADE_SUITES) {
			const v = judgeReceipt(receipt, { ...now, suite });
			if (v.usable) {
				accepted = v;
				break;
			}
			whyBySuite.set(suite, v.why);
			lastWhy = v.why;
		}
		// 사유는 **영수증 자신의 수트**로 판정한 것을 보인다. 마지막 수트의 사유만 보이면
		// `gate:release` 영수증의 진짜 사유(내용이 바뀌었다) 대신 «수트가 다르다» 가 찍힌다(2026-09-23).
		const ownSuite = receipt?.suite;
		if (ownSuite && whyBySuite.has(ownSuite))
			lastWhy = whyBySuite.get(ownSuite) ?? lastWhy;
		if (accepted?.usable === true) {
			const r = accepted.receipt;
			console.error(
				`[pre-push-guard] ✓ 영수증 인정 — \`${r.suite}\` 가 ${r.stepCount}단계를 완주했고 ` +
					`내용이 그대로다 (tree ${(r.tree ?? "").slice(0, 8)} · ${r.at}). 게이트를 다시 돌지 않는다.`,
			);
			if (r.skipped.length > 0) {
				// 침묵한 스킵은 「전부 검사됨」으로 읽힌다 — 영수증을 쓸 때도 그대로 말한다.
				console.error(
					`[pre-push-guard]   ⊘ 그 실행이 검사하지 않은 ${r.skipped.length}단계: ${r.skipped.slice(0, 8).join(" · ")}` +
						(r.skipped.length > 8 ? ` … (+${r.skipped.length - 8})` : ""),
				);
			}
			process.exit(0);
		}
		// L0 이월 — 풀 영수증 뒤 바뀐 것이 전부 L0 문서(인계·원장·저널·계획)면 그 델타에만 비밀 스윕·NUL 을, 인계가 바뀌었으면
		// 오너 원문 테스트까지 돌리고 영수증을 이어받는다(3.93.1 · 오너 결정 2026-09-24 — L0 이월 채택, 델타 검사 셋 유지). 아니면 아래 평소 규칙.
		const carry = judgeL0Carry(projectRoot, receipt, now.tree);
		if (carry.ok) {
			console.error(
				`[pre-push-guard] ✓ ${carry.message}. 게이트를 다시 돌지 않는다.`,
			);
			process.exit(0);
		}
		lastWhy = `${lastWhy} · L0 이월 불가: ${carry.reason}`;
		// ── 게이트 어휘가 있는 repo 는 훅 안에서 돌리지 **않는다** (계획 A4 · 3.88.8) ─────────
		//
		// 영수증이 안 맞으면 «판정 불능» 으로 60초를 태우고 통과시키는 것이 아니라, **명시적으로
		// 재실행을 요구**한다(exit 2). 40분짜리를 60초 예산으로 부르는 구조가 여기서 사라진다 —
		// 판정은 러너가 하고 훅은 그 영수증만 본다. `gate:full` 이 없는 repo 만 아래 예산 경로를 탄다.
		if (scripts.has("gate:full")) {
			console.error(
				`[pre-push-guard] ⛔ 영수증 미인정 — ${lastWhy}.\n` +
					"   → `bun run gate:full` (또는 `gate:release`) 을 완주하고 다시 push 한다. " +
					"훅 안에서는 돌리지 않는다 — 판정은 러너의 것이고 훅은 영수증(밀리초)만 본다.",
			);
			guardClass("push-no-receipt");
			process.exit(2);
		}
		console.error(
			`[pre-push-guard] 영수증 미인정 — ${lastWhy}. 게이트를 돌린다.`,
		);
	}

	// WSL 호스트의 PATH 에서 Windows mount (`/mnt/c/...`) 항목 제거 — `bun run`
	// 이 child spawn 시 Windows bun shim 을 잡아 cmd.exe 를 trigger 하는 회귀
	// 방지 (2026-04-26 WSL 발견). linux 일 때만 적용.
	function sanitizePath(): NodeJS.ProcessEnv {
		if (process.platform !== "linux") return process.env;
		const filtered = (process.env.PATH ?? "")
			.split(":")
			.filter(
				(p) =>
					p.length > 0 && !p.startsWith("/mnt/c/") && !p.startsWith("/mnt/d/"),
			)
			.join(":");
		return { ...process.env, PATH: filtered };
	}

	const sanitizedEnv = sanitizePath();

	// Windows host 가 WSL repo 를 UNC path (`\\wsl.localhost\...`) 로 접근하면
	// Windows bun 이 cmd.exe 를 child shell 로 써 UNC 를 거부 → hook 이 quality
	// 를 실행할 수 없는 platform 한계.
	//
	// v3.44: 이것도 **판정 불능**이다(구현상 exit 0 = "이상 없음"으로 읽혔다).
	// 게이트가 red 인지 green 인지 이 환경에서는 알 수 없다 — 그 사실을 그대로
	// 말한다. 여전히 비차단.
	const isWindowsWslRepo =
		process.platform === "win32" && /^\\\\wsl/i.test(projectRoot);
	if (isWindowsWslRepo) {
		console.error(
			"[pre-push-guard] ⚠ 판정 불능 — Windows host + WSL UNC path 에서는 quality 를 실행할 수 없다(platform 한계). " +
				"게이트가 green 인지 red 인지 모른다. WSL native shell 에서 `bun run quality:all` 로 판정하세요. push 는 진행(비차단).",
		);
		process.exit(EXIT_INDETERMINATE);
	}

	const isSvelteKit = isSvelteKitProject(projectRoot);

	type StepVerdict =
		| { kind: "pass"; label: string; ms: number }
		| { kind: "fail"; label: string; ms: number; status: number; tail: string }
		| {
				kind: "indeterminate";
				label: string;
				ms: number;
				detail: string;
				tail: string;
		  };

	/**
	 * spawnSync 출력은 encoding 설정에 따라 string 이거나 Buffer 다
	 * (`spawnSyncWithSvelteKitRetry` 는 generic 이 아닌 `SpawnSyncOptions` 를 받으므로
	 * 타입상 둘 다 가능). 어느 쪽이든 utf-8 텍스트로 정규화한다.
	 */
	function toText(value: unknown): string {
		if (typeof value === "string") return value;
		if (value === null || value === undefined) return "";
		return String(value);
	}

	/** 자식 출력의 마지막 n 줄 — 진단에 필요한 만큼만. */
	function tailOf(stdout: unknown, stderr: unknown, n: number): string {
		return `${toText(stdout)}${toText(stderr)}`
			.split(/\r?\n/)
			.filter((l) => l.trim())
			.slice(-n)
			.join("\n");
	}

	const verdicts: StepVerdict[] = [];
	let remainingMs = budget.ms;

	for (const step of steps) {
		const label = step.join(" ");

		if (remainingMs < MIN_BUDGET_MS) {
			verdicts.push({
				kind: "indeterminate",
				label,
				ms: 0,
				detail: `앞 단계가 예산(${(budget.ms / 1000).toFixed(1)}s)을 소진 — 실행조차 하지 않았다`,
				tail: "",
			});
			continue;
		}

		const head = step[0];
		const bin = head === "bun" ? process.execPath : (head ?? "bun");
		const isTypecheck = step.includes("typecheck") || step.includes("check");
		if (isSvelteKit && isTypecheck) {
			// `.svelte-kit/types/` 생성 race 회피 (modfolio-pay / modfolio-press WSL2).
			// sync 도 같은 예산에서 나간다 — 여기서 매달리면 게이트도 못 돈다.
			const syncStarted = Date.now();
			spawnSync(process.execPath, ["x", "svelte-kit", "sync"], {
				cwd: projectRoot,
				stdio: "ignore",
				env: sanitizedEnv,
				shell: process.platform === "win32",
				timeout: Math.min(remainingMs, 60_000),
			});
			remainingMs -= Date.now() - syncStarted;
			if (remainingMs < MIN_BUDGET_MS) {
				verdicts.push({
					kind: "indeterminate",
					label,
					ms: 0,
					detail: "`svelte-kit sync` 가 예산을 소진 — 게이트를 실행하지 못했다",
					tail: "",
				});
				continue;
			}
		}

		const started = Date.now();
		const run = spawnSyncWithSvelteKitRetry(bin, step.slice(1), {
			cwd: projectRoot,
			encoding: "utf-8",
			env: sanitizedEnv,
			shell: process.platform === "win32",
			timeout: remainingMs,
		});
		const elapsed = Date.now() - started;
		remainingMs -= elapsed;

		// 3-way 분류. 순서가 중요하다 — 시간 초과는 `error` 로 오고 `status` 는
		// null 이므로, `status` 부터 보면 다시 "실패"로 뭉개진다.
		const err = run.error;
		const errCode =
			err && "code" in err && typeof err.code === "string"
				? err.code
				: undefined;
		if (errCode === "ETIMEDOUT") {
			verdicts.push({
				kind: "indeterminate",
				label,
				ms: elapsed,
				detail: `예산 ${(budget.ms / 1000).toFixed(1)}s 소진 — 게이트가 판정을 내리기 전에 끊겼다`,
				tail: tailOf(run.stdout, run.stderr, 10),
			});
		} else if (err) {
			verdicts.push({
				kind: "indeterminate",
				label,
				ms: elapsed,
				detail: `게이트를 실행하지 못했다 (${errCode ?? "spawn error"}: ${err.message})`,
				tail: tailOf(run.stdout, run.stderr, 10),
			});
		} else if (run.status === 0) {
			verdicts.push({ kind: "pass", label, ms: elapsed });
		} else if (run.status === 2) {
			// ⚠ 게이트가 **스스로 «판정 불능»** 을 선언했다. 이 저장소 규율에서 exit 2 는
			// "위반이 없다" 도 "위반이 있다" 도 아니라 **"검사가 성립하지 않았다"** 다
			// (`agent-evidence.md` — 판정 불능과 위반은 다른 종료 코드여야 한다).
			//
			// ⚠ 이 branch 가 **없었다**(atelier-and-folio 제보 2026-08-05): 3-way 분류의
			// indeterminate 는 timeout·spawn 실패·시그널로만 채워졌고, exit 2 는 아래
			// `else` 로 떨어져 **fail** 이 됐다. 즉 이 파일 아래쪽 주석이 명시한 우선순위
			// ("판정 불능 > 위반 > green")를 **그 코드를 읽는 유일한 소비자가 다시 뭉개고**
			// 있었다. 의도는 맞고 배선이 한 줄 빠져 있었다.
			//
			// ⚠ 그리고 이건 표현만의 문제가 아니다 — 실측(2026-08-06): `bun run` 과 셸 `&&`
			// 는 **exit 2 를 그대로 전파**한다(`bun run ok && bun run two` → 2). 그래서
			// `quality:all` 안의 어떤 스텝이 2 를 내면 체인도 2 를 내고, 이 branch 가 그것을
			// 받는다. 남는 잔여는 «위반이 먼저 나오면 뒤의 판정 불능이 가려진다» 뿐이다.
			verdicts.push({
				kind: "indeterminate",
				label,
				ms: elapsed,
				detail: `게이트가 판정 불능(exit 2)을 선언했다 — 위반이 없다는 뜻이 아니라 검사가 성립하지 않았다는 뜻이다`,
				tail: tailOf(run.stdout, run.stderr, 15),
			});
		} else if (typeof run.status !== "number") {
			// 시그널로 죽었다(OOM killer, 외부 kill…). 종료 코드가 없다 = 판정이 없다.
			verdicts.push({
				kind: "indeterminate",
				label,
				ms: elapsed,
				detail: `게이트가 종료 코드 없이 죽었다 (signal ${run.signal ?? "unknown"}) — 판정이 나온 적 없다`,
				tail: tailOf(run.stdout, run.stderr, 10),
			});
		} else {
			verdicts.push({
				kind: "fail",
				label,
				ms: elapsed,
				status: run.status,
				tail: tailOf(run.stdout, run.stderr, 15),
			});
		}
	}

	const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

	for (const v of verdicts) {
		if (v.kind === "pass") {
			console.error(`[pre-push-guard] ✓ ${v.label} passed (${secs(v.ms)})`);
			continue;
		}
		if (v.kind === "fail") {
			console.error(
				`[pre-push-guard] ✗ ${v.label} FAILED — 게이트 red (exit ${v.status}, ${secs(v.ms)}). push 는 진행(비차단).\n` +
					`${v.tail}\n` +
					"→ 정공법: fix the root cause before `/release` (release:gate is the hard gate).",
			);
			continue;
		}
		console.error(
			`[pre-push-guard] ⚠ ${v.label} 시간 초과 — **판정 불능** (${secs(v.ms)}).\n` +
				`   ${v.detail}\n` +
				"   실패가 아니다 — 게이트가 red 인지 green 인지 아직 모른다.\n" +
				`   예산 출처: ${budget.source}\n` +
				(v.tail ? `   부분 출력(마지막 10줄):\n${v.tail}\n` : "") +
				BUDGET_ADVICE,
		);
	}

	const indeterminate = verdicts.filter((v) => v.kind === "indeterminate");
	const failed = verdicts.filter((v) => v.kind === "fail");

	// 우선순위: 판정 불능 > 위반 > green.
	//
	// 한 단계라도 판정이 성립하지 않았으면 **전체 판정도 성립하지 않는다** —
	// 이때 exit 1(위반)을 내면 기계는 "게이트 red, 측정은 완료"로 읽고 예산 문제를
	// 영원히 못 본다. 확인된 위반은 위에서 이미 전문(全文)으로 출력했으므로
	// 사람에게는 아무것도 숨기지 않는다.
	if (indeterminate.length > 0) {
		console.error(
			`[pre-push-guard] ⚠ 판정 불능 ${indeterminate.length}건${failed.length > 0 ? ` (+ 확인된 red ${failed.length}건)` : ""} — ` +
				"quality 판정이 성립하지 않았다. 통과도 위반도 아니다. push 는 진행(비차단).",
		);
		process.exit(EXIT_INDETERMINATE);
	}

	if (failed.length > 0) {
		console.error(
			"[pre-push-guard] ✗ quality red — code is being pushed anyway (solo pre-production policy). Address before shipping via /release.",
		);
		process.exit(EXIT_GATE_RED);
	}

	console.error(
		`[pre-push-guard] ✓ quality green (${verdicts.length} step, 예산 ${budget.source})`,
	);
	process.exit(EXIT_GREEN);
}
