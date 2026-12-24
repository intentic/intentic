import { AgentErrorCodeSchema } from "@intentic/sandbox-contract/events/agent-events";
import { type FailureCourse, failureCourseOf, failureTraitsOf } from "@intentic/sandbox-contract/policy/failure-codes";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { computed, ref, shallowRef } from "vue";
import { providerAccounts } from "../../providers/providerAccounts";
import type { PickUp } from "./pickUp";
import type { SessionRef } from "../run/turnRequest";
import { type FailureHost, TurnFailures } from "./turnFailures";

// The sandbox's account list, as a clean turn asks it again; late imported by the module under test.
const refreshAccounts = jest.fn(async () => []);
jest.doMock("../accounts/useChat-accounts", () => ({ refreshAccounts }));
// The catalog a refused model reads again; late imported by the module under test, recorded here.
const loadProviderModels = jest.fn(async (_provider: AgentProvider) => {});
jest.doMock("../accounts/useChat-catalog", () => ({ loadProviderModels }));

// A failure host with a painted transcript and nothing streaming; a seam a case reaches for without naming it says so itself.
const hostOf = (more: Partial<FailureHost> = {}): FailureHost => ({
    transcript: unstubbed<FailureHost["transcript"]>(`transcript`, { messages: computed(() => [{ id: 1, role: `user`, text: `Go` }]) }),
    selection: unstubbed<FailureHost["selection"]>(`selection`, {}),
    session: ref<SessionRef | undefined>(),
    error: ref<string | null>(null),
    recordedEnding: shallowRef<PickUp | undefined>(),
    turn: unstubbed<FailureHost["turn"]>(`turn`, { streaming: computed(() => false) }),
    ...more,
});
const onClaude = (): Partial<FailureHost> => ({ selection: unstubbed<FailureHost["selection"]>(`selection`, { provider: computed(() => `claude`) }) });

// What the last turn left is the sandbox's to say (AgentSummary.chat); a chat with no card to read goes by its record.
describe(`the ending a conversation's record states`, () => {
    it(`replaces what the last read said, a record with none included, which is also a tab no longer failed`, () => {
        const host = hostOf();
        const failures = new TurnFailures(host);
        failures.apply({ kind: `error`, message: `the harness crashed` });
        failures.adoptEnding({ reason: `limit`, held: { ran: true } });
        expect([host.recordedEnding.value, failures.crashed.value]).toEqual([{ reason: `limit`, held: { ran: true } }, true]);
        failures.adoptEnding(undefined);
        expect([host.recordedEnding.value, failures.crashed.value]).toEqual([undefined, false]);
    });

    it(`says nothing over a turn this window follows, nor of a transcript with nothing painted`, () => {
        const ending: PickUp = { reason: `stopped` };
        const live = hostOf({ turn: unstubbed<FailureHost["turn"]>(`turn`, { streaming: computed(() => true) }) });
        new TurnFailures(live).adoptEnding(ending);
        const blank = hostOf({ transcript: unstubbed<FailureHost["transcript"]>(`transcript`, { messages: computed(() => []) }) });
        new TurnFailures(blank).adoptEnding(ending);
        expect([live.recordedEnding.value, blank.recordedEnding.value]).toEqual([undefined, undefined]);
    });
});

it(`asks the sandbox again after a clean turn on a provider with an account marked for reconnecting`, async () => {
    const marked = { id: `acct-1`, label: `Claude`, connectedAt: 0, needsReauth: true };
    providerAccounts.value = { ...providerAccounts.value, claude: [marked] };
    const failures = new TurnFailures(hostOf(onClaude()));

    // A turn that failed proves nothing about the account.
    failures.apply({ kind: `error`, message: `Claude Code returned an error result: 401` });
    failures.settled();
    failures.clear();
    // One that ended on no failure ran on an account that signs in.
    failures.settled();
    await waitFor(() => expect(refreshAccounts).toHaveBeenCalledTimes(1));
    expect(refreshAccounts).toHaveBeenCalledWith(`claude`);

    // Nothing marked, nothing to ask.
    providerAccounts.value = { ...providerAccounts.value, claude: [{ ...marked, needsReauth: false }] };
    failures.settled();
    await Promise.resolve();
    expect(refreshAccounts).toHaveBeenCalledTimes(1);
});

describe(`an ACP agent that wants signing in`, () => {
    // Its session is kept (the daemon no longer files a sign-in refusal as a lost session), so the one thing to say is
    // where the sign-in is, and the session must survive for the next send to resume it.
    it(`is the error line naming where to sign in, keeping the session`, () => {
        const host = hostOf();
        const kept: SessionRef = { id: `s1`, provider: `claude`, account: undefined, harness: `native` };
        host.session.value = kept;
        new TurnFailures(host).apply({ kind: `error`, message: `Authentication required.`, code: `acp-auth-required` });
        expect(host.error.value).toBe(`Sign this agent in from its row under Connections (Sign in).`);
        expect(host.session.value).toEqual(kept);
    });
});

