import { oneSwapOf, type OneSwapFacts } from "./one-swap.js";

// Which one restart brings an approved environment and a newer release both, per kind of machine.

const PLAIN = "FROM ghcr.io/intentic/sandbox:stable\nRUN npm i -g grok-build\n";
const environment = (more: Partial<NonNullable<OneSwapFacts["environment"]>> = {}): OneSwapFacts["environment"] => ({
    approved: { hash: "new", content: PLAIN },
    appliedHash: "old",
    container: "intentic-sandbox-demo",
    ...more,
});
const released = { updateAvailable: true, latest: "2.0.0" };
const staged = { ...released, staged: { version: "2.0.0", channel: "stable", at: 1 } };
const downloading = { ...released, preparing: { phase: "pull", at: 1 } } as OneSwapFacts["info"];
const refused = { ...staged, staged: { ...staged.staged, plan: { ok: false, steps: [], failures: [] } } } as unknown as OneSwapFacts["info"];
const privileged = environment({ approved: { hash: "new", content: `${PLAIN}# intentic:runtime --device=/dev/kvm\n` } });

test.each<[string, Partial<OneSwapFacts>, ReturnType<typeof oneSwapOf>]>([
    ["no release waits", { info: { updateAvailable: false } }, undefined],
    ["no environment waits", { environment: environment({ appliedHash: "new" }) }, undefined],
    ["the computer's own update, which composes the recipe onto the release", {}, "update"],
    ["the same, not downloaded yet", { info: released }, "update"],
    ["a recipe asking privileges an update would leave out", { environment: privileged }, "rebuild"],
    ["that one on a release still downloading", { environment: privileged, info: downloading }, "rebuild"],
    // Neither downloaded nor on its way: a rebuild would build on the old release.
    ["that one on a release not downloaded", { environment: privileged, info: released }, undefined],
    ["the platform's own build", { environment: environment({ container: undefined }), info: released, hosted: true }, "rebuild"],
    ["a platform build that failed", { info: released, hosted: true, buildFailed: true }, undefined],
    ["Compose, which pulls the newest", { environment: environment({ manager: "compose" }), info: released }, "rebuild"],
    ["a release that refuses this sandbox's files", { info: refused }, undefined],
    ["a sandbox built from a checkout", { environment: environment({ localImage: { base: "intentic-sandbox:dev", root: "/src" } }) }, undefined],
    ["a container nobody named", { environment: environment({ container: undefined }) }, undefined],
])("%s", (_name, facts, swap) => {
    expect(oneSwapOf({ environment: environment(), info: staged, hosted: false, ...facts })).toBe(swap);
});
