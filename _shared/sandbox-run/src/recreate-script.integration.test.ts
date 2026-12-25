import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";

// recreate.sh maps the one-liners the platform and the desktop app hand out onto ic verbs, tested under a real `sh` with a
// stand-in ic that prints its argv: no network, no docker.

const SCRIPT = join(repoRoot(import.meta.url), "_site/site/public/scripts/recreate.sh");
const HASH = "a".repeat(64);
// The handover is a step of its own, so a failure after it is ic's rather than the download's before it (every failed
// rebuild read `fetching-ic` until 2026-11-20).
const HANDOVER = "intentic: [running-ic] handing over to ic…";

const dir = mkdtempSync(join(tmpdir(), "intentic-recreate-"));
const fake = join(dir, "fake-ic");
writeFileSync(fake, "#!/bin/sh\nprintf '%s ' \"$@\"\n");
chmodSync(fake, 0o755);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const shim = (line: string) => spawnSync("sh", [SCRIPT, ...line.split(" ")], { encoding: "utf8", env: { ...process.env, IC_BIN: fake } });

test.each([
    [`abc123 ${HASH}`, `rebuild abc123 ${HASH}`],
    ["abc123", "update abc123"],
    ["abc123 --channel core-stable", "update abc123 --channel core-stable"],
    ["abc123 --rollback", "rollback abc123"],
    ["abc123 --rollback-to 1.200.0", "rollback abc123 --to 1.200.0"],
    ["--dev", "dev"],
    ["--dev abc123", "dev abc123"],
    ["abc123 --restart", "restart abc123"],
    ["abc123 --start", "start abc123"],
    ["abc123 --stop", "stop abc123"],
    ["abc123 --shape --memory 12g --when next-restart", "shape abc123 --memory 12g --when next-restart"],
    ["abc123 --versions", "versions abc123"],
    ["abc123 --watch", "watch abc123"],
    ["abc123 --backup", "backup abc123"],
    ["abc123 --doctor", "doctor abc123"],
    // Into ic's trash, unasked because the app has already asked, and never `--now`, which deletes the data on the spot.
    ["abc123 --remove", "remove abc123 -y"],
])("recreate.sh %s hands over to ic sandbox %s", (line, verb) => {
    expect(shim(line).stdout).toBe(`${HANDOVER}\nsandbox ${verb} `);
});

test.each([
    ["--list", "list --json"],
    ["abc123 --versions --json", "versions abc123 --json"],
    ["abc123 --watch --json", "watch abc123 --json"],
])("recreate.sh %s prints nothing of its own before the JSON a program parses", (line, verb) => {
    expect(shim(line).stdout).toBe(`sandbox ${verb} `);
});

// A wrong command line is the protocol's stop (docs/ops/cli-output-protocol.md), and never read as an overlay hash.
test.each([
    ["slug --channel", "--channel needs the release channel"],
    ["slug --rollback-to", "--rollback-to needs the version or image"],
    ["slug --nonsense", "--nonsense is not an option"],
])("recreate.sh %s stops with exit code 2 and runs nothing", (line, stop) => {
    const { status, stdout, stderr } = shim(line);
    expect([status, stdout]).toEqual([2, ""]);
    expect(stderr).toContain(stop);
});
