// @modfolio-detector-source — 이 파일은 억제 지시문을 *탐지*한다. 스캐너는 제외할 것.
/**
 * scripts/hooks/_lib.ts
 *
 * Shared helpers for Claude Code hook scripts. All hooks read a JSON payload
 * from stdin and signal intent via exit code — no reliance on $TOOL_INPUT
 * shell variables, tail/grep/sed/od, or HEREDOCs. Runs unchanged on Windows
 * PowerShell, macOS, Linux, and WSL since bun is the only runtime dependency.
 *
 * Reported by: atelier-and-folio (Issue 3, 2026-04-16) — unix-only hook
 * commands silently failed on member projects using a native Windows shell.
 */

import { execSync, type SpawnSyncOptions, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { stdin } from "node:process";
import {
	appendSignal,
	assertSignalId,
	normalizeRepo,
	sessionKey,
	signalsRoot,
} from "../lib/signal-ledger.ts";

// hooks/_lib 는 hook 프로세스가 spawnSync stdin pipe 로 실행돼 boot-sensitive.
// relative import 가 stdin race 를 유발했던 회귀 (release-gate pre-destructive-guard
// exit 0 회귀, 2026-04-22 v2.10) 를 피하기 위해 ecosystem-paths 의
// FOLDER_CANDIDATES 를 **여기서는 리터럴로 유지**. 다른 scripts 는
// `lib/ecosystem-paths.ts` 에서 동일 리스트를 import 한다.
const ECOSYSTEM_FOLDER_CANDIDATES_INLINE = [
	"modfolio-ecosystem",
	"modfolio-universe",
] as const;

export interface HookInput {
	tool_name?: string;
	tool_input?: Record<string, unknown>;
	tool_response?: Record<string, unknown>;
	stop_hook_active?: boolean;
	hook_event_name?: string;
	/** Stop/SessionEnd events — absolute path to the session jsonl transcript. */
	transcript_path?: string;
	session_id?: string;
	/** UserPromptSubmit — the prompt text, before Claude processes it. */
	prompt?: string;
	/** SessionStart — `startup|resume|clear|compact|fork` (2.1.251+). 없으면 «모른다» 로 다룬다. */
	source?: string;
	/** SessionStart · PreModelSwitch — 세션 모델 id (생략될 수 있다). */
	model?: string;
	/** SessionStart(resume) — 캐시가 식었는지와 재캐시 추정 비용 (2.1.251+). 판단 억제용 신호. */
	resume?: { is_stale?: boolean; re_cache_cost?: number };
	/** PreModelSwitch / PostModelSwitch — 전환 전·후 모델. */
	from_model?: string;
	to_model?: string;
	cwd?: string;
}

/** Maximum ms to wait for the Claude Code hook runner to close stdin. */
const STDIN_TIMEOUT_MS = 5000;

/**
 * Read the JSON hook event from stdin. Returns empty object if stdin is
 * empty, unparseable, or not closed within STDIN_TIMEOUT_MS. The timeout
 * is defensive — in practice Claude Code pipes the JSON and closes stdin
 * immediately, but a misconfigured runner must never hang the commit.
 *
 * ⚠ FAIL-OPEN RACE, fixed 2026-07-21 — read this before "simplifying" it.
 *
 * The old implementation attached `for await (const chunk of stdin)` to the
 * Node-compat stream. When the hook's module graph took slightly longer to
 * resolve (one extra non-builtin import is enough), the parent had already
 * written the payload AND closed the pipe before the async iterator attached,
 * and the iterator then yielded ZERO chunks — `readHookInput()` returned `{}`,
 * every field came back undefined, and the guard exited 0. A *guard that
 * silently allows* is worse than no guard.
 *
 * Measured on the hub: `pre-orbit-writ-guard` blocked only 25/30 identical
 * spawnSync invocations; `pre-destructive-guard` passed 30/30 purely because
 * its module graph was smaller — i.e. every hook carried the same latent bug,
 * masked by boot speed. This is the same failure family as the v2.10 note
 * above about a relative import; the real variable was never "which import"
 * but "how long until the first stdin read".
 *
 * `Bun.stdin.text()` reads the whole stream from its buffered start, so a
 * closed-but-buffered pipe still yields its bytes regardless of boot timing.
 * The iterator path stays as a fallback for non-Bun runtimes.
 */
export async function readHookInput(): Promise<HookInput> {
	const read = (async () => {
		// Preferred: Bun's whole-stream read — immune to late-attach data loss.
		const bunStdin = (
			globalThis as { Bun?: { stdin?: { text?: () => Promise<string> } } }
		).Bun?.stdin;
		if (typeof bunStdin?.text === "function") {
			return await bunStdin.text();
		}
		let data = "";
		for await (const chunk of stdin) data += chunk;
		return data;
	})();

	const timer = new Promise<string>((resolveTimer) => {
		setTimeout(() => resolveTimer(""), STDIN_TIMEOUT_MS).unref?.();
	});

	const data = await Promise.race([read, timer]).catch(() => "");
	if (!data.trim()) return {};
	try {
		const input = JSON.parse(data) as HookInput;
		// 신호 원장의 세션 키·repo 는 판정 시점(exit)에 쓴다 — 페이로드를 다시 읽을 수 없으니 여기서 잡아 둔다.
		guardSignalState.sessionId =
			typeof input.session_id === "string" ? input.session_id : undefined;
		guardSignalState.cwd =
			typeof input.cwd === "string" ? input.cwd : undefined;
		return input;
	} catch {
		return {};
	}
}

/**
 * 가드 판정의 신호 원장 기록(하네스 진화 계획 WP-A · 4.1.9) — **가드 공통 출력 지점**.
 *
 * 가드는 판정을 exit code 로 낸다(2 = 차단). 그래서 판정마다 기록 줄을 따로 두지 않고 프로세스 종료에서 한 번 쓴다 —
 * 새 차단 분기를 더해도 기록이 빠지지 않는다. 가드는 차단 직전에 `guardClass("<계급>")` 로 사건 계급을 선언한다
 * (선언 안 한 차단은 `unclassified` — 계급 없는 차단이 원장에 보이는 것 자체가 고칠 신호다). 경고만 하고 통과시키는 가드는
 * `guardClass("<계급>", "warn")`.
 *
 * - 통과(exit 0)도 쓴다 — 노출 분모. 0·2 밖의 코드(가드가 깨짐 · Claude Code 는 통과로 읽는다)는 `allow` + `guard-error`.
 * - 원시 명령·경로·세션 id 는 싣지 않는다. 세션 id 는 `sessionKey`(기기 안 소금 해시 · 30일)로만.
 * - 기록 실패는 조용하다 — 가드의 판정과 출력(stderr 는 에이전트에게 간다)을 계측이 바꾸면 안 된다. 그래서 미기록은
 *   **행의 부재**로만 보인다(읽는 쪽은 가드 행 0 을 «발화 0» 이 아니라 «미기록일 수 있다» 로 읽는다).
 */
const guardSignalState: {
	sessionId: string | undefined;
	cwd: string | undefined;
	guard: string | null;
	cls: string | null;
	warn: boolean;
} = {
	sessionId: undefined,
	cwd: undefined,
	guard: null,
	cls: null,
	warn: false,
};

/** 이 가드 프로세스의 판정을 종료 시 신호 원장에 남긴다. 가드 맨 위에서 한 번. */
export function recordGuardSignal(guard: string): void {
	assertSignalId("guard", guard);
	if (guardSignalState.guard !== null) return;
	guardSignalState.guard = guard;
	process.on("exit", (code) => {
		try {
			const s = guardSignalState;
			const outcome =
				code === 2
					? "block"
					: code === 0
						? s.warn
							? "warn"
							: "allow"
						: "allow";
			const cls =
				code === 2
					? (s.cls ?? "unclassified")
					: code === 0
						? s.warn
							? (s.cls ?? "unclassified")
							: "none"
						: "guard-error";
			const root = signalsRoot();
			appendSignal(
				{
					kind: "guard",
					ts: new Date().toISOString(),
					repo: normalizeRepo(checkoutRepoName(s.cwd ?? process.cwd())),
					sessionKey: sessionKey(s.sessionId, root),
					guard,
					class: cls,
					outcome,
				},
				{
					shard: process.env.MODFOLIO_SIGNAL_SHARD || String(process.ppid),
					root,
				},
			);
		} catch {
			// 위 머리말 — 계측이 가드의 판정을 바꾸지 않는다.
		}
	});
}

/** 이 판정의 사건 계급을 선언한다(정적 값 · `^[a-z0-9:_-]+$`). `warn` 이면 통과지만 경고로 센다. */
export function guardClass(cls: string, kind?: "warn"): void {
	assertSignalId("class", cls);
	guardSignalState.cls = cls;
	if (kind === "warn") guardSignalState.warn = true;
}

/** Extract the Bash command, if the input was for a Bash tool. */
export function bashCommand(input: HookInput): string {
	const cmd = input.tool_input?.command;
	return typeof cmd === "string" ? cmd : "";
}

/** Extract file paths for Edit / Write / MultiEdit tools. */
export function editedFiles(input: HookInput): string[] {
	const out: string[] = [];
	const fp = input.tool_input?.file_path;
	if (typeof fp === "string") out.push(fp);
	const edits = input.tool_input?.edits;
	if (Array.isArray(edits) && typeof fp === "string") {
		// MultiEdit already captured by file_path above
	}
	return out;
}

/** Return the current git top-level directory, or cwd on failure. */
export function gitRoot(): string {
	try {
		return execSync("git rev-parse --show-toplevel", {
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		return process.cwd();
	}
}

/**
 * 저장소 이름 — 폴더 이름이 아니라 **주 체크아웃**의 폴더 이름.
 *
 * 연결 워크트리는 자기 이름의 폴더에 산다(`~/.modfolio/worktrees/hub-moon`). 폴더 이름을 repo 로
 * 쓰면 허브 워크트리가 자기를 허브로 못 알아보고(자기 건너뛰기 실패) 멤버 워크트리의 기록은
 * `feedback/<워크트리 이름>/` 같은 없는 repo 로 간다 — 2026-09-25 debrief 카드 2장이
 * `repo=hub-moon` 으로 적혔다. 규칙은 `scripts/lib/repo-name.ts` 와 같다: git common dir
 * (`…/<name>/.git`)의 부모 이름. 훅은 멤버에 `.claude/hooks/` 로 설치돼 그 모듈을 import 할 수
 * 없으므로 여기 따로 둔다. git 이 아니거나 common dir 이 `.git` 으로 끝나지 않으면 폴더 이름.
 */
export function checkoutRepoName(root: string): string {
	const common = gitCommonDir(root);
	return common !== undefined && basename(common) === ".git"
		? basename(dirname(common))
		: basename(resolve(root));
}

function gitCommonDir(dir: string): string | undefined {
	try {
		const out = execSync(
			"git rev-parse --path-format=absolute --git-common-dir",
			{
				cwd: dir,
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "ignore"],
			},
		).trim();
		return out === "" ? undefined : out;
	} catch {
		return undefined;
	}
}

/**
 * `dir` 자신이 허브 체크아웃(주 체크아웃이든 연결 워크트리든)인가.
 *
 * 폴더 이름으로는 못 가른다 — 워크트리는 아무 이름에나 산다. 세 표식을 함께 본다:
 * `ecosystem.json` · 패키지 이름 `@modfolio/harness` · `.git`(디렉터리든 워크트리의 파일이든).
 * 설치된 하네스 번들(`node_modules/@modfolio/harness`)도 앞의 둘을 싣고 다니므로 `.git` 과
 * `node_modules` 경로 배제가 그것을 가른다(feedback-send 2026-04-25 P0 와 같은 함정).
 */
function isHubCheckout(dir: string): boolean {
	if (dir.split(sep).includes("node_modules")) return false;
	if (
		!existsSync(join(dir, "ecosystem.json")) ||
		!existsSync(join(dir, ".git"))
	)
		return false;
	try {
		const pkg = JSON.parse(
			readFileSync(join(dir, "package.json"), "utf-8"),
		) as { name?: unknown };
		return pkg.name === "@modfolio/harness";
	} catch {
		// 못 읽으면 «허브 아님» 으로 두고 아래 형제 탐색으로 넘어간다(종전 동작).
		return false;
	}
}

function walkForEcosystem(startDir: string): string | undefined {
	let current = resolve(startDir);
	for (let i = 0; i < 10; i++) {
		if (isHubCheckout(current)) return current;
		for (const folderName of ECOSYSTEM_FOLDER_CANDIDATES_INLINE) {
			const candidate = join(current, folderName);
			if (existsSync(join(candidate, "ecosystem.json"))) return candidate;
		}
		const parent = dirname(current);
		if (parent === current) break;
		current = parent;
	}
	return undefined;
}

/**
 * 허브 체크아웃을 찾는다. `undefined` 면 못 찾은 것이고, 치명인지는 호출자가 정한다.
 *
 * ① 올라가며 각 단계에서 **그 디렉터리 자신이 허브인지** 먼저 보고(허브 워크트리 ·
 *    주 체크아웃), 아니면 형제 이름(`modfolio-ecosystem` → 레거시 `modfolio-universe`)을 찾는다.
 * ② 못 찾으면 **주 체크아웃 자리에서** 다시 찾는다 — 멤버의 연결 워크트리
 *    (`~/.modfolio/worktrees/<이름>`)는 조상에 허브 형제가 없지만 주 체크아웃
 *    (`~/code/<repo>`)은 있다.
 *
 * 종전엔 ①의 형제 이름만 봤다. 허브 워크트리 `~/.modfolio/worktrees/hub-moon` 은 조상 어디에도
 * `modfolio-ecosystem/` 이 없어 허브를 못 찾았고, debrief 카드가 워크트리의 outbox 에 갇혔다
 * (교대 #2~#7 카드 5장 — 워크트리를 지우면 소실 · 2026-09-25 baa0283a 에서 손으로 옮겼다).
 */
export function findEcosystemRoot(startDir: string): string | undefined {
	const found = walkForEcosystem(startDir);
	if (found !== undefined) return found;
	const common = gitCommonDir(resolve(startDir));
	if (common === undefined || basename(common) !== ".git") return undefined;
	const mainCheckout = dirname(common);
	return mainCheckout === resolve(startDir)
		? undefined
		: walkForEcosystem(mainCheckout);
}

/**
 * Detector source files whose regex literals would match their own rules
 * if naively scanned. The ts_ignore_or_any pattern hit 4 times over three
 * weeks because the suppression-directive regex sits as a string literal
 * inside these two files — a regex scanning for TS suppression directives
 * matches the directive text when it appears quoted in source. Rule test
 * functions consult this set to self-exclude.
 */
export const DETECTOR_SOURCE_FILES: ReadonlySet<string> = new Set([
	"scripts/hooks/stop-pattern-history.ts",
	"scripts/hooks/pre-commit-guard.ts",
]);

/**
 * **이 모듈을 import 할 수 없는 스캐너**를 위한 이식 가능한 표식.
 *
 * 위 `DETECTOR_SOURCE_FILES` 는 하네스 **안에서만** 보인다. 멤버 repo 가 손으로 짠
 * 스캐너(`scripts/quality-gate.sh` 류)는 이 TS 모듈에 닿지 못하므로 목록을 쓸 수 없고,
 * 그래서 **하네스가 배포한 검출기 소스를 위반으로 잡는다.** 실측(2026-08-25 전파):
 * `modfolio-studio` 의 `quality-gate.sh` 가 `.claude/hooks/_lib.ts:167` 과
 * `stop-pattern-history.ts:51,56` 을 **P0「오류 우회」 3건**으로 잡아 그 repo 의
 * `quality:all` 을 막았다 — 세 줄 다 억제 지시문을 *탐지하는* 코드다.
 *
 * 마커는 파일과 함께 이동하므로 `grep -L '@modfolio-detector-source'` 한 줄로 어떤
 * 언어의 스캐너든 자기 제외 목록을 만들 수 있고, 새 검출기를 더해도 따라온다.
 *
 * ⚠ **이 마커는 `isDetectorSource()` 에 들어가지 않는다.** 넣으면 같은 면제가 뒷문으로
 * 넓어져 하네스 자신의 검출력이 준다 — `_lib.ts` 는 산문에 지시문 *이름*만 담을 뿐
 * 실제 지시문을 쓰지 않으므로 하네스 규칙(`@ts-expect-error` 실물 매칭)에는 애초에 안 걸린다.
 * 두 기구는 대상이 다르다: **목록 = 하네스 내부 · 마커 = 외부 스캐너.**
 *
 * ⚠ 그리고 마커는 **면제가 아니라 분류**다. 「이 파일은 억제 지시문을 *탐지*한다」는
 * 뜻이지 「여기서는 우회해도 된다」가 아니다.
 */
export const DETECTOR_SOURCE_MARKER = "@modfolio-detector-source";

/**
 * Is `file` one of the detector sources, in EITHER location?
 *
 * The set above lists hub paths (`scripts/hooks/…`), but harness-pull installs
 * these same two files into members at **`.claude/hooks/…`**. A plain
 * `DETECTOR_SOURCE_FILES.has(file)` therefore never matched inside a member, so
 * every member repo has been logging its own synced detector sources as
 * `ts_ignore_or_any` / `biome_ignore_file` violations — the exact false positive
 * the set was created to stop, reintroduced by the sync path.
 *
 * Measured 2026-07-22 across the fleet: 27/27 member repos showed exactly 2
 * ts-ignore files and 1 biome-ignore file, and in every case they were these
 * two synced hooks. That noise fed `memory/pattern-history.jsonl`, which feeds
 * `/dream` and the Muse corpus — so the learning signal was being polluted.
 *
 * Matching on the trailing `hooks/<name>` segment is location-agnostic and
 * survives any future move of the sync target.
 */
export function isDetectorSource(file: string): boolean {
	const normalized = file.replace(/\\/g, "/");
	for (const known of DETECTOR_SOURCE_FILES) {
		const base = known.slice(known.indexOf("hooks/")); // "hooks/<name>.ts"
		if (
			normalized === known ||
			normalized.endsWith(`/${base}`) ||
			normalized === base
		) {
			return true;
		}
	}
	return false;
}

/**
 * Record a hook execution duration to the OTLP collector when reachable.
 * Silent fail when the toolkit is offline — hook latency must not regress
 * (caps at 500ms timeout). Used by post-* hooks to trace timing for
 * agentic-engineering canon §2.3 untrusted-verification chain.
 *
 * Convention: `service.name=modfolio-ecosystem-hooks`, metric name
 * `hook.duration_ms` with attribute `hook.name=<id>`. Aggregation as gauge
 * (collector converts to histogram on ingest if configured).
 */
/**
 * ⚠ **이 함수의 전송은 현재 완료되지 않는다 — 숫자가 없는 것을 «훅이 빠르다» 로 읽지 말 것.**
 *
 * 실측 2026-08-17 (oxlint `--type-aware` 의 `no-floating-promises` 가 단서를 줬다):
 *
 * 1. 호출부(`stop-playbook-attribute` · `user-prompt-playbook-inject`)가 **await 하지
 *    않고**, 곧바로 `.finally(() => process.exit(0))` 이 돈다 → **in-flight POST 가 잘린다.**
 * 2. `OTEL_EXPORTER_OTLP_ENDPOINT` 는 **설정돼 있다**(`.mise.toml:21` ·
 *    `.claude/settings.json:83` = `http://otel.mod-ai.localhost`) → 조기 반환 경로가 아니다.
 *    매번 fetch 를 **시작하고** 매번 잘린다.
 * 3. 그런데 **수집기가 돌지 않는다** — 실측: 컨테이너 5개 중 otel/grafana/tempo/clickhouse
 *    **0**. `curl` HTTP **000**. fetch 는 31~153ms 에 connection refused 로 실패한다.
 *
 * 즉 이 축은 **「측정값 0」이 아니라 「미수집」**이다. 침묵을 커버리지로 세지 않는다
 * (`agent-evidence.md` §「도구가 원리적으로 볼 수 없는 것은 통과가 아니라 미검사다」).
 *
 * **await 를 넣지 않은 이유**: 호출부 중 하나가 `UserPromptSubmit` 훅이고, 하네스 계약이
 * *"per-turn 토큰·지연 0"* 이다(CLAUDE.md). 실측 31~153ms 를 **매 프롬프트마다** 더하는 것은
 * 그 계약 위반이다. 「고치려고 넣은 것이 더 비싸면 그건 수정이 아니다」.
 *
 * **올바른 수정 경로**(아직 안 함): 지연을 로컬 파일에 **동기로** 적고(≈0) 별도 shipper 가
 * 세션 밖에서 밀어낸다. 그러면 per-turn 비용 0 과 실제 수집이 양립한다.
 *
 * ⚠ **이 문단을 쓰면서 한 번 틀렸다.** 처음엔 *"타임아웃이 없다"* 고 적고 250ms 를
 * 추가했는데, **아래에 이미 `AbortSignal.timeout(500)` 이 있었다**(같은 객체, 더 아래줄).
 * 타입 진단(«later overwritten by an object member with the same name»)이 잡았다.
 * 즉 **이 함수는 상한을 갖고 있고, 결함은 「전송이 잘린다」 하나다.** 없는 결함을
 * 문서에 적으면 다음 사람이 그것을 고치려고 시간을 쓴다 — 코드를 끝까지 읽고 쓴다.
 */
export async function recordHookDuration(
	hookName: string,
	durationMs: number,
): Promise<void> {
	const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
	if (!endpoint) return;
	try {
		const url = new URL("/v1/metrics", endpoint);
		await fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				resourceMetrics: [
					{
						resource: {
							attributes: [
								{
									key: "service.name",
									value: { stringValue: "modfolio-ecosystem-hooks" },
								},
							],
						},
						scopeMetrics: [
							{
								metrics: [
									{
										name: "hook.duration_ms",
										unit: "ms",
										gauge: {
											dataPoints: [
												{
													attributes: [
														{
															key: "hook.name",
															value: { stringValue: hookName },
														},
													],
													asDouble: durationMs,
													timeUnixNano: String(Date.now() * 1_000_000),
												},
											],
										},
									},
								],
							},
						],
					},
				],
			}),
			signal: AbortSignal.timeout(500),
		});
	} catch {
		// silent — toolkit unreachable. Hook must not regress when OTEL is offline.
	}
}

