import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homeDir } from "@intentic/local-agent";
import { icHome, readChannelSlugs } from "./swap-records.js";

/* What is left of ic's channel records here: where they live and which files are one. */

// The keeper's answer to "what runs here" while Docker is down: every record, a swap in it or not, and nothing else.
test("every record is a sandbox this environment's ic knows, whatever its phase, and no other file is", async () => {
    const home = mkdtempSync(join(tmpdir(), "ic-home-"));
    const files = {
        "sandbox-work.channel": "channel=stable\nswap_phase=cutover\nswap_at=1800000000000\n",
        "sandbox-idle.channel": "channel=stable\ncurrent=img:1\n",
        // ic names a sandbox with a public hostname by that hostname's first label, which itself starts `sandbox-`.
        "sandbox-sandbox-0123456789ab.channel": "channel=stable\n",
        "sandbox-.channel": "channel=stable\n",
        "sandbox-work.channel.before": "channel=stable\n",
        "sandbox-work.log": "channel=stable\n",
    };
    for (const [name, text] of Object.entries(files)) {
        writeFileSync(join(home, name), text);
    }
    expect(await readChannelSlugs(home)).toEqual(["idle", "sandbox-0123456789ab", "work"]);
    expect(await readChannelSlugs(join(tmpdir(), "ic-home-that-was-never-made"))).toEqual([]);
});

test("ic's home is INTENTIC_HOME when set, else .intentic under this agent's home", () => {
    expect(icHome({ INTENTIC_HOME: "/srv/ic" })).toBe("/srv/ic");
    expect(icHome({ INTENTIC_HOME: "" })).toBe(join(homeDir(), ".intentic"));
});
