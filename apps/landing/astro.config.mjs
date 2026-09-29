import { defineConfig } from "astro/config";

export default defineConfig({
	output: "static",
	// Pages are built as <route>/index.html, and Workers Static Assets
	// (html_handling auto-trailing-slash) answers "/contact" with a 307 to
	// "/contact/". Internal links therefore use the slash form — measured
	// 2026-09-30, every nav click paid one extra round trip before this.
	// "always" makes the dev server hold the same rule so a slashless link fails
	// locally instead of costing a redirect in production.
	trailingSlash: "always",
	build: {
		// Every page's CSS goes into its <style>, so first paint waits on no
		// same-origin stylesheet round trip. Measured 2026-09-30: requests to this
		// zone land on distant colos (BOS/ATL, ttfb 0.5–0.9s), so one render-blocking
		// request costs about one ttfb. The page CSS is ~20–33KB raw per page and
		// compresses to a few KB — cheaper than that round trip. The font CSS stays
		// an external, content-hashed, immutable file (src/fonts-href.ts).
		inlineStylesheets: "always",
	},
});
