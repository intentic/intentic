import { resetSandboxScope } from "@intentic/extension-api";
import type { ContextUsage } from "@intentic/sandbox-contract/events/requests";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { loopsOf, providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import type { TurnFact } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import { computed, reactive, ref, shallowRef } from "vue";
import { advertisedLoops } from "../../providers/offeredLoops";
import { providerAccounts } from "../../providers/providerAccounts";
import { placementKey } from "../../providers/capacity/daemonPlacement";
import { setDaemonRoutes } from "../../../client/sandbox/useDaemonRoutes";
import { queryClient } from "../../../lib/queryPersistence";
import { modelLabelFor } from "../../providers/providerCatalog";
import { turnDefaults } from "../run/turnDefaults";
import { accountIntent, type SessionRef } from "../run/turnRequest";
import { ComposerSelection, modelSwitchText, segmentSwitchText, type SwitchPoint } from "./composerSelection";
import { type TranscriptHost, TranscriptView } from "./transcriptView";

// Pins what the next turn runs on and the one divider a change of it owes: which picks wait out a live turn, what a
// switch retires, what the app moves and gives back, and the words, against a conversation that is only its refs.

// The provider as the picker heads it and the placeholder says it ("Ask Codex…"), never the account tab's "ChatGPT".
const providerName = providerLabel;
const CARRIED = `next message starts a fresh session.`;
// An account switch keeps the session (the daemon's switchAccount carries it): only a loop or provider switch starts over.
const SESSION_COMES = `same session, re-read once.`;
const FRESH = (name: string | undefined): string => `Switched to ${name}: ${CARRIED}`;
const WAITING_ONE = `The waiting message keeps its own model.`;
const FOLLOW_ONE = `The waiting message goes too.`;
const FOLLOW_TWO = `The 2 waiting messages go too.`;

// The session a first turn on Claude minted, on account `a1`.
const CLAUDE_SESSION: SessionRef = { id: `s-1`, provider: `claude`, account: `a1`, harness: `native` };

// A selection over a conversation that is nothing but the refs it reads and writes; `live` is the turn's state, set by
// the test. The transcript is a real one, since the divider is rows in it.
const selectionOf = () => {
    const live = reactive({ streaming: false, generating: false });
    const transcript = new TranscriptView(() => undefined, unstubbed<TranscriptHost>(`transcriptHost`, {}));
    const host = {
        conversationId: `c-1`,
        error: ref<string | null>(null),
        session: ref<SessionRef | undefined>(),
        registered: ref(false),
        activeModel: ref<string | null>(`reported-model`),
        contextUsage: ref<ContextUsage | undefined>({ tokens: 10, contextWindow: 100 }),
        fastMode: ref<Extract<TurnFact, { kind: `fast_mode` }> | undefined>({ kind: `fast_mode`, state: `on` }),
        transcript,
        box: ref<string | undefined>(),
        queue: shallowRef<ConversationQueue | undefined>(),
        turn: { streaming: computed(() => live.streaming), generating: computed(() => live.generating), unspent: computed(() => false), moveTurn: () => false },
        peek: ref(true),
    };
    const notices = (): string[] => transcript.messages.value.filter((message) => message.role === `notice`).map((message) => message.text);
    return { live, host, notices, selection: new ComposerSelection(host) };
};

const seedTurnDefaults = (): void => {
    turnDefaults.provider.value = `claude`;
    turnDefaults.models.value = { claude: `opus`, codex: `gpt-5-codex`, grok: `` };
    turnDefaults.harnesses.value = {};
    turnDefaults.effort.value = `high`;
    turnDefaults.thinking.value = true;
    turnDefaults.auto.value = false;
};

beforeEach(() => {
    seedTurnDefaults();
});
afterEach(() => {
    resetSandboxScope();
    seedTurnDefaults();
});

describe(`the words a switch owes`, () => {
    // A chat that ran a turn on Opus and is now pointed at Haiku on another provider.
    const MOVED: SwitchPoint = {
        started: true,
        resumes: false,
        segment: `provider`,
        providerLabel: `Codex`,
        accountLabel: undefined,
        loopLabel: `Codex`,
        sentModel: `opus`,
        model: `haiku`,
        modelLabel: `Haiku`,
        allowance: ``,
        waiting: 0,
        follows: false,
    };

    // The reported bug: an account switch on Claude read "Switched to Claude", the provider the chat was already on.
    it(`names the part that retired the session: the account by its row's name, the loop, else the provider`, () => {
        expect(segmentSwitchText({ ...MOVED, segment: `account`, accountLabel: `Claude Pro` })).toBe(`Switched to the Claude Pro account: ${SESSION_COMES}`);
        // An account the picker has no row for is said as its provider, rather than as an opaque id.
        expect(segmentSwitchText({ ...MOVED, segment: `account` })).toBe(FRESH(`Codex`));
        expect(segmentSwitchText({ ...MOVED, segment: `loop`, loopLabel: `OpenCode` })).toBe(`Switched to running through OpenCode: ${CARRIED}`);
    });

    // The divider sits right above messages already waiting: a sandbox that moves them with the pick takes them along,
    // and an older one sends them by themselves on the pick they were queued with.
    it(`says waiting messages go on the new pick where the sandbox moves them, and keep theirs where it cannot`, () => {
        expect(segmentSwitchText({ ...MOVED, waiting: 1 })).toBe(`${FRESH(`Codex`)} ${WAITING_ONE}`);
        expect(modelSwitchText({ ...MOVED, waiting: 1 })).toBe(`Switched to Haiku ${WAITING_ONE}`);
        expect(segmentSwitchText({ ...MOVED, waiting: 1, follows: true })).toBe(`${FRESH(`Codex`)} ${FOLLOW_ONE}`);
        expect(modelSwitchText({ ...MOVED, waiting: 2, follows: true })).toBe(`Switched to Haiku ${FOLLOW_TWO}`);
        // An account move always takes them along: the daemon moves the conversation's waiting words with it.
        expect(segmentSwitchText({ ...MOVED, waiting: 2, segment: `account`, accountLabel: `Claude Pro` })).toBe(
            `Switched to the Claude Pro account: ${SESSION_COMES} ${FOLLOW_TWO}`,
        );
    });
});

describe(`ComposerSelection`, () => {
    // The picker draws an installed agent no effort scale, so the pick carried over from Claude must not set its
    // reasoning depth unseen; back on Claude, the pick is still there.
    it(`a turn on an installed ACP agent names no effort, and the pick survives for the next provider`, () => {
        const { selection } = selectionOf();

        selection.apply({ kind: `selectProvider`, provider: `qwen-code` });

        expect(selection.provider.value).toBe(`qwen-code`);
        expect(selection.effortPick.value).toBe(`high`);
        expect(selection.effort.value).toBe(``);
        expect(selection.turnSettings().effort).toBe(``);
        expect(selection.followRouting.value.effort).toBeUndefined();

        selection.apply({ kind: `selectProvider`, provider: `claude` });

        expect(selection.effort.value).toBe(`high`);
    });

    it(`a provider switch re-scopes the picks, forgets what the old segment reported, and is remembered`, () => {
        const { selection, host } = selectionOf();

        selection.apply({ kind: `selectProvider`, provider: `codex` });

        expect(selection.provider.value).toBe(`codex`);
        expect(selection.model.value).toBe(`gpt-5-codex`);
        expect(host.activeModel.value).toBeNull();
        expect(host.contextUsage.value).toBeUndefined();
        expect(host.peek.value).toBe(false);
        expect(turnDefaults.provider.value).toBe(`codex`);
    });

    it(`keeps one divider for the next send, reworded as picks move and gone once they come back`, () => {
        const { selection, host, notices } = selectionOf();
        host.session.value = CLAUDE_SESSION;

        selection.apply({ kind: `selectAccount`, account: `a2` });
        expect(notices()).toEqual([FRESH(providerName(`claude`))]);
        selection.apply({ kind: `selectProvider`, provider: `codex` });
        expect(notices()).toEqual([FRESH(providerName(`codex`))]);

        // Back on the session's own runtime, which restores its account, so the next send resumes it.
        selection.apply({ kind: `selectProvider`, provider: `claude` });
        expect(selection.account.value).toBe(`a1`);
        expect(notices()).toEqual([]);
    });

    it(`measures a model swap against the model the last turn was sent on`, () => {
        const { selection, host, notices } = selectionOf();
        host.session.value = CLAUDE_SESSION;

        // Nothing sent on this segment yet: a pick here costs nothing to say.
        selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `haiku` } });
        expect(notices()).toEqual([]);

        selection.apply({ kind: `sent` });
        selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `sonnet` } });
        expect(notices()).toEqual([`Switched to ${modelLabelFor(`claude`, `sonnet`)}`]);

        // A send freezes it into the record; the next swap is measured from the model that send went out on.
        selection.apply({ kind: `sent` });
        selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `sonnet` } });
        expect(notices()).toEqual([`Switched to ${modelLabelFor(`claude`, `sonnet`)}`]);
    });

    it(`spends the Auto mark on the one turn it decided, and asks for fast speed only where it is offered`, () => {
        const { selection } = selectionOf();
        selection.apply({ kind: `set`, picks: { autoPicked: true, actsAs: `backend`, startIn: `api` } });
        selection.apply({ kind: `setFast`, fast: true });

        expect(selection.turnSettings()).toEqual({
            agent: `claude`,
            harness: `native`,
            account: undefined,
            actsAs: `backend`,
            startIn: `api`,
            model: `opus`,
            effort: selection.effort.value,
            thinking: true,
            fast: selection.fastOffered.value,
            autoPicked: true,
            accountPicked: false,
        });
        expect(selection.turnSettings().autoPicked).toBeUndefined();
    });

    // The picker ticked one account as "Auto" while the daemon placed the first turn on another, a moment later and on its
    // own reading (2026-11-15): a chat's first turn now names the account it was shown on, and a later one leaves it to
    // the conversation's record.
    it(`names the account the picker shows on a chat's first turn, and leaves a turn after it to the record`, () => {
        const accounts: OauthAccount[] = [
            {
                id: `tight`,
                label: `tight`,
                connectedAt: 1,
                usage: { measuredAt: Date.now(), groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, gates: `all`, utilization: 90 }] }] },
            },
            {
                id: `roomy`,
                label: `roomy`,
                connectedAt: 2,
                usage: { measuredAt: Date.now(), groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, gates: `all`, utilization: 10 }] }] },
            },
        ];
        providerAccounts.value = { ...providerAccounts.value, claude: accounts };
        const { host, selection } = selectionOf();

        expect(selection.servingAccount.value).toEqual({ id: `roomy`, byAllowance: true });
        expect(selection.turnSettings().account).toBe(`roomy`);

        selection.apply({ kind: `sent` });
        host.registered.value = true;
        host.session.value = { id: `s-1`, provider: `claude`, account: `roomy`, harness: `native` };
        selection.apply({ kind: `bindSession`, session: host.session.value });
        providerAccounts.value = { ...providerAccounts.value, claude: accounts.toReversed() };
        expect(selection.turnSettings()).toMatchObject({ account: `roomy`, accountPicked: false });
    });

    it(`sends on the loop signed in, and stays on it when another of the provider's is signed in after`, () => {
        const grokBuild: OauthAccount = { id: `g1`, label: `Grok Build`, connectedAt: 0, variant: `grok-build` };
        const xai: OauthAccount = { id: `xai`, label: `Grok`, connectedAt: 0 };
        providerAccounts.value = { ...providerAccounts.value, grok: [grokBuild] };
        advertisedLoops.value = { grok: loopsOf(`grok`) };
        const sent = selectionOf().selection;
        const waiting = selectionOf().selection;
        for (const selection of [sent, waiting]) {
            selection.apply({ kind: `selectProvider`, provider: `grok` });
            expect([selection.harness.value, selection.servingAccount.value?.id]).toEqual([`vendor`, `g1`]);
        }
        expect(sent.turnSettings()).toMatchObject({ agent: `grok`, harness: `vendor`, account: `g1` });

        providerAccounts.value = { ...providerAccounts.value, grok: [xai, grokBuild] };
        expect([sent.harness.value, waiting.harness.value]).toEqual([`vendor`, `native`]);
    });
});

