import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { unstubbed } from "@intentic/testing";
import { AsyncIteratorClass } from "@orpc/server";
import type { Services } from "../../composition.js";
import { NIX_VOLUME_MARK, type NixStoreVolume } from "../../environment/nix/nix-store-volume.js";
import { manageDeviceSandbox } from "../device-reports.js";
import type { HostClient } from "../host-peer.js";
import { icMountsNixVolume, type NixVolumeCase, nixVolumeRefusalOf, recreatesContainer } from "./nix-volume-gate.js";

// On rog (2026-12-09) a sandbox built from main asked its device for a rebuild; the device's released ic 1.444.0 made the
// container again without the Nix volume, and every Nix tool was gone. A recreate of THIS sandbox is refused before it
// reaches an ic that old while the store lives on its volume (flows/nix-volume-gate.ts).

const OLD_IC = { path: "C:\\Users\\radar\\.intentic\\ic\\bin\\ic.exe", version: "1.444.0" };
const NEW_IC = { ...OLD_IC, version: "1.445.0" };

const nixCase = (flow: Partial<DeviceSandboxFlow> & Pick<DeviceSandboxFlow, "op">, over: Partial<NixVolumeCase> = {}): NixVolumeCase => ({
    id: "rog",
    flow: { slug: "sandbox-abc", ...flow },
    ownSlug: "sandbox-abc",
    ic: OLD_IC,
    savedForRestart: undefined,
    ...over,
});

// The store as given, counting how often it was read: it is read only for a recreate an old ic would carry out.
const storeOf = (where: NixStoreVolume | undefined) => {
    let reads = 0;
    return {
        read: async () => {
            reads += 1;
            return where;
        },
        reads: () => reads,
    };
};

test("the ops that make the container again are the ones gated, and a start or restart only with a shape saved", () => {
    for (const op of ["update", "rebuild", "rollback", "reconnect", "move-prepare", "move-in"] as const) {
        expect(recreatesContainer({ op, slug: "s" }, undefined)).toBe(true);
    }
    for (const op of ["apply", "stop", "sleep", "prepare", "prepare-background", "forget-shape", "logs", "remove", "set-egress", "move-out"] as const) {
        expect(recreatesContainer({ op, slug: "s" }, true)).toBe(false);
    }
    expect(recreatesContainer({ op: "set-shape", slug: "s", when: "now" }, undefined)).toBe(true);
    expect(recreatesContainer({ op: "set-shape", slug: "s", when: "nextRestart" }, undefined)).toBe(false);
    expect(recreatesContainer({ op: "reshape", slug: "s" }, undefined)).toBe(true);
    expect(recreatesContainer({ op: "reshape", slug: "s", later: true }, undefined)).toBe(false);
    expect(recreatesContainer({ op: "restart", slug: "s" }, true)).toBe(true);
    expect(recreatesContainer({ op: "start", slug: "s" }, false)).toBe(false);
    // Not read: a plain restart keeps the container, mounts and all.
    expect(recreatesContainer({ op: "restart", slug: "s" }, undefined)).toBe(false);
});

test("an ic mounts the volume from the release after 1.444.0, and a working-tree build does", () => {
    expect(icMountsNixVolume("1.444.0")).toBe(false);
    expect(icMountsNixVolume("1.443.12")).toBe(false);
    expect(icMountsNixVolume("1.444.1")).toBe(true);
    expect(icMountsNixVolume("1.445.0")).toBe(true);
    expect(icMountsNixVolume("2.0.0")).toBe(true);
    expect(icMountsNixVolume("0.0.0")).toBe(true);
});

test("a rebuild of this sandbox through an ic that drops the volume is refused, naming the device, its ic and the way out", async () => {
    const mounted = await nixVolumeRefusalOf(nixCase({ op: "rebuild", hash: "h" }), storeOf("mounted").read);
    expect(mounted).toEqual({ refusal: expect.stringContaining('the ic on "rog" (1.444.0) starts a sandbox without that volume') });
    const said = mounted !== undefined && "refusal" in mounted ? mounted.refusal : "";
    expect(said).toContain("intentic-nix-sandbox-abc");
    expect(said).toContain('Nothing was changed. Update the Intentic agent on "rog" to a release newer than 1.444.0 (it brings its own ic), then rebuild.');
    // Already detached: the next container would lack it too, and the newer ic is what brings it back.
    const detached = await nixVolumeRefusalOf(nixCase({ op: "update" }), storeOf("detached").read);
    const again = detached !== undefined && "refusal" in detached ? detached.refusal : "";
    expect(again).toContain("which this container was already started without");
    expect(again).toContain("then update: that brings the store back");
    const restart = await nixVolumeRefusalOf(nixCase({ op: "restart" }, { savedForRestart: true }), storeOf("mounted").read);
    expect(restart !== undefined && "refusal" in restart ? restart.refusal : "").toContain("then restart it.");
});

