import { readFileSync } from "node:fs";
import { mirrorRequest, servedVersion } from "./forwarder-command.js";

const forwarder = (version: string, rest = " --log-level=info"): string => `.mutagen/agents/${version}/mutagen-agent forwarder${rest}`;

test("a mirror's connection is asked for setup's probe or a port's forward, whichever Mutagen the computer runs", () => {
    expect(mirrorRequest("true")).toEqual({ kind: "probe" });
    for (const version of ["0.14.0", "0.16.6", "0.17.6", "0.18.1"]) {
        expect(mirrorRequest(forwarder(version))).toEqual({ kind: "forward", version });
    }
    expect(mirrorRequest(forwarder("0.18.1", ""))).toEqual({ kind: "forward", version: "0.18.1" });
});

test.each([
    ["a shell", undefined],
    ["a shell asked for with nothing", ""],
    ["a command", "cat /root/.ssh/authorized_keys"],
    ["a command that starts as the probe does", "true; id"],
    ["a command behind the helper's name", `${forwarder("0.18.1")}; id`],
    ["a command on the next line", `${forwarder("0.18.1")}\nid`],
    ["a helper named by a path of its own", `/tmp/${forwarder("0.18.1")}`],
    ["a version that is a path", forwarder("../../../bin")],
    ["the helper that syncs files", ".mutagen/agents/0.18.1/mutagen-agent synchronizer --log-level=info"],
    ["the helper's install", "./.mutagen-agent0b5f install"],
    ["a copy", "scp -t /root/x"],
    ["the sftp server", "/usr/lib/openssh/sftp-server"],
])("%s is refused, with what to do about it", (_what, command) => {
    expect(mirrorRequest(command)).toEqual({ kind: "refused", why: expect.stringContaining("pairs it again with file sync") });
});

test("a Mutagen this sandbox cannot answer is told what to update", () => {
    for (const version of ["0.13.1", "0.19.0", "1.0.0", "0.18.1-dev"]) {
        expect(mirrorRequest(forwarder(version))).toEqual({
            kind: "refused",
            why: expect.stringContaining("Update the Intentic agent on this computer"),
        });
    }
});

// The helper is answered for here, so a newer Mutagen on the computers needs its protocol read before the pin moves:
// this fails on the pin's own change rather than on every mirror.
test("the Mutagen the computers' agent runs is one of those answered", () => {
    const pinned = readFileSync(new URL("../../../../../_devices/machine/src/sync/binary/mutagen-binary.ts", import.meta.url), "utf8");
    const version = /const MUTAGEN_VERSION = "([^"]+)"/.exec(pinned)?.[1] ?? "";
    expect(servedVersion(version)).toEqual(version.split(".").map(Number) as [number, number, number]);
});
