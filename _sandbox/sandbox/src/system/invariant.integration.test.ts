import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checks } from "./invariant.js";
import type { ProcessIdentity } from "@intentic/base/proc-stat";

// 2026-07-31: a second daemon took the container claim, and the first went on converging HOME as if it held it.

const SELF = { pid: 4242, startTimeTicks: 10 };
const OTHER = { pid: 9001, startTimeTicks: 20 };

const fail = (message: string): never => {
    throw new Error(message);
};

const look = async (container: boolean, claim: ProcessIdentity | undefined): Promise<void> => {
    const home = mkdtempSync(join(tmpdir(), "claim-"));
    if (claim !== undefined) {
        writeFileSync(join(home, ".intentic-daemon.json"), JSON.stringify({ ...claim, workspaceRoot: "/work", historyRoot: "/history" }));
    }
    for (const check of checks({ role: { container, roots: true }, home, identity: SELF })) {
        await check.run({ moment: "sweep", fail });
    }
};

test.each<[string, boolean, ProcessIdentity | undefined, RegExp]>([
    ["the owner's claim taken by another daemon, with the pid that took it", true, OTHER, /claim now names process 9001:20/u],
    ["the claim file gone under its owner", true, undefined, /claim file is gone/u],
    ["a guest holding the claim, which locks the sandbox's own daemon out", false, SELF, /running as a guest but holds the container claim/u],
])("reports %s", async (_what, container, claim, says) => {
    await expect(look(container, claim)).rejects.toThrow(says);
});

test.each<[string, boolean, ProcessIdentity | undefined]>([
    ["the owner it names", true, SELF],
    ["a guest beside the daemon that holds it", false, OTHER],
    ["a guest with no claim to be wrong about", false, undefined],
    ["a guest that got the holder's old pid", false, { ...SELF, startTimeTicks: 9 }],
])("says nothing of %s", async (_what, container, claim) => {
    await expect(look(container, claim)).resolves.toBeUndefined();
});
