import type { DeviceFlowLine } from "@intentic/sandbox-contract/schemas/devices";
import type { SecondRecord } from "../system/standby/second.js";
import { box, device, facts, fakeMoves, type Flows, SLUG } from "./move.testing.js";
import { nameSecond } from "./second-host.js";

const NOW = Date.UTC(2026, 11, 31, 12);
const able = { facts: facts(["second-computer"]) };
const ROG = device("rog", { ...able, sandboxes: [box(SLUG, { name: "translations" })] });
const SPARE = device("spare", able);

const said = (answer: Record<string, unknown>): DeviceFlowLine[] => [{ kind: "line", text: "working" }, { kind: "result", message: JSON.stringify({ slug: SLUG, ...answer }) }];
const STEPS = { key: () => said({ key: "cHVi" }), give: () => said({ sealed: "c2VhbGVk", place: "/mnt/nas" }), take: () => said({ host: "spare", backupAt: NOW - 1 }) };

const setup = (steps: Partial<Record<keyof typeof STEPS, () => DeviceFlowLine[]>> = {}, over: Parameters<typeof fakeMoves>[0] = {}, before?: SecondRecord) => {
    const all = { ...STEPS, ...steps };
    const flows: Flows = { second: (flow) => all[flow.second?.step ?? "key"]() };
    const { deps, sent } = fakeMoves({ devices: async () => [ROG, SPARE], selfSlug: () => SLUG, ...over }, flows);
    const kept: { record: SecondRecord | undefined; announced: number } = { record: before, announced: 0 };
    const record = {
        read: async () => kept.record,
        write: async (next: SecondRecord) => void (kept.record = next),
        remove: async () => void (kept.record = undefined),
    };
    return { run: (place?: string) => nameSecond({ ...deps, record, announce: () => void (kept.announced += 1) }, { to: "spare", ...(place === undefined ? {} : { place }) }, NOW), sent, kept };
};

describe("naming a second computer", () => {
    it("carries the key there, what is sealed to it back, and says who is named on this volume first", async () => {
        const { run, sent, kept } = setup();
        expect(await run()).toEqual({ ok: true, host: "spare", place: "/mnt/nas", backupAt: NOW - 1 });
        expect(sent.map(({ id, flow }) => [id, flow.second])).toEqual([
            ["spare", { step: "key" }],
            ["rog", { step: "give", peer: "cHVi" }],
            ["spare", { step: "take", sealed: "c2VhbGVk" }],
        ]);
        expect(kept).toEqual({ record: { v: 1, host: "spare", namedAt: NOW, confirmedAt: NOW }, announced: 1 });
    });

    it("names one that cannot read the backups yet, with why, and takes the path it reaches them by", async () => {
        const { run, sent } = setup({ take: () => said({ host: "spare", problem: "/mnt/nas is not there." }) });
        expect(await run("/media/nas")).toEqual({ ok: true, host: "spare", place: "/mnt/nas", problem: "/mnt/nas is not there." });
        expect(sent.at(-1)?.flow.second).toEqual({ step: "take", sealed: "c2VhbGVk", place: "/media/nas" });
    });

    it("leaves things as they were when a step fails, in the words of the computer it failed on", async () => {
        const before: SecondRecord = { v: 1, host: "third", namedAt: 1 };
        const failing = (message: string) => () => [{ kind: "error" as const, message }];
        const none = setup({ give: failing("rog keeps no backup outside itself") });
        expect(await none.run()).toEqual({ ok: false, message: "rog: rog keeps no backup outside itself" });
        expect(none.kept).toEqual({ record: undefined, announced: 0 });
        const late = setup({ take: failing("disk full") }, {}, before);
        expect(await late.run()).toEqual({ ok: false, message: "spare: disk full" });
        expect(late.kept.record).toEqual(before);
    });

    it.each([
        ["the computer it runs on", { devices: async () => [device("spare", { ...able, sandboxes: [box(SLUG)] })] }, "Name another computer"],
        ["one that is offline", { devices: async () => [ROG, device("spare", { ...able, online: false })] }, "not connected right now"],
        ["one whose app is too old", { devices: async () => [ROG, device("spare")] }, "too old to take a sandbox over"],
        ["one whose switch is off", { manages: async (card: string) => card !== "spare" }, "is off for spare"],
        ["one nobody linked", { devices: async () => [ROG] }, "is not a computer this sandbox can reach"],
        ["any, for a sandbox no computer of theirs runs", { selfSlug: () => undefined }, "none can take it over"],
    ] as const)("refuses %s", async (_what, over, why) => {
        const { run, sent, kept } = setup({}, over);
        expect(await run()).toEqual({ ok: false, message: expect.stringContaining(why) });
        expect([sent, kept.record]).toEqual([[], undefined]);
    });
});
