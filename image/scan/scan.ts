/**
 * Entry point for the output scan, run by bin/dsh-vm in a container with no network.
 *
 * The scanner itself is vendored unchanged from Old-GenS/agent-hive (src/output-scan.ts, MIT); see
 * ./README.md. It only reads the patch: it never writes, executes or connects to anything.
 *
 *   node scan.ts <patch-file> < secrets
 *
 * stdin: the host's secret values, one per line. A match blocks; they are never printed. They come
 * in on stdin rather than the environment so they are never written into a container's config.
 *
 * Output: one finding per line, tab-separated: BLOCK|WARN, kind, file, detail (secrets masked).
 * Exit: 0 clean, 1 warnings only, 2 blocked, 3 the scan could not run.
 */
import { existsSync, readFileSync } from "node:fs";
import { scanPatches } from "./output-scan.ts";

const path = process.argv[2];
if (!path || !existsSync(path)) {
  console.error(`scan: patch file not found: ${path ?? "(none)"}`);
  process.exit(3);
}
const secrets = readFileSync(0, "utf8").split("\n").map((s) => s.trim()).filter(Boolean);
const result = scanPatches([path], secrets);
const clean = (s: string): string => s.replace(/[\t\r\n]+/g, " ");
for (const f of result.findings) {
  console.log([f.level === "block" ? "BLOCK" : "WARN", f.kind, clean(f.file), clean(f.detail)].join("\t"));
}
process.exit(result.blocked ? 2 : result.warned ? 1 : 0);
