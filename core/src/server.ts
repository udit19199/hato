import { enableCompileCache } from "node:module";
import { join } from "node:path";
import { defaultStateDir } from "./state-dir.ts";

const stateFlag = process.argv.indexOf("--state");
enableCompileCache(join(stateFlag >= 0 ? process.argv[stateFlag + 1] : defaultStateDir(), "compile-cache"));
await import("./serve.ts");
