#!/usr/bin/env node
// Session-retry gateway-dist overlay applier — corrected patch source.
// Card: 3818ab65-2cdd-4f42-b295-35324ab1752e (overlay TDZ fix, 2026-11-25).
//
// Provenance: the retry hunks are the dist-level port of the source-level
// retry merged as bafa1031 (merge of 847611dcaa + 8dbc7ae7133, card 07559577
// line) — NOT db18658d207. The 2026-11-25 release assembly transcribed the
// runtime-chunk call site with a later-declared same-scope const `_` as the
// 3rd argument (deterministic V8 TDZ: 10/10 failed boots, unit dead ~7.5 min,
// incident record: Ava workspace data/ops/incident-gateway-firststart-tdz-2026-11-25.md).
// The in-place hot-fix (live sha 5d95b8f7…) passes the shadowed lane const
// `c` instead — boots, but the abort wiring is silently inert.
//
// This applier reproduces the overlay with the corrected call site: the 3rd
// argument is the runRequest AbortSignal captured from the request-context
// object declared above the call block (`_.signal`; that object's `signal`
// property is runRequest's AbortSignal parameter). The capture is hoisted as
// `const admissionSignal = _.signal;` into the enclosing block because the
// call site's own block declares a later `const _` (block-scoped TDZ shadow:
// a bare `_` or `_.signal` AT the call site would still throw) and a lane
// const `c` (the abort-inert shadow).
//
// Targets are pinned by stock SHA-256 and fail closed on any mismatch.
// Hashed chunk names are build-specific; on a new gateway build, re-derive
// this script's anchors and hashes from that build (see README.md).
//
// Usage:
//   node apply-overlay.mjs <stock-runtime.mjs> <stock-resources.mjs> <out-dir>
// Writes:
//   <out-dir>/session-transcript-worker-runtime-QukpyJhW.mjs
//   <out-dir>/session-transcript-worker-resources-iRPRFMsU.mjs
// SAFETY: read-only on the inputs; writes only into <out-dir>; no limits raised.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const STOCK_SHA256 = {
	runtime: "104e7338d08dce7d1685181cb26f00baaf41389e6445ad78aa3968b052a1bdec",
	resources: "c3c8808e60bc3e4c89b2a2795bf795846c95c3bc6cd0763453383a10513aaec0",
};

const OUTPUT_NAMES = {
	runtime: "session-transcript-worker-runtime-QukpyJhW.mjs",
	resources: "session-transcript-worker-resources-iRPRFMsU.mjs",
};

// Byte-exact retry helper as inserted into both chunks (tab-indented, single
// implementation; matches the deployed port-release bytes and the source port
// retrySessionHistoryAdmission semantics: 25 ms initial delay, exponential
// growth capped at 1 s, ±50% jitter, request timeout as total deadline,
// abort-signal support, `overloaded`-only retries).
const HELPER = [
	"async function retrySessionHistoryAdmission(admit, timeoutMs, signal) {",
	"\tconst deadline = performance.now() + timeoutMs;",
	"\tlet attempt = 0;",
	"\tfor (;;) {",
	"\t\ttry {",
	"\t\t\treturn await admit();",
	"\t\t} catch (error) {",
	'\t\t\tif (error?.code !== "overloaded") throw error;',
	"\t\t\tconst remaining = deadline - performance.now();",
	'\t\t\tif (remaining <= 0) throw new WorkerTaskError("worker task timed out", "timeout");',
	"\t\t\tsignal?.throwIfAborted();",
	"\t\t\tconst delay = Math.min(remaining, Math.max(1, Math.min(1e3, 25 * 2 ** attempt) * (0.5 + Math.random())));",
	"\t\t\tawait new Promise((resolve, reject) => {",
	"\t\t\t\tlet timer;",
	"\t\t\t\tconst onAbort = () => {",
	'\t\t\t\t\tclearTimeout(timer);',
	'\t\t\t\t\tsignal?.removeEventListener("abort", onAbort);',
	"\t\t\t\t\treject(signal?.reason);",
	"\t\t\t\t};",
	"\t\t\t\ttimer = setTimeout(() => {",
	'\t\t\t\t\tsignal?.removeEventListener("abort", onAbort);',
	"\t\t\t\t\tresolve();",
	"\t\t\t\t}, delay);",
	"\t\t\t\ttimer.unref?.();",
	'\t\t\t\tsignal?.addEventListener("abort", onAbort, { once: true });',
	"\t\t\t});",
	"\t\t\tattempt++;",
	"\t\t}",
	"\t}",
	"}",
].join("\n") + "\n";

// Helper insertion anchor: the last import line of each stock chunk; the
// patched bytes insert a blank line + HELPER immediately after it.
const RUNTIME_HELPER_ANCHOR =
	'import { _ as settleSessionHistoryWorkerEviction, c as maintenanceLane, d as pruneHistoryDatabases, f as refreshDatabaseWorkerPressureSubscription, g as rotateDatabaseWorkers, i as clearDatabaseWorkerIdleRetirement, r as armDatabaseWorkerIdleRetirement, s as historyLane, t as acquireHistoryDatabaseResource, v as targetDiscoveryLane, x as createSessionHistoryWorkerReaders } from "./session-transcript-worker-resources-iRPRFMsU.mjs";\n';
const RESOURCES_HELPER_ANCHOR = 'import path from "node:path";\n';

