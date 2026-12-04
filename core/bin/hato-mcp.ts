import { defaultSocketPath } from "../src/client.ts";
import { serveMcp } from "../src/mcp.ts";

const flag = process.argv.indexOf("--socket");
serveMcp(process.stdin, process.stdout, flag === -1 ? defaultSocketPath() : process.argv[flag + 1]);
