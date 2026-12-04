import { enableCompileCache, registerHooks } from "node:module";
import { join } from "node:path";
import { defaultStateDir } from "./state-dir.ts";

const stateFlag = process.argv.indexOf("--state");
if (stateFlag >= 0 || !process.argv.includes("--stdio")) enableCompileCache(join(stateFlag >= 0 ? process.argv[stateFlag + 1] : defaultStateDir(), "compile-cache"));
const piBundle = new URL("bundle/index.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href;
registerHooks({
  resolve: (specifier, context, next) => (specifier === "@earendil-works/pi-coding-agent" ? { url: piBundle, shortCircuit: true } : next(specifier, context)),
});
await import("./serve.ts");
