import { readFileSync } from "node:fs";
import vm from "node:vm";

process.env.TZ = "UTC";

const loaded = new Set();

// The page's scripts are classic scripts: browsers refuse ES modules on a page opened from file://.
// They run in the test's own realm, so deepEqual sees the same prototypes, and each script runs once per test file.
export function loadScripts(files, globals) {
  for (const file of files.filter((name) => !loaded.has(name))) {
    vm.runInThisContext(readFileSync(new URL(`../dashboard/src/${file}`, import.meta.url), "utf8"), { filename: file });
    loaded.add(file);
  }
  return Object.fromEntries(globals.map((name) => [name, vm.runInThisContext(name)]));
}
