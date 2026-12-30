import { closingsOfSteps, type FixClosing, fixCameTo, fixClosingOf, fixOutcomeOf } from "./fix-closing.js";

const DAY = 24 * 60 * 60_000;
const endOf = (day: string): number => Date.parse(`${day}T23:59:59Z`);

// The first two are how agents ended on 2026-12-30, on the two problems this was written for.
it.each<[string, string, FixClosing | undefined]>([
    [
        "a step, and the cause under it",
        "Owner step: Press Run on **site-publish** in Apps, or **Run workflow** on\nhttps://github.com/acme/web/actions.\n\n**Cause:** Cloudflare has stopped building the website.\n\n**Evidence**\n- 34 builds failed.",
        { step: "Press Run on site-publish in Apps, or Run workflow on https://github.com/acme/web/actions.", why: "Cloudflare has stopped building the website." },
    ],
    [
        "a step that says there is none",
        "Owner step: No action is needed. The fix has already shipped, and PostHog clears it around 5 January.\n\nI changed nothing.",
        { clears: {}, why: "The fix has already shipped, and PostHog clears it around 5 January." },
    ],
    ["the same with nothing after it", "**Owner step:** none.\n\nIt passed on the next run.", { clears: {}, why: "It passed on the next run." }],
    ["a step that names only what was approved", "Owner step: none beyond the deploy you already approved.\n\nCause: the page ran out of reads.", { clears: {}, why: "The page ran out of reads." }],
    ["a step that only starts like one", "Owner step: Nothing in the repository sets this; raise the quota.", { step: "Nothing in the repository sets this; raise the quota.", why: undefined }],
    ["a day it clears by", "Clears by itself: 2027-01-06, the check reads the last seven days.\n\nMore.", { clears: { by: endOf("2027-01-06") }, why: "the check reads the last seven days." }],
    ["no day", "- clears by itself: once the next release is out", { clears: {}, why: "once the next release is out" }],
    ["a day that is none", "Clears by itself: 2027-13-45, soon.", { clears: {}, why: "2027-13-45, soon." }],
    ["a mark further down", "I read the logs: `api` is fine.\n\nOwner step: renew the certificate.", { step: "renew the certificate.", why: "I read the logs: api is fine." }],
    ["no mark", "## Result\n\n| a | b |\n|---|---|\n\nI could not reproduce it: [the run](https://x.test) passed.", { why: "I could not reproduce it: the run passed." }],
    ["a mark with nothing after it", "Owner step:", { step: undefined, why: undefined }],
    ["nothing", "", undefined],
])("reads %s", (_, closing, came) => {
    expect(fixClosingOf(closing)).toEqual(came);
});

it("cuts what is longer than a row carries", () => {
    expect(fixClosingOf(`Owner step: ${"a".repeat(2_000)}\n\n${"b".repeat(2_000)}`)).toEqual({ step: `${"a".repeat(599)}…`, why: `${"b".repeat(399)}…` });
});

it("reads the bare steps kept before closings were", () => {
    expect(closingsOfSteps({ "ops-1": "Raise the limit.", "ops-2": "No action needed." })).toEqual({ "ops-1": { step: "Raise the limit.", why: undefined }, "ops-2": { clears: {}, why: undefined } });
});

it("gives a problem that clears its own day, its usual time without one, and never more than a month", () => {
    const by = (closing: FixClosing, usualMs?: number) => fixCameTo({ ...closing, at: DAY }, 5 * DAY, usualMs).clears;
    expect(by({ clears: { by: 3 * DAY } }, 8 * DAY)).toEqual({ at: DAY, by: 3 * DAY });
    expect(by({ clears: {} }, 8 * DAY)).toEqual({ at: DAY, by: 9 * DAY });
    expect(by({ clears: { by: 400 * DAY } }, 8 * DAY)).toEqual({ at: DAY, by: 32 * DAY });
    // One that never goes by itself.
    expect(by({ clears: {} })).toEqual({ at: DAY, by: undefined });
    expect(fixCameTo({ clears: {} }, 5 * DAY, DAY).clears).toEqual({ at: 5 * DAY, by: 6 * DAY });
});

it("says what an agent that is done came to, and nothing over one at work or a fix that landed", () => {
    expect(fixOutcomeOf({ stance: "ended", ownerStep: "Raise it.", why: "It is full." })).toEqual({ step: "Raise it.", why: "It is full." });
    expect(fixOutcomeOf({ stance: "ended", failure: "no capacity" })).toEqual({ step: undefined, why: "no capacity" });
    expect(fixOutcomeOf({ stance: "landed", ownerStep: "Ship it.", why: "Fixed." })).toEqual({ step: "Ship it.", why: "Fixed." });
    expect(fixOutcomeOf({ stance: "landed", why: "Fixed." })).toBeUndefined();
    expect(fixOutcomeOf({ stance: "working", why: "Reading." })).toBeUndefined();
    expect(fixOutcomeOf({ stance: "ended" })).toBeUndefined();
    expect(fixOutcomeOf(undefined)).toBeUndefined();
});
