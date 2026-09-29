/**
 * Post-build: give every built page a `Link` header listing the same-origin
 * subresources its <head> already asks for, so Cloudflare Early Hints (on for
 * this zone) can send a 103 and the browser starts on the font CSS, the two
 * preloaded faces and the module scripts while the HTML is still in flight.
 *
 * Why generated from dist and not written into public/_headers: the file names
 * are content hashes (fonts, _astro). A hand-kept list goes stale on the next
 * `bun run fonts` or the next CSS change and then preloads files that no longer
 * exist. Reading the HTML that is actually shipped cannot drift.
 *
 * Owns only the block between its markers in dist/_headers; the rest of the
 * file (copied from public/_headers) is left as is.
 *
 * Exit: 0 written · 2 undecidable (no dist/_headers, or no HTML pages found —
 * an empty result is not a pass).
 */
import {
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const HEADERS = join(DIST, "_headers");
const BEGIN =
	"# >>> early-hints (scripts/early-hints.ts) — generated at build time";
const END = "# <<< early-hints";
// Workers Static Assets caps _headers at 100 rules; stay well inside it.
const MAX_RULES = 60;

function htmlFiles(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) out.push(...htmlFiles(p));
		else if (name.endsWith(".html")) out.push(p);
	}
	return out;
}

/** dist/index.html → "/" · dist/apps/naviaca/index.html → "/apps/naviaca/" */
function routeOf(file: string): string | null {
	const rel = relative(DIST, file).split(sep).join("/");
	if (rel === "index.html") return "/";
	if (rel.endsWith("/index.html"))
		return `/${rel.slice(0, -"index.html".length)}`;
	return null; // 404.html and any non-directory page: not a navigation target
}

function attr(tag: string, name: string): string | null {
	const m = tag.match(
		new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"),
	);
	return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
}

function sameOrigin(href: string | null): href is string {
	return !!href && href.startsWith("/") && !href.startsWith("//");
}

/** Static relative imports of a built module ("./reveal.x.js"), one level deep. */
function importsOf(src: string): string[] {
	const file = join(DIST, src);
	if (!existsSync(file)) return [];
	const dir = src.slice(0, src.lastIndexOf("/") + 1);
	const out: string[] = [];
	for (const m of readFileSync(file, "utf8").matchAll(
		/(?:from|import)\s*["'](\.\/[^"']+)["']/g,
	)) {
		out.push(dir + (m[1] ?? "").slice(2));
	}
	return out;
}

function linksFor(html: string): string[] {
	const headEnd = html.search(/<\/head>/i);
	const head = headEnd >= 0 ? html.slice(0, headEnd) : html;
	const links: string[] = [];
	for (const tag of head.match(/<link\b[^>]*>/gi) ?? []) {
		const rel = (attr(tag, "rel") ?? "").toLowerCase();
		const href = attr(tag, "href");
		if (!sameOrigin(href)) continue;
		if (rel === "stylesheet") links.push(`<${href}>; rel=preload; as=style`);
		else if (rel === "preload" && attr(tag, "as") === "font") {
			const type = attr(tag, "type");
			links.push(
				`<${href}>; rel=preload; as=font${type ? `; type="${type}"` : ""}; crossorigin`,
			);
		} else if (rel === "modulepreload")
			links.push(`<${href}>; rel=modulepreload`);
	}
	for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) {
		const src = attr(tag, "src");
		if (!sameOrigin(src) || attr(tag, "type") !== "module") continue;
		links.push(`<${src}>; rel=modulepreload`);
		// Astro's per-page entry is a tiny module that imports the shared chunk;
		// hint the chunk too, or it is only discovered after the entry arrives.
		for (const dep of importsOf(src)) links.push(`<${dep}>; rel=modulepreload`);
	}
	return [...new Set(links)];
}

if (!existsSync(HEADERS)) {
	console.error(
		`early-hints: ${HEADERS} not found — public/_headers should be copied by the build`,
	);
	process.exit(2);
}

const rules: string[] = [];
for (const file of htmlFiles(DIST).sort()) {
	const route = routeOf(file);
	if (!route) continue;
	const links = linksFor(readFileSync(file, "utf8"));
	if (links.length === 0) continue;
	rules.push(`${route}\n  Link: ${links.join(", ")}`);
}

if (rules.length === 0) {
	console.error(
		"early-hints: no built page produced a Link header — undecidable, not a pass",
	);
	process.exit(2);
}
if (rules.length > MAX_RULES) {
	console.error(
		`early-hints: ${rules.length} page rules exceed the budget of ${MAX_RULES}`,
	);
	process.exit(2);
}

const current = readFileSync(HEADERS, "utf8");
const start = current.indexOf(BEGIN);
const stop = current.indexOf(END);
const base =
	start >= 0 && stop > start
		? current.slice(0, start) + current.slice(stop + END.length)
		: current;
const block = [BEGIN, ...rules, END].join("\n");
writeFileSync(HEADERS, `${base.trimEnd()}\n\n${block}\n`);
console.log(`early-hints: ${rules.length} page rule(s) → dist/_headers`);