/**
 * Git diff names, excluding pattern-history so the Stop pattern hook does
 * not detect itself and loop forever.
 *
 * ⚠ **untracked(신규) 파일을 포함한다** (2026-08-17). 종전에는 `git diff` 두 개만 봤고,
 * 그래서 **이번 세션에 새로 만든 파일은 원리적으로 검사되지 않았다.** 이 워크스테이션의
 * 실제 작업 형태(에이전트가 컴포넌트·CSS 를 새로 만든다)에서 그게 사각의 대부분이다 —
 * 「`git ls-files` 는 새 파일을 게이트에서 숨긴다」(atelier)의 같은 얼굴.
 *
 * 실측으로 확인한 경위: 위반을 심은 `.css` 를 만들고 훅을 돌렸더니 **탐지 0건**이었다.
 * 탐지기가 틀린 게 아니라 **결함을 검사 표면 밖에 심은 것**이었고(③-b), `git add` 로
 * 표면 안에 넣자 즉시 잡혔다. 그 «표면 밖» 이 곧 이 결함이다.
 *
 * `--exclude-standard` 로 .gitignore 를 존중하므로 빌드 산출물은 들어오지 않는다.
 */
export function changedFiles(cwd: string): string[] {
	try {
		const staged = execSync("git diff --name-only --cached", {
			cwd,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		const unstaged = execSync("git diff --name-only", {
			cwd,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		const untracked = execSync("git ls-files --others --exclude-standard", {
			cwd,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		const merged = new Set<string>();
		for (const line of `${staged}\n${unstaged}\n${untracked}`.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			if (trimmed === "memory/pattern-history.md") continue;
			if (trimmed === "memory/pattern-history.jsonl") continue;
			merged.add(trimmed);
		}
		return [...merged].sort();
	} catch {
		return [];
	}
}

/**
 * Bun 동기 sleep — Atomics.wait spec 으로 모든 runtime (Bun, Node.js, Deno) 호환.
 * SharedArrayBuffer 의 Int32Array 0 위치를 0 과 비교 → 항상 timeout 분기 → ms 후 반환.
 * setTimeout 은 microtask 큐에 등록 → for-loop 동기 흐름 차단 X (race 잔존).
 * spawnSync child 와 deadlock 무관 (자기 worker 의 wait, child 와 별개).
 */
function sleepSync(ms: number): void {
	const buf = new SharedArrayBuffer(4);
	const view = new Int32Array(buf);
	Atomics.wait(view, 0, 0, ms);
}

/**
 * spawnSync + 1 회 retry. svelte-kit `.svelte-kit/types/...` race 발생 시
 * (typecheck 가 .svelte-kit/types 가 아직 build 중인데 stat → ENOENT) 100ms 대기
 * 후 1 회 재시도. 일반 ENOENT (e.g. node_modules 부재) 는 retry 무의미 → 명시
 * svelte-kit 패턴만 매치. max retry 1 — 무한 루프 방지.
 *
 * 정공법 — race 해소 root cause = svelte-kit sync 가 비동기 file 생성 중. 짧은
 * wait 으로 충분. 100ms 후에도 잔존하면 실 build 에러 → typecheck 가 자체 진단.
 */
export function spawnSyncWithSvelteKitRetry(
	cmd: string,
	args: readonly string[],
	options: SpawnSyncOptions,
) {
	const result = spawnSync(cmd, args, options);
	if (result.status === 0) return result;
	const stderr = result.stderr?.toString() ?? "";
	const isSvelteKitRace =
		/\.svelte-kit\/.*ENOENT|ENOENT.*\.svelte-kit\/|svelte-kit.*not found|Cannot find module.*\.svelte-kit/.test(
			stderr,
		);
	if (!isSvelteKitRace) return result;
	sleepSync(100);
	return spawnSync(cmd, args, options);
}

/**
 * Absolute path to the bun binary running THIS process — use it instead of the
 * bare string `"bun"` when spawning child processes.
 *
 * Why (2026-07-21, WSL workstation 실측): a bare `spawnSync("bun", …)` resolves
 * through `$PATH`, and `$PATH` is not ours to trust. On this WSL box the Claude
 * Code Bash-tool shell snapshot pins `export PATH=…` **without** `~/.bun/bin`,
 * so `bun` resolved to the Windows npm shim at
 * `/mnt/c/Users/…/Roaming/npm/bun` — a *different, older* bun (1.3.11 vs the
 * native 1.3.14) that spawns its children through cmd.exe and dies on WSL paths
 * with "UNC paths are not supported". The failure is silent-ish and worse than a
 * crash: a gate spawned that way reports FAIL for an environment reason, not a
 * code reason.
 *
 * `process.execPath` is whatever bun is actually executing us, so the child gets
 * the same runtime as the parent — no PATH lookup, no version skew. Falls back
 * to `"bun"` when execPath is not a bun binary (e.g. a script run under node),
 * which keeps behaviour identical to before on every other host.
 *
 * `bunx foo` → `spawnSync(bunExec(), ["x", "foo", …])` (`bunx` is an alias of
 * `bun x`).
 *
 * NOTE this helper is duplicated in `scripts/lib/bun-exec.ts` for hub scripts.
 * The duplication is deliberate: `_lib.ts` is copied standalone into member
 * `.claude/hooks/`, where `scripts/lib/` does not exist. Keep the two in sync.
 */
export function bunExec(): string {
	const exec = process.execPath;
	return exec && /(?:^|[\\/])bun(?:\.exe)?$/i.test(exec) ? exec : "bun";
}

/**
 * svelte-kit 사용 sibling 검출 — typecheck 직전 svelte-kit sync 사전 호출 시 사용.
 * svelte.config.{js,ts} 존재 = svelte-kit project (Astro 등 sibling 은 svelte
 * 만 dep, config 없음).
 */
export function isSvelteKitProject(projectRoot: string): boolean {
	return (
		existsSync(join(projectRoot, "svelte.config.js")) ||
		existsSync(join(projectRoot, "svelte.config.ts"))
	);
}
