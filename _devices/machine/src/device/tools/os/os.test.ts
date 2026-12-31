import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { ScopeError } from "../../policy.js";
import { osChannel, osReboot, osRollback, osStatus, osUpdate } from "./os.js";
import type { OsDeps } from "./verb.js";
import type { IcRun } from "../ic-run.js";
import { grantWith } from "../../device-testing.js";

// The os_* tools are thin callers of `ic os`: what they may do is the device's switches, what they run is the contract's
// argv, and what they answer is ic's JSON read as the contract's. ic is a fake here that records what it was asked.

const scopes = (overrides: Partial<DeviceScopes> = {}): DeviceScopes => grantWith(["shell", "write", "screen", "control", "sandboxes"], overrides);

const fakeIc = (run: IcRun): { readonly deps: OsDeps; readonly asked: { args: readonly string[]; deadlineMs: number | undefined }[] } => {
    const asked: { args: readonly string[]; deadlineMs: number | undefined }[] = [];
    return {
        asked,
        deps: {
            ic: async (args, { deadlineMs }) => {
                asked.push({ args, deadlineMs });
                return run;
            },
        },
    };
};

const ok = (output: string): IcRun => ({ code: 0, output });
const UPDATE = { available: true, version: "2026.10.20.0", digest: "sha256:cc", failed: null };

test("asking for an update is a read: either switch opens it, and it is answered past a note, less what this agent does not know", async () => {
    const ic = fakeIc(ok(`note: the system answered slowly\n${JSON.stringify({ ...UPDATE, newerField: 1 })}\n`));
    expect(JSON.parse(await osUpdate("check", scopes({ sandboxes: "off" }), ic.deps))).toEqual(UPDATE);
    expect(JSON.parse(await osUpdate("check", scopes({ shell: "off" }), ic.deps))).toEqual(UPDATE);
    const blind = scopes({ shell: "off", sandboxes: "off" });
    await expect(osUpdate("check", blind, ic.deps)).rejects.toThrow(/Manage sandboxes on this device/);
    await expect(osStatus(blind, ic.deps)).rejects.toThrow(ScopeError);
    const asked = { args: ["os", "update", "--check", "--json"], deadlineMs: 180_000 };
    expect(ic.asked).toEqual([asked, asked]);
});

// Each restarts every sandbox on the machine, or decides what the next boot runs.
test("every change needs Manage sandboxes, whatever else is on, and is left to finish", async () => {
    const ic = fakeIc(ok("done"));
    const changes = [
        async (grant: DeviceScopes) => await osUpdate("stage", grant, ic.deps),
        async (grant: DeviceScopes) => await osUpdate("apply", grant, ic.deps),
        async (grant: DeviceScopes) => await osRollback(false, grant, ic.deps),
        async (grant: DeviceScopes) => await osRollback(true, grant, ic.deps),
        async (grant: DeviceScopes) => await osReboot(grant, ic.deps),
        async (grant: DeviceScopes) => await osChannel("beta", grant, ic.deps),
    ];
    for (const change of changes) {
        await expect(change(scopes({ sandboxes: "off", destructive: "on" }))).rejects.toThrow(/Manage sandboxes on this device/);
    }
    expect(ic.asked).toEqual([]);
    const said: string[] = [];
    for (const change of changes) {
        said.push(await change(scopes()));
    }
    expect(ic.asked).toEqual(
        [["update"], ["update", "--apply"], ["rollback"], ["rollback", "--apply"], ["reboot"], ["channel", "beta"]].map((verb) => ({ args: ["os", ...verb], deadlineMs: undefined })),
    );
    // What restarts the caller's own sandbox says so, and what waits for the next boot says that.
    expect(said.map((answer) => (answer.includes("the one this call came from included") ? "reboots" : answer.includes("Nothing restarted") ? "waits" : answer))).toEqual(
        ["waits", "reboots", "waits", "reboots", "reboots", "waits"],
    );
});

test("an ic that fails, that is not on Intentic OS, or that answers in no shape this agent reads is said in its own words", async () => {
    await expect(osUpdate("apply", scopes(), fakeIc({ code: 1, output: "error: the system did not answer within 30s" }).deps)).rejects.toThrow(
        /Nothing was rebooted\.\n\nerror: the system did not answer within 30s/,
    );
    await expect(osReboot(scopes(), fakeIc({ code: 3, output: "not Intentic OS" }).deps)).rejects.toThrow(/not running Intentic OS/);
    await expect(osUpdate("check", scopes(), fakeIc(ok(JSON.stringify({ ...UPDATE, available: "soon" }))).deps)).rejects.toThrow(
        /did not answer `ic os update --check --json` in the shape this agent reads/,
    );
    await expect(osStatus(scopes(), fakeIc(ok("error: unrecognized subcommand 'os'")).deps)).rejects.toThrow(/unrecognized subcommand 'os'/);
});
