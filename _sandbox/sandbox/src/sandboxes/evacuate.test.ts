import type { SandboxEvacuateLine } from "@intentic/sandbox-contract/schemas/device-move";
import type { Device, DeviceFlowLine, DeviceSandbox, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { evacuationFits } from "@intentic/sandbox-contract/schemas/device-move";
import { evacuate, evacuationOrder, planEvacuation } from "./evacuate.js";
import { createMoveLedger, type MoveGateDeps } from "./move-gate.js";

// Emptying a computer is the editor's move, one sandbox after another: the page's own last, the sizes checked against
// the target's room before anything stops, a failed one left where it was while the rest go on.

const MOVE = (step: Record<string, unknown>): DeviceFlowLine => ({ kind: "line", text: `intentic-move: ${JSON.stringify(step)}` });
const facts = (free?: number): DeviceFacts => ({
    os: "Linux",
    arch: "x64",
    shell: "/bin/bash",
    home: "/home/r",
    roots: ["/home/r"],
    features: ["sandbox-move", "sandbox-move-pq"],
    ...(free === undefined ? {} : { disk: { path: "/var/lib/docker", freeBytes: free, totalBytes: free * 2 } }),
});
const box = (slug: string, diskBytes: number): DeviceSandbox => ({ slug, container: `intentic-sandbox-${slug}`, name: slug, running: true, image: "img", usage: { diskBytes } });
const device = (hostId: string, sandboxes: DeviceSandbox[], free?: number): Device => ({
    key: hostId,
    label: hostId,
    hostId,
    card: hostId,
    machineId: `${hostId}-m`,
    online: true,
    facts: facts(free),
    sandboxes,
});

const fake = (from: Device, to: Device, fails: ReadonlySet<string> = new Set()) => {
    const sent: { readonly id: string; readonly flow: DeviceSandboxFlow }[] = [];
    const deps: MoveGateDeps = {
        devices: async () => [from, to],
        manages: async () => true,
        selfSlug: () => "page",
        moveId: () => "0123456789abcdef",
        ledger: createMoveLedger(),
        async *runFlow(id, flow) {
            sent.push({ id, flow });
            if (flow.op === "move-out" && flow.move?.stage === "plan") {
                yield MOVE({ step: "plan", plan: { v: 1, slug: flow.slug, bytes: 1_000, running: true } });
                yield { kind: "result", message: "planned" };
                return;
            }
            if (flow.op === "move-prepare") {
                if (fails.has(flow.slug)) {
                    yield { kind: "error", message: "no room for the image" };
                    return;
                }
                yield MOVE({ step: "ready", publicKey: "a2V5", listen: ["10.0.0.2:1"], port: 1 });
                yield MOVE({ step: "moved" });
                return;
            }
            if (flow.op === "move-out") {
                yield MOVE({ step: "key", publicKey: "c291cmNl" });
                yield MOVE({ step: "connected", via: "direct" });
                yield MOVE({ step: "stopping" });
                yield MOVE({ step: "moved", to: "z440" });
                return;
            }
            yield { kind: "result", message: "done" };
        },
        relay: async () => ({ close: async () => undefined }),
    };
    return { deps, sent };
};

const collect = async (lines: AsyncGenerator<SandboxEvacuateLine>): Promise<SandboxEvacuateLine[]> => {
    const all: SandboxEvacuateLine[] = [];
    for await (const line of lines) {
        all.push(line);
    }
    return all;
};

it("moves the page's own sandbox last", () => {
    expect(evacuationOrder(device("rog", [box("page", 1), box("a", 1), box("runner-x", 1)]), undefined, "page")).toEqual(["a", "page"]);
    expect(evacuationOrder(device("rog", []), ["page", "b"], "page")).toEqual(["b", "page"]);
});

it("keeps a tenth of the target's whole disk free and does not refuse over room nobody said", () => {
    // 20 of 500 free: 18 used to fit, leaving 2; a tenth of the disk is 50, so nothing does now.
    expect(evacuationFits(18, 20, 500)).toBe(false);
    expect(evacuationFits(150, 200, 500)).toBe(true);
    expect(evacuationFits(151, 200, 500)).toBe(false);
    // The disk's size unsaid: a tenth of its free room, as before.
    expect(evacuationFits(90, 100, undefined)).toBe(true);
    expect(evacuationFits(91, 100, undefined)).toBe(false);
    expect(evacuationFits(1e15, undefined, undefined)).toBe(true);
});

it("plans each sandbox's move and sums what they hold against the target's room", async () => {
    const { deps } = fake(device("rog", [box("a", 1), box("b", 1)]), device("z440", [], 1_500));
    const plan = await planEvacuation(deps, { from: "rog", to: "z440" });
    expect(plan.sandboxes.map((each) => [each.slug, each.plan.ok])).toEqual([
        ["a", true],
        ["b", true],
    ]);
    expect(plan.totalBytes).toBe(2_000);
    expect(plan.freeBytes).toBe(1_500);
    expect(plan.fits).toBe(false);
});

it("refuses before stopping anything when the sandboxes do not fit", async () => {
    const { deps, sent } = fake(device("rog", [box("a", 600), box("b", 600)]), device("z440", [], 1_000));
    const lines = await collect(evacuate(deps, { from: "rog", to: "z440" }));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.kind).toBe("error");
    expect(sent).toHaveLength(0);
});

it("goes on past a sandbox that fails and sums up", async () => {
    const { deps } = fake(device("rog", [box("a", 1), box("b", 1)]), device("z440", [], 1e12), new Set(["a"]));
    const lines = await collect(evacuate(deps, { from: "rog", to: "z440" }));
    expect(lines.filter((line) => line.kind === "sandbox").map((line) => (line.kind === "sandbox" ? [line.slug, line.index, line.count] : []))).toEqual([
        ["a", 0, 2],
        ["b", 1, 2],
    ]);
    const done = lines.at(-1);
    expect(done?.kind).toBe("done");
    if (done?.kind === "done") {
        expect(done.moved).toEqual(["b"]);
        expect(done.failed.map((each) => each.slug)).toEqual(["a"]);
    }
});
