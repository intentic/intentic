import { oneSwapOf, type OneSwapFacts } from "./one-swap.js";

// Which one restart brings an approved environment and a newer release both, per kind of machine.

const PLAIN = "FROM ghcr.io/intentic/sandbox:stable\nRUN npm i -g grok-build\n";
const PRIVILEGED = `${PLAIN}# intentic:runtime --device=/dev/kvm\n`;
const environment = (more: Partial<NonNullable<OneSwapFacts["environment"]>> = {}): NonNullable<OneSwapFacts["environment"]> => ({
    approved: { hash: "new", content: PLAIN },
    appliedHash: "old",
    container: "intentic-sandbox-demo",
    ...more,
});
const released = { updateAvailable: true, latest: "2.0.0" };
const staged = { ...released, staged: { version: "2.0.0", channel: "stable", at: 1 } };
const privileged = environment({ approved: { hash: "new", content: PRIVILEGED } });

test("is nothing while only one of them waits", () => {
    expect(oneSwapOf({ environment: environment(), info: { updateAvailable: false }, hosted: false })).toBeUndefined();
    expect(oneSwapOf({ environment: environment({ appliedHash: "new" }), info: staged, hosted: false })).toBeUndefined();
    expect(oneSwapOf({ environment: undefined, info: undefined, hosted: false })).toBeUndefined();
});

test("is the computer's own update, which composes the approved recipe onto the release", () => {
    expect(oneSwapOf({ environment: environment(), info: staged, hosted: false })).toBe("update");
    expect(oneSwapOf({ environment: environment(), info: released, hosted: false })).toBe("update");
});

test("is a rebuild on the downloaded release where the recipe asks for privileges an update would leave out", () => {
    expect(oneSwapOf({ environment: privileged, info: staged, hosted: false })).toBe("rebuild");
    expect(oneSwapOf({ environment: privileged, info: { ...released, preparing: { phase: "pull", at: 1 } } as OneSwapFacts["info"], hosted: false })).toBe("rebuild");
    // Neither downloaded nor on its way: a rebuild would build on the old release, so they stay two.
    expect(oneSwapOf({ environment: privileged, info: released, hosted: false })).toBeUndefined();
});

test("is the recipe's own build where the platform or Compose pulls the newest release for it", () => {
    expect(oneSwapOf({ environment: environment({ container: undefined }), info: released, hosted: true })).toBe("rebuild");
    expect(oneSwapOf({ environment: environment({ manager: "compose" }), info: released, hosted: false })).toBe("rebuild");
    expect(oneSwapOf({ environment: environment(), info: released, hosted: true, buildFailed: true })).toBeUndefined();
});

test("is nothing where no release is on offer to this container, or nothing here swaps it", () => {
    const refused = { ...staged, staged: { ...staged.staged, plan: { ok: false, steps: [], failures: [] } } } as unknown as OneSwapFacts["info"];
    expect(oneSwapOf({ environment: environment(), info: refused, hosted: false })).toBeUndefined();
    expect(oneSwapOf({ environment: environment({ localImage: { base: "intentic-sandbox:dev", root: "/src" } }), info: staged, hosted: false })).toBeUndefined();
    expect(oneSwapOf({ environment: environment({ container: undefined }), info: staged, hosted: false })).toBeUndefined();
});