// Which account the next turn runs on, as the picker ticks it: the one the chat holds, else the one the daemon will place
// the turn on, never the first row by position (an org-disabled account once ticked, the turn run on another).
describe(`the account the next turn runs on`, () => {
    // An account as the daemon lists it: the facts the one rule judges (a seat mark, a reading), never a verdict.
    const account = (id: string, facts: Partial<OauthAccount> = {}): OauthAccount => ({ id, label: id, connectedAt: 0, ...facts });
    const room = (left: number): Partial<OauthAccount> => ({
        usage: { measuredAt: Date.now(), groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: 100 - left, gates: `all` }] }] },
    });
    const SEATLESS: Partial<OauthAccount> = { seatRefusal: `Your organization has disabled Claude subscription access.` };

    beforeEach(() => {
        providerAccounts.value = {
            ...providerAccounts.value,
            claude: [account(`work`, SEATLESS), account(`personal`, room(40)), account(`spare`, room(70))],
        };
    });

    it(`is the daemon's own pick on a fresh chat, and says it was placed by allowance`, () => {
        const { selection } = selectionOf();

        expect(selection.account.value).toBeUndefined();
        expect(selection.servingAccount.value).toEqual({ id: `spare`, byAllowance: true });
    });

    it(`follows the daemon's record once the chat has run, and stays on it when an organisation takes its seat`, () => {
        const { selection, host } = selectionOf();
        host.registered.value = true;
        selection.apply({ kind: `bindSession`, session: { ...CLAUDE_SESSION, account: `personal` } });
        expect(selection.servingAccount.value).toEqual({ id: `personal`, byAllowance: false });

        selection.apply({ kind: `bindSession`, session: { ...CLAUDE_SESSION, account: `work` } });
        expect(selection.servingAccount.value).toEqual({ id: `work`, byAllowance: false });
        expect(selection.servingState.value).toMatchObject({ kind: `blocked` });
    });

    // Left unnamed, the daemon moves the turn off an account it calls spent or refused, onto one nothing had shown.
    it(`is named by a press that insists past a reading in the way, and by no other press`, () => {
        const { selection, host } = selectionOf();
        host.registered.value = true;
        const ran = (on: string): void => {
            host.session.value = { ...CLAUDE_SESSION, account: on };
            selection.apply({ kind: `bindSession`, session: host.session.value });
        };
        ran(`work`);
        expect(selection.turnSettings()).toMatchObject({ account: `work`, accountPicked: false });
        expect(selection.turnSettings({ insist: true })).toMatchObject({ account: `work`, accountPicked: true });
        ran(`personal`);
        expect(selection.turnSettings({ insist: true })).toMatchObject({ account: `personal`, accountPicked: false });
    });

    // The reported bug: picked while the turn waited on a card, which the daemon refuses to move; the parked turn's own
    // session then came back (a reattach, a record read) and the tick, and the next press, went back to the old account.
    it(`stays on a pick the daemon has not run a turn on, whatever session it reports meanwhile`, () => {
        const { selection, host } = selectionOf();
        host.registered.value = true;
        selection.apply({ kind: `bindSession`, session: { ...CLAUDE_SESSION, account: `personal` } });
        selection.apply({ kind: `selectAccount`, account: `spare` });
        selection.apply({ kind: `bindSession`, session: { ...CLAUDE_SESSION, account: `personal` } });

        expect(selection.account.value).toBe(`spare`);
        expect(selection.servingAccount.value).toEqual({ id: `spare`, byAllowance: false });
        expect(selection.turnSettings()).toMatchObject({ account: `spare`, accountPicked: true });
    });

    // The daemon's own pick counts what already runs on each account, which the window's ranking cannot see (placement.ts).
    describe(`from a daemon that answers where it places the turn`, () => {
        beforeEach(() => {
            setDaemonRoutes([`usage.placement`]);
        });

        afterEach(() => {
            setDaemonRoutes(undefined);
            queryClient.removeQueries({ queryKey: [`usage.placement`] });
        });

        it(`is the daemon's pick on a fresh chat, and the first turn names it`, () => {
            const { selection } = selectionOf();
            queryClient.setQueryData(placementKey(`claude`, selection.model.value, `claude-code`), { account: `personal`, judgedAt: Date.now() });

            expect(selection.servingAccount.value).toEqual({ id: `personal`, byAllowance: true });
            expect(selection.turnSettings().account).toBe(`personal`);
        });

        // Said back to the sandbox, an account it already has the chat on would be a person's pick of it, which pins the chat there.
        it(`stays the account the first turn named, and no turn or pick after it names it again`, () => {
            const { selection, host } = selectionOf();
            const placed = (id: string): unknown =>
                queryClient.setQueryData(placementKey(`claude`, selection.model.value, `claude-code`), { account: id, judgedAt: Date.now() });
            placed(`personal`);
            const settings = selection.turnSettings();
            expect(accountIntent(settings, { registered: false, session: undefined })).toBe(`personal`);
            selection.apply({ kind: `sent`, account: settings.account });
            host.registered.value = true;
            placed(`spare`);

            expect(selection.servingAccount.value).toEqual({ id: `personal`, byAllowance: false });
            expect(selection.followRouting.value.account).toBeUndefined();
            expect(accountIntent(selection.turnSettings(), { registered: true, session: undefined })).toBeUndefined();
            // An account written for the next turn is still named.
            selection.apply({ kind: `set`, picks: { account: `spare` } });
            expect(accountIntent(selection.turnSettings(), { registered: true, session: undefined })).toBe(`spare`);
        });

        it(`is asked afresh after a first turn the sandbox never took`, () => {
            const { selection } = selectionOf();
            const placed = (id: string): unknown =>
                queryClient.setQueryData(placementKey(`claude`, selection.model.value, `claude-code`), { account: id, judgedAt: Date.now() });
            placed(`personal`);
            selection.apply({ kind: `sent`, account: selection.turnSettings().account });
            selection.neverTaken();
            placed(`spare`);

            expect(selection.servingAccount.value).toEqual({ id: `spare`, byAllowance: true });
            expect(selection.turnSettings().account).toBe(`spare`);
        });

        it(`is predicted here while the answer is on its way, and the turn then names none, for the daemon to place`, () => {
            const { selection } = selectionOf();
            // An ask that has not come back; the cleanup cancels it, which is no failure of the test's.
            const asked = queryClient.fetchQuery({ queryKey: placementKey(`claude`, selection.model.value, `claude-code`), queryFn: () => new Promise<never>(() => undefined) });
            asked.catch(() => undefined);

            expect(selection.servingAccount.value).toEqual({ id: `spare`, byAllowance: true, provisional: true });
            expect(selection.turnSettings().account).toBeUndefined();
        });
    });
});

