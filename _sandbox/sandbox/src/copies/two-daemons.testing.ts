import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { standingDaemon } from "./standing-daemon.testing.js";

// Two whole daemons for the real editor to copy between (_tools/e2e/copies): one set up, one empty. Started with their
// connect tokens as arguments; says where they are in one line, and stands until its input closes.

const [fromToken = "", toToken = ""] = process.argv.slice(2);
const [from, to] = [await standingDaemon("source", fromToken), await standingDaemon("target", toToken)];
mkdirSync(join(from.workspace, "notes"), { recursive: true });
writeFileSync(join(from.workspace, "notes/plan.md"), "Ship it.\n");
writeFileSync(join(from.workspace, "AGENTS.md"), "Write tests.\n");
await from.services.sandboxSecrets.set("SHOP_KEY", "not-a-real-key");
await from.services.capabilities.upsert({ id: "fly", kind: "cli", config: { provider: "fly", token: "not-a-real-token", org: "shop" } });

// The one line its starter reads.
process.stdout.write(`${JSON.stringify({ from: { url: from.url, workspace: from.workspace }, to: { url: to.url, workspace: to.workspace } })}\n`);

process.stdin.resume();
await new Promise((resolve) => process.stdin.once("close", resolve));
await Promise.all([from.close(), to.close()]);
process.exit(0);