// The error line is this window's own words. No failure, whatever its code or none, puts what was said on it: a failure
// is drawn once, by the coded row the daemon writes for it (failure-rows.ts), never a second time raw above the composer
// (21e4260d93; Google's "Verify your account to continue." printed twice, 2026-10).
it(`never puts a failure's own words on the error line, whatever its code`, () => {
    for (const code of [...AgentErrorCodeSchema.options, undefined]) {
        const host = hostOf(onClaude());
        const failures = new TurnFailures(host);
        failures.apply({ kind: `error`, message: `The provider's own words.`, code });
        expect([code, host.error.value?.includes(`own words`) === true, failures.failedTurn]).toEqual([code, false, true]);
    }
});

/* EVERY FAILURE TAKES THE COURSE THE CONTRACT'S TABLE GIVES ITS CODE (failure-codes.ts), the one the daemon's hold reads:
   five places used to classify the codes by hand. A refusal the board called "Held" (a tool list the runtime cannot keep,
   a full disk) marked the tab as crashed here, and a turn that hit its own ceiling (turn-cap, harness-incomplete) was
   offered no Continue anywhere, so people typed "Continue" by hand (2026-11). */
describe(`a failure, by its code's course`, () => {
    // What a frame saying nothing beyond its code leaves on this window: no account, no reset, no booking, no breaker.
    interface Left {
        readonly crashed: boolean;
        readonly errorLine: boolean;
    }
    const nothing: Left = { crashed: false, errorLine: false };
    const LEFT = {
        // The held words carry their own press: never the tab's failure. An old engine says where to install a newer one.
        door: (code) => ({ ...nothing, errorLine: code === `engine-version-floor` }),
        // Nothing holds it and nothing here fixes it: failed, but a vanished session, whose next send starts fresh, and a
        // kind the board calls held (a conversation busy with a turn of its own), which is a wait.
        bare: (code) => ({
            crashed: code !== `session-not-found` && failureTraitsOf(code)?.kind !== `held`,
            errorLine: code === `acp-auth-required`,
        }),
        // Stopped with nothing to repair: the card offers the way on, on a tab that reads as failed.
        carry: () => ({ ...nothing, crashed: true }),
        note: () => nothing,
        limit: () => nothing,
        // No breaker state on the frame: nothing is retrying it.
        outage: () => ({ ...nothing, crashed: true }),
        // No re-mint scheduled: the credential is the account list's to say.
        remint: () => nothing,
        // No fresh session scheduled: the re-run already overflowed.
        overflow: () => ({ ...nothing, crashed: true }),
        flagged: () => nothing,
    } satisfies { readonly [C in FailureCourse]: (code: string | undefined) => Left };
    const kept: SessionRef = { id: `s1`, provider: `claude`, account: undefined, harness: `native` };

    it.each([...AgentErrorCodeSchema.options, undefined].map((code) => [code ?? `uncoded`, code] as const))(`%s`, (_name, code) => {
        const host = hostOf(onClaude());
        host.session.value = kept;
        const failures = new TurnFailures(host);
        failures.apply({ kind: `error`, message: `The provider's own words.`, code });
        const left: Left = { crashed: failures.crashed.value, errorLine: host.error.value !== null };
        expect(left).toEqual(LEFT[failureCourseOf(code)](code));
        // Only a vanished session is dropped, so the next send starts fresh; every other failure keeps the one it ran in.
        expect([code, host.session.value]).toEqual([code, code === `session-not-found` ? undefined : kept]);
    });

    it(`reads as failed only once nothing brings the turn back: a provider still retried and a fresh session are waits`, () => {
        for (const [error, crashed] of [
            [{ code: `provider-outage`, outage: { retryAt: 1_800_000_000 } }, false],
            [{ code: `provider-outage` }, true],
            [{ code: `context-overflow`, autoResume: `scheduled` }, false],
            [{ code: `context-overflow` }, true],
        ] as const) {
            const failures = new TurnFailures(hostOf(onClaude()));
            failures.apply({ kind: `error`, message: `The provider's own words.`, ...error });
            expect([error, failures.crashed.value]).toEqual([error, crashed]);
        }
    });

    // Each provider is named after the code that asked, so the catalog's reads say which refusals reloaded what.
    it(`reads the catalog again for a refused model or a removed endpoint, and for nothing else`, async () => {
        loadProviderModels.mockClear();
        for (const code of AgentErrorCodeSchema.options) {
            // SAFETY: the provider is only ever handed back to the recording catalog above, never resolved as one.
            const provider = computed(() => code as AgentProvider);
            const failures = new TurnFailures(hostOf({ selection: unstubbed<FailureHost[`selection`]>(`selection`, { provider }) }));
            failures.apply({ kind: `error`, message: `The provider's own words.`, code });
        }
        const reloaded = [`model-unavailable`, `endpoint-gone`, `grok-model-invalid`, `codex-model-invalid`].toSorted();
        await waitFor(() => expect(loadProviderModels.mock.calls.map(([provider]) => provider).toSorted()).toEqual(reloaded));
    });
});
