import {
    distroOutcome,
    holdingBack,
    keyringSweep,
    lingerAction,
    linkIsOurs,
    machineSweep,
    purgeChoice,
    windowsCleanupScript,
} from "./plan.js";

/* What `uninstall --purge` decides, pure: no file system, no registry, no process. What happens on a real tree is the
   removal itself, which no test runs against the home of whoever runs the suite. */

test("--delete-data alone implies --purge; --purge alone keeps the data", () => {
    expect(purgeChoice({ purge: true })).toEqual({ purge: true, deleteData: false });
    expect(purgeChoice({ deleteData: true })).toEqual({ purge: true, deleteData: true });
});

const STAMP = "2026-10-05T22-45-00-000Z";

describe("machineSweep", () => {
    const names = ["bin", "mutagen", "machine.log", "device.json", "sync.json", "restore", "audit.jsonl", "audit.jsonl.1", "runs", "stacks", "trash", "machine.json"];

    it("keeps the restore points, every audit log and the deployed stacks, and removes the rest", () => {
        const sweep = machineSweep(names, [], false);
        expect(sweep.keep).toEqual(["restore", "audit.jsonl", "audit.jsonl.1", "stacks"]);
        expect(sweep.remove).toEqual(["bin", "mutagen", "machine.log", "device.json", "sync.json", "runs", "trash", "machine.json"]);
    });

    it("keeps what a sandbox moved to the trash and removes what the upkeep put there", () => {
        const sweep = machineSweep(["trash", "bin"], [STAMP, `${STAMP}-sync`, `${STAMP}-intentic-host`], false);
        expect(sweep.keep).toEqual([`trash/${STAMP}`]);
        expect(sweep.remove).toEqual([`trash/${STAMP}-sync`, `trash/${STAMP}-intentic-host`, "bin"]);
    });

    it("removes everything with --delete-data, data included", () => {
        expect(machineSweep(names, [STAMP], true)).toEqual({ remove: names, keep: [] });
    });

    it("never counts a name that only starts like the audit log's folder, the restore points or the stacks as data", () => {
        expect(machineSweep(["restore-old", "audit", "stacks-old"], [], false).keep).toEqual([]);
    });
});

test("a purge keeps the keyring's vault, its keys and its record: the passwords stay openable with the same passphrase", () => {
    expect(keyringSweep(["vault.json", "keys.json", "audit.jsonl", "audit.jsonl.1", "keyring.log", "keyring.pid", "keyring.sock", "linger-enabled"], false)).toEqual({
        remove: ["keyring.log", "keyring.pid", "keyring.sock", "linger-enabled"],
        keep: ["vault.json", "keys.json", "audit.jsonl", "audit.jsonl.1"],
    });
});

test("what is held back moves from what goes to what stays, and nothing else", () => {
    expect(holdingBack({ remove: ["bin", "runs"], keep: ["restore"] }, ["bin"])).toEqual({ remove: ["runs"], keep: ["restore", "bin"] });
    expect(holdingBack({ remove: ["runs"], keep: [] }, ["bin"])).toEqual({ remove: ["runs"], keep: [] });
});

test("lingering is turned off only where the agent's marker says it turned it on", () => {
    expect(lingerAction(true, true)).toBe("disable");
    expect(lingerAction(false, true)).toBe("theirs");
    expect(lingerAction(true, undefined)).toBe("unknown");
});

// 252 is stricli's InvalidArgument (-4) as a Linux exit status, an agent from before --purge; null is a deadline that stopped it.
test("a distro's purge is read from its agent's exit code, as wsl.exe passes it through", () => {
    expect([0, 64, 252, 1, null].map((code) => distroOutcome(code))).toEqual(["purged", "no-agent", "older", "failed", "failed"]);
});

test("a link is ours when it points at the agent or into its bin folder, dangling or not, and only then", () => {
    const bin = "/home/dev/.intentic/machine/bin";
    const agent = `${bin}/intentic-machine`;
    const ours = (target: string | undefined) => linkIsOurs(target, agent, bin);
    expect([agent, `${agent}.uninstalling`].map(ours)).toEqual([true, true]);
    expect(["/usr/local/bin/intentic-machine", `${bin}2/intentic-machine`, undefined].map(ours)).toEqual([false, false, false]);
});

describe("windowsCleanupScript", () => {
    const script = windowsCleanupScript(4242, [String.raw`C:\Users\a\.intentic\machine\bin`, String.raw`C:\Users\a\AppData\Local\Temp\intentic-machine-uninstalled-4242.exe`], [
        String.raw`C:\Users\a\.intentic\machine`,
        String.raw`C:\Users\a\.intentic`,
    ]);

    it("waits for this process before it removes anything", () => {
        expect(script.indexOf("Wait-Process -Id 4242")).toBeLessThan(script.indexOf("Remove-Item"));
    });

    it("names each path as a literal, so a quote in a profile's name cannot end it", () => {
        expect(windowsCleanupScript(1, [String.raw`C:\Users\O'Brien\.intentic\machine\bin`], [])).toContain(String.raw`'C:\Users\O''Brien\.intentic\machine\bin'`);
    });

    it("removes a folder at the end only when nothing is left in it, inner folders first", () => {
        expect(script).toContain("-not (Get-ChildItem -LiteralPath $d -Force)");
        expect(script.indexOf(String.raw`'C:\Users\a\.intentic\machine'`)).toBeLessThan(script.lastIndexOf(String.raw`'C:\Users\a\.intentic'`));
    });
});
