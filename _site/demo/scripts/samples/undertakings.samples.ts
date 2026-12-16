import type { GroupSamples } from "./context.ts";

// A key claimed, then a report and a settle naming a lease it was never handed: a sample cannot hold the one the claim
// answered with, so those two check the refusal of a claim that no longer holds (smoke-daemon.ts).
export const undertakingsSamples: GroupSamples<`undertakings`> = () => ({
    claim: { key: `changes/push/web`, what: `Pushing web`, leaseMs: 30_000 },
    list: { under: `changes` },
    report: { key: `changes/push/web`, lease: `smoke-stale-lease`, progress: `writing objects`, lines: [`Enumerating objects: 12, done.`] },
    settle: { key: `changes/push/web`, lease: `smoke-stale-lease`, outcome: { state: `done` } },
});