// Auto asks one question, on a chat's first send (chatRoute.ts). A chat that already has its model is not on Auto, whatever
// the next new chat's default says: the reported bug opened a 44-minute-old chat from its card on "Auto", with its
// account and effort hidden, over a turn that ran on its own model.
describe(`Auto on a chat that already has its model`, () => {
    beforeEach(() => {
        turnDefaults.auto.value = true;
    });

    it(`is off on a chat the sandbox holds, one with a session, and one whose first message already waits`, () => {
        const registered = selectionOf();
        registered.host.registered.value = true;
        expect(registered.selection.auto.value).toBe(false);

        const resumed = selectionOf();
        resumed.host.session.value = CLAUDE_SESSION;
        expect(resumed.selection.auto.value).toBe(false);

        const booked = selectionOf();
        booked.host.queue.value = {
            revision: 1,
            items: [{ id: `m1`, text: `document it`, voice: `person`, queuedAt: 0, revision: 1, until: 1_900_000_000_000 }],
        };
        expect(booked.selection.autoOpen.value).toBe(false);
        expect(booked.selection.auto.value).toBe(false);
    });
});

// A reopened chat keeps its pick with its tab; the divider that said what the pick does was a row of the transcript.
describe(`the divider a reopened chat is owed`, () => {
    it(`comes back once the transcript has rows, when the pick no longer resumes the session the chat holds`, () => {
        const { selection, host, notices } = selectionOf();
        host.session.value = CLAUDE_SESSION;
        selection.apply({ kind: `set`, picks: { provider: `codex`, model: `gpt-5-codex` } });
        host.transcript.write((state) => ({ ...state, messages: [{ id: 9_001, role: `user`, text: `soft-delete the users table` }] }));

        selection.reassertSwitchNotice();

        expect(notices()).toEqual([FRESH(providerName(`codex`))]);
        // Asked again (another read painted), the line is there, so nothing is added.
        selection.reassertSwitchNotice();
        expect(notices()).toHaveLength(1);
    });

    it(`puts back a pending divider a read dropped from the rows`, () => {
        const { selection, host, notices } = selectionOf();
        host.session.value = CLAUDE_SESSION;
        host.transcript.write((state) => ({ ...state, messages: [{ id: 9_001, role: `user`, text: `hi` }] }));
        selection.apply({ kind: `selectProvider`, provider: `codex` });
        expect(notices()).toHaveLength(1);

        // The sandbox's read replaces the rows, without this window's notice among them.
        host.transcript.write((state) => ({ ...state, messages: [{ id: 9_001, role: `user`, text: `hi` }] }));
        selection.reassertSwitchNotice();

        expect(notices()).toEqual([FRESH(providerName(`codex`))]);
    });
});