test("everything else goes, and the store is read only when an old ic would recreate this sandbox", async () => {
    const cases: [NixVolumeCase, NixStoreVolume | undefined][] = [
        [nixCase({ op: "rebuild" }, { ic: NEW_IC }), "mounted"],
        [nixCase({ op: "rebuild" }, { ic: { ...OLD_IC, version: "0.0.0" } }), "mounted"],
        [nixCase({ op: "rebuild", slug: "another-sandbox" }), "mounted"],
        [nixCase({ op: "rebuild" }, { ownSlug: undefined }), "mounted"],
        [nixCase({ op: "apply", hash: "h" }), "mounted"],
        [nixCase({ op: "restart" }, { savedForRestart: false }), "mounted"],
        [nixCase({ op: "set-shape", when: "nextRestart" }), "mounted"],
    ];
    for (const [given, where] of cases) {
        const store = storeOf(where);
        expect(await nixVolumeRefusalOf(given, store.read)).toBeUndefined();
        expect(store.reads()).toBe(0);
    }
    // A sandbox whose store never lived on a volume (none, or the /history/nix bind) has nothing to lose.
    const never = storeOf(undefined);
    expect(await nixVolumeRefusalOf(nixCase({ op: "rebuild" }), never.read)).toBeUndefined();
    expect(never.reads()).toBe(1);
});

test("a device that did not say which ic it runs is let through, for the caller to log, only while there is a volume", async () => {
    expect(await nixVolumeRefusalOf(nixCase({ op: "rebuild" }, { ic: undefined }), storeOf("mounted").read)).toEqual({ unknownIc: true });
    expect(await nixVolumeRefusalOf(nixCase({ op: "rebuild" }, { ic: undefined }), storeOf(undefined).read)).toBeUndefined();
});

describe("through the relay every device op takes", () => {
    let history = "";
    beforeEach(() => {
        history = mkdtempSync(join(tmpdir(), "nix-volume-gate-"));
        // Remembered as a volume, so the store lives on one whether or not this machine has /nix mounted.
        writeFileSync(join(history, NIX_VOLUME_MARK), `${JSON.stringify({ volume: "intentic-nix-sandbox-abc" })}\n`);
    });
    afterEach(() => rmSync(history, { recursive: true, force: true }));

    // What manageDeviceSandbox reads for the ops sent here (no runner, egress, create or reconnect); any other member throws.
    const servicesFor = (ic: typeof OLD_IC | undefined) => {
        const sent: DeviceSandboxFlow[] = [];
        const warned: string[] = [];
        const facts: DeviceFacts = { os: "Windows 11", arch: "x64", shell: "powershell", home: "C:\\Users\\radar", roots: [] };
        if (ic !== undefined) {
            facts.ic = ic;
        }
        const services = unstubbed<Services>("services", {
            config: unstubbed<Services["config"]>("config", {
                historyRoot: history,
                sandbox: unstubbed<Services["config"]["sandbox"]>("sandbox", { name: "intentic-sandbox-sandbox-abc" }),
            }),
            logger: unstubbed<Services["logger"]>("logger", { warn: (_fields: unknown, message?: unknown) => void warned.push(String(message)) }),
            hostHub: unstubbed<Services["hostHub"]>("hostHub", {
                state: () => ({ online: true, facts }),
                client: () =>
                    unstubbed<HostClient>("client", {
                        runSandboxFlow: async (flow: DeviceSandboxFlow) => {
                            sent.push(flow);
                            const said: DeviceFlowLine[] = [{ kind: "result", message: "done" }];
                            return new AsyncIteratorClass<DeviceFlowLine, void>(
                                async () => {
                                    const value = said.shift();
                                    return value === undefined ? { done: true, value: undefined } : { done: false, value };
                                },
                                async () => undefined,
                            );
                        },
                    }),
            }),
        });
        return { services, sent, warned };
    };
    const drain = async (flow: AsyncGenerator<DeviceFlowLine>): Promise<DeviceFlowLine[]> => {
        const lines: DeviceFlowLine[] = [];
        for await (const line of flow) {
            lines.push(line);
        }
        return lines;
    };

    test("refuses the rebuild before anything reaches the device, and relays it to a device whose ic mounts the volume", async () => {
        const old = servicesFor(OLD_IC);
        await expect(drain(manageDeviceSandbox(old.services, "rog", { op: "rebuild", slug: "sandbox-abc", hash: "h" }))).rejects.toThrow(
            /Nothing was changed\. Update the Intentic agent on "rog" to a release newer than 1\.444\.0/,
        );
        expect(old.sent).toEqual([]);
        // Not a recreate: goes as before.
        await drain(manageDeviceSandbox(old.services, "rog", { op: "stop", slug: "sandbox-abc" }));
        expect(old.sent).toEqual([{ op: "stop", slug: "sandbox-abc" }]);
        const current = servicesFor(NEW_IC);
        await drain(manageDeviceSandbox(current.services, "rog", { op: "rebuild", slug: "sandbox-abc", hash: "h" }));
        expect(current.sent).toEqual([{ op: "rebuild", slug: "sandbox-abc", hash: "h" }]);
    });

    test("relays to a device whose ic is unknown, and logs that it could not tell", async () => {
        const unknown = servicesFor(undefined);
        await drain(manageDeviceSandbox(unknown.services, "rog", { op: "update", slug: "sandbox-abc" }));
        expect(unknown.sent).toEqual([{ op: "update", slug: "sandbox-abc" }]);
        expect(unknown.warned).toEqual([expect.stringContaining("did not say which ic it runs: relayed anyway")]);
    });
});