// Runtime chunk call-site correction (the TDZ fix). The admit call is wrapped
// with a hoisted, correctly bound signal; see the header comment for why the
// argument cannot be `_`/`_.signal` (later `const _` in the same block) or
// `c` (lane const shadow) at the call site itself.
const RUNTIME_CALL_OPEN = {
	from:
		"\t\t\t\t\treturn t ? dispatchCold() : start(_.signal);\n" +
		"\t\t\t\t};\n" +
		"\t\t\t\ttry {\n" +
		"\t\t\t\t\tconst t = await admit((t, i) => {\n",
	to:
		"\t\t\t\t\treturn t ? dispatchCold() : start(_.signal);\n" +
		"\t\t\t\t};\n" +
		"\t\t\t\tconst admissionSignal = _.signal;\n" +
		"\t\t\t\ttry {\n" +
		"\t\t\t\t\tconst t = await retrySessionHistoryAdmission(() => admit((t, i) => {\n",
};
const RUNTIME_CALL_CLOSE = {
	from:
		"\t\t\t\t\t\t}, [], t, g);\n" +
		"\t\t\t\t\t});\n" +
		"\t\t\t\t\tawait f;\n",
	to:
		"\t\t\t\t\t\t}, [], t, g);\n" +
		"\t\t\t\t\t\t}), u, admissionSignal);\n" +
		"\t\t\t\t\tawait f;\n",
};

// Resources chunk call site: `r` is already the request AbortSignal in that
// scope (upstream passes `signal: r` to pool.run at the same site), so the
// wrap passes `r` directly, with the fixed 6e4 deadline matching the
// request timeout used by the surrounding reader.
const RESOURCES_CALL_OPEN = {
	from:
		"\t\t\t\tconst o = await runWithAgentDatabaseReadAdmissionTurn(s, () => n.pool.run(() => {\n",
	to:
		"\t\t\t\tconst o = await retrySessionHistoryAdmission(() => runWithAgentDatabaseReadAdmissionTurn(s, () => n.pool.run(() => {\n",
};
const RESOURCES_CALL_CLOSE = {
	from:
		'\t\t\t\t\tenv: e.kind === "combined-store-topology" ? e.request.options.discovery.env : e.request.env\n' +
		"\t\t\t\t});\n",
	to:
		'\t\t\t\t\tenv: e.kind === "combined-store-topology" ? e.request.options.discovery.env : e.request.env\n' +
		"\t\t\t\t}), 6e4, r);\n",
};

function sha256(data) {
	return createHash("sha256").update(data).digest("hex");
}

function applyOnce(text, replacement, label) {
	const count = text.split(replacement.from).length - 1;
	if (count !== 1) {
		throw new Error(
			`overlay ${label}: expected exactly 1 occurrence of the anchor, found ${count} — refusing to patch`,
		);
	}
	return text.replace(replacement.from, replacement.to);
}

function insertHelper(text, anchor, label) {
	const count = text.split(anchor).length - 1;
	if (count !== 1) {
		throw new Error(
			`overlay ${label}: expected exactly 1 import anchor, found ${count} — refusing to patch`,
		);
	}
	return text.replace(anchor, `${anchor}\n${HELPER}`);
}

function main() {
	const [runtimePath, resourcesPath, outDir] = process.argv.slice(2);
	if (!runtimePath || !resourcesPath || !outDir) {
		console.error(
			"usage: node apply-overlay.mjs <stock-runtime.mjs> <stock-resources.mjs> <out-dir>",
		);
		process.exit(2);
	}

	const runtimeStock = readFileSync(runtimePath, "utf8");
	const resourcesStock = readFileSync(resourcesPath, "utf8");

	const runtimeSha = sha256(runtimeStock);
	const resourcesSha = sha256(resourcesStock);
	if (runtimeSha !== STOCK_SHA256.runtime) {
		throw new Error(
			`runtime stock sha mismatch: expected ${STOCK_SHA256.runtime}, got ${runtimeSha} — wrong or already-patched target`,
		);
	}
	if (resourcesSha !== STOCK_SHA256.resources) {
		throw new Error(
			`resources stock sha mismatch: expected ${STOCK_SHA256.resources}, got ${resourcesSha} — wrong or already-patched target`,
		);
	}

	let runtimePatched = insertHelper(runtimeStock, RUNTIME_HELPER_ANCHOR, "runtime/helper");
	runtimePatched = applyOnce(runtimePatched, RUNTIME_CALL_OPEN, "runtime/call-open");
	runtimePatched = applyOnce(runtimePatched, RUNTIME_CALL_CLOSE, "runtime/call-close");

	let resourcesPatched = insertHelper(resourcesStock, RESOURCES_HELPER_ANCHOR, "resources/helper");
	resourcesPatched = applyOnce(resourcesPatched, RESOURCES_CALL_OPEN, "resources/call-open");
	resourcesPatched = applyOnce(resourcesPatched, RESOURCES_CALL_CLOSE, "resources/call-close");

	mkdirSync(outDir, { recursive: true });
	const runtimeOut = path.join(outDir, OUTPUT_NAMES.runtime);
	const resourcesOut = path.join(outDir, OUTPUT_NAMES.resources);
	writeFileSync(runtimeOut, runtimePatched, { flag: "wx" });
	writeFileSync(resourcesOut, resourcesPatched, { flag: "wx" });

	console.log(`runtime   ${runtimeOut}`);
	console.log(`          sha256 ${sha256(runtimePatched)}`);
	console.log(`resources ${resourcesOut}`);
	console.log(`          sha256 ${sha256(resourcesPatched)}`);
}

main();
