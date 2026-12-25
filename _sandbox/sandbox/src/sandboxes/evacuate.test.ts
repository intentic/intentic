import { evacuationFits } from "@intentic/sandbox-contract/schemas/device-move";
import { evacuate, planEvacuation } from "./evacuate.js";
import { box, collect, device, facts, fakeMoves, MOVED, PLAN } from "./move.testing.js";

// Emptying a computer is the editor's move, one sandbox after another: the page's own last, the sizes checked against
// the target's room before anything stops, a failed one left where it was while the rest go on.

const ASK = { from: "rog", to: "z440" };
const sized = (slug: string, diskBytes: number) => box(slug, { usage: { diskBytes } });
const emptying = (sandboxes: ReturnType<typeof box>[], freeBytes: number, fails?: string) =>
    fakeMoves(
        {
            devices: async () => [device("rog", { sandboxes }), device("z440", { facts: facts(undefined, { disk: { path: "/var/lib/docker", freeBytes, totalBytes: freeBytes * 2 } }) })],
            selfSlug: () => "page",
        },
        { ...MOVED, "move-prepare": ({ slug }) => (slug === fails ? [{ kind: "error", message: "no room for the image" }] : MOVED["move-prepare"]()) },
    );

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

it("plans every sandbox of the computer but its runners, the page's own last, against the target's room", async () => {
    const { deps } = emptying([sized("page", 1), sized("a", 1), sized("runner-x", 1)], 20_000_000_000);
    const plan = await planEvacuation(deps, ASK);
    expect(plan.sandboxes.map((each) => [each.slug, each.plan.ok])).toEqual([
        ["a", true],
        ["page", true],
    ]);
    expect(plan).toMatchObject({ totalBytes: 2 * PLAN.bytes, freeBytes: 20_000_000_000, fits: false });
});

it("refuses before stopping anything when the sandboxes do not fit", async () => {
    const { deps, sent } = emptying([sized("a", 600), sized("b", 600)], 1_000);
    expect(await collect(evacuate(deps, ASK))).toMatchObject([{ kind: "error" }]);
    expect(sent).toHaveLength(0);
});

it("goes on past a sandbox that fails and sums up", async () => {
    const { deps } = emptying([sized("a", 1), sized("b", 1)], 1e12, "a");
    const lines = await collect(evacuate(deps, ASK));
    expect(lines.filter((line) => line.kind === "sandbox")).toMatchObject([
        { slug: "a", index: 0, count: 2 },
        { slug: "b", index: 1, count: 2 },
    ]);
    expect(lines.at(-1)).toEqual({ kind: "done", moved: ["b"], failed: [{ slug: "a", message: expect.stringContaining("no room for the image") }] });
});
