import type { EnvironmentComposition } from "@intentic/sandbox-contract/schemas/environment";
import { type LiveApplyFacts, liveApplyVerdict } from "./live-apply.js";

/* Whether the approved overlay can go into the running container without a restart, as the overlays alone tell it:
   blocks only appended, no runtime flag changed. The device's ic compares the builds' layers afterwards. */

type Block = EnvironmentComposition["blocks"][number];
const block = (name: string, hash: string): Block => ({ name, hash });
const record = (hash: string, blocks: Block[]): EnvironmentComposition => ({ hash, at: 1, blocks });

const RUNNING = record("run", [block("", "cap-a"), block("ffmpeg", "f1")]);
const facts = (more: Partial<LiveApplyFacts> = {}): LiveApplyFacts => ({
    vm: false,
    composeManaged: false,
    named: true,
    composed: { hash: "new", content: "FROM base\nRUN apt-get install -y ffmpeg\n" },
    running: "run",
    compositions: [RUNNING, record("new", [block("", "cap-a"), block("ffmpeg", "f1"), block("gimp", "g1")])],
    grantedRuntime: "",
    ...more,
});

test("a block appended after the ones the container carries can go in live", () => {
    expect(liveApplyVerdict(facts())).toEqual({ eligible: true });
});

test("nothing waiting for a rebuild answers nothing", () => {
    expect(liveApplyVerdict(facts({ composed: { hash: "run", content: "" } }))).toBeUndefined();
    expect(liveApplyVerdict(facts({ composed: undefined }))).toBeUndefined();
});

test("a stock container takes its first overlay live: it carries no block", () => {
    expect(liveApplyVerdict(facts({ running: undefined }))).toEqual({ eligible: true });
});

test("the same blocks under a new hash (a comment or the header moved) still go in live: ic finds no new layer", () => {
    expect(liveApplyVerdict(facts({ compositions: [RUNNING, record("new", RUNNING.blocks)] }))).toEqual({ eligible: true });
});

test("a block edited or taken out takes a rebuild", () => {
    const edited = liveApplyVerdict(facts({ compositions: [RUNNING, record("new", [block("", "cap-a"), block("ffmpeg", "f2"), block("gimp", "g1")])] }));
    expect(edited).toEqual({ eligible: false, reason: expect.stringContaining("changed or taken out") });
    const removed = liveApplyVerdict(facts({ compositions: [RUNNING, record("new", [block("", "cap-a")])] }));
    expect(removed?.eligible).toBe(false);
});

test("a capability's fragment arriving between blocks the container has takes a rebuild, said as a capability's", () => {
    const verdict = liveApplyVerdict(facts({ compositions: [RUNNING, record("new", [block("", "cap-a"), block("", "cap-b"), block("ffmpeg", "f1")])] }));
    expect(verdict).toEqual({ eligible: false, reason: expect.stringContaining("capability") });
});

test("a runtime flag the container was not created with takes a rebuild, and so does one it would lose", () => {
    const asks = { hash: "new", content: "FROM base\n# intentic:runtime --device=/dev/net/tun\nRUN true\n" };
    expect(liveApplyVerdict(facts({ composed: asks }))).toEqual({ eligible: false, reason: expect.stringContaining("intentic:runtime") });
    expect(liveApplyVerdict(facts({ composed: asks, grantedRuntime: "--device=/dev/net/tun" }))).toEqual({ eligible: true });
    expect(liveApplyVerdict(facts({ grantedRuntime: "--cap-add=NET_ADMIN" }))?.eligible).toBe(false);
});

test("a hosted machine, a Compose container, an unnamed one and an unrecorded build all rebuild", () => {
    expect(liveApplyVerdict(facts({ vm: true }))?.reason).toContain("hosted machine");
    expect(liveApplyVerdict(facts({ composeManaged: true }))?.reason).toContain("Docker Compose");
    expect(liveApplyVerdict(facts({ named: false }))?.reason).toContain("by name");
    expect(liveApplyVerdict(facts({ compositions: [] }))?.reason).toContain("no longer on record");
});
