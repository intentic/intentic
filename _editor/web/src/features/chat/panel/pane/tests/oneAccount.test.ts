/* EVERY SURFACE NAMES ONE ACCOUNT. The row the picker marks, Usage left, the composer's Send and what a press asks the
   sandbox for are each drawn by a component of their own, and each had its own suite while they disagreed: a chat on a spent
   account was marked as on it beside a plain Send that read another one, and clicking the row already marked turned that
   Send into a schedule (2026-12-25, after 2026-11-15 and 2026-12-24 had moved one surface or the other). So this holds
   them against each other, over the real picker, selection and composer, in every state an account can read. A new surface
   that says or uses the chat's account belongs in `surfaces`. */
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { IconStub } from "@intentic/ui/testing";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { computed, createApp, effectScope, h, nextTick, ref, shallowRef } from "vue";
import { NO_ATTENTION } from "../../../../../models/agent-status/agentStatus-lanes";
import { signInOn } from "../../../../../models/conversations/accounts/signInPick";
import { spentUntilOf } from "../../../../../models/conversations/accounts/runServing";
import { conversationView } from "../../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../../models/conversations/session/conversation";
import { conversations } from "../../../../../models/conversations/tabs/useChat-tabs";
import type { SessionRef } from "../../../../../models/conversations/run/turnRequest";
import { followHeardPicks } from "../../../../../models/fleet/presses/heardPicks";
import { fleet } from "../../../../../models/fleet/useAgents-fleet";
import { setAgents } from "../../../../../models/fleet/useAgents-registry";
import { accountFacts, accountState } from "../../../../../models/providers/usage/usageStatus";
import { placementKey } from "../../../../../models/providers/capacity/daemonPlacement";
import { providerAccounts } from "../../../../../models/providers/providerAccounts";
import { sendBlockOf } from "../../../../../models/providers/sendAvailability";
import { setDaemonRoutes } from "../../../../../client/sandbox/useDaemonRoutes";
import { queryClient } from "../../../../../lib/queryPersistence";
import { inSetup } from "../../../../../testing/inSetup";
import { fakeSandboxRpc } from "../../../../../testing/sandboxRpcFake";
import { inputHistoryFor } from "../../../drafts/inputHistory";

jest.doMock(`../../../../../client/sandbox/sandboxRpc`, () => ({
    // A chat on the board has its record read, which nothing here is about.
    sandboxRpc: fakeSandboxRpc({ agents: { transcript: () => new Promise<never>(() => undefined) } }),
}));
const { default: PickerAccounts } = await import(`../../../accounts/PickerAccounts.vue`);
const { useComposerSend } = await import(`../composerSend`);

const reading = (utilization: number, reopens = false): Partial<OauthAccount> => ({
    usage: {
        measuredAt: Date.now(),
        groups: [
            {
                id: `plan`,
                gates: `all`,
                windows: [
                    {
                        id: `plan:5h`,
                        periodSeconds: 18_000,
                        gates: `all`,
                        utilization,
                        ...(reopens ? { resetsAt: Math.floor(Date.now() / 1_000) + 3_600 } : {}),
                    },
                ],
            },
        ],
    },
});

// What an account can read, as the sandbox lists it.
const READS = {
    ready: reading(40),
    "spent until a reopen": reading(100, true),
    "spent with no reopen named": reading(100),
    unread: {},
    "switched off by its organisation": { seatRefusal: `Your organization has disabled access.` },
    "signed out": { needsReauth: true },
} satisfies Record<string, Partial<OauthAccount>>;
type Read = keyof typeof READS;

// How the chat came to hold the account, or that it holds none yet.
const HELD = [`the sandbox's record`, `a hand pick`, `nothing yet`] as const;
type Held = (typeof HELD)[number];

const account = (id: string, facts: Partial<OauthAccount>): OauthAccount => ({ id, label: id, connectedAt: 1, ...facts });
const ON_MINE: SessionRef = { id: `s-1`, provider: `claude`, account: `mine`, harness: `native` };

const cleanups: (() => void)[] = [];
afterEach(() => {
    cleanups.splice(0).forEach((undo) => undo());
    setDaemonRoutes(undefined);
    queryClient.removeQueries({ queryKey: [`usage.placement`] });
    providerAccounts.value = { ...providerAccounts.value, claude: [] };
    resetSandboxScope();
});

// The picker's list beside this chat, as ChatModelPicker mounts it.
const picker = (chat: Conversation): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    const { provider, harness, model, account: held } = chat.selection;
    const app = createApp({ render: () => h(PickerAccounts, { provider: provider.value, harness: harness.value, model: model.value, account: held.value }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    cleanups.push(() => {
        app.unmount();
        element.remove();
    });
    return element;
};

const composer = (chat: Conversation) => {
    const view = conversationView(computed(() => chat), () => undefined, () => Promise.resolve());
    const { result, stop } = inSetup(() =>
        useComposerSend({
            view,
            voiceAgent: ref(false),
            editorContext: { include: ref(false), forSend: () => undefined },
            runThrough: { armed: computed(() => false), clearFailures: () => undefined, claimSend: () => false },
            route: { beforeSend: () => undefined, reads: () => false },
            history: shallowRef(inputHistoryFor(`sb-one-account`)),
            away: ref(false),
            canDrive: ref(true),
            mobile: ref(false),
            words: computed(() => ({ provider: `Claude`, editDropped: 0 })),
            pin: () => undefined,
            refocus: () => undefined,
            nudgeConnect: () => undefined,
            armLimitResend: () => Promise.resolve(),
            limitArmed: ref(false),
            laterOffered: ref(true),
            titleOf: () => undefined,
        }),
    );
    cleanups.push(stop);
    return result;
};

const chatOn = (held: Held, mine: Read, other: Read) => {
    providerAccounts.value = { ...providerAccounts.value, claude: [account(`mine`, READS[mine]), account(`other`, READS[other])] };
    const chat = new Conversation(`c-one`);
    jest.spyOn(chat.selection.teller, `tell`).mockImplementation(() => undefined);
    if (held !== `nothing yet`) {
        chat.registered.value = true;
        chat.session.value = ON_MINE;
        chat.selection.apply({ kind: `bindSession`, session: ON_MINE });
    }
    if (held === `a hand pick`) {
        chat.selection.apply({ kind: `selectAccount`, account: `mine` });
    }
    chat.draft.value = `ship it`;
    const list = picker(chat);
    const send = composer(chat);
    const marked = (): string | undefined => list.querySelector<HTMLElement>(`#picker-account-list button[data-current="true"] [data-account-name]`)?.textContent?.trim();
    // What each surface says the chat is on, and what Send does about it.
    const surfaces = () => ({
        accounts: { picker: marked(), usageLeft: signInOn(chat)?.account, notices: chat.selection.servingAccount.value?.id },
        send: { books: send.waits.value, anyway: send.anyway.value, goes: send.intent.value },
    });
    return { chat, marked, surfaces };
};

// What Send does about an account that reads so: book the words for its reopen, try it anyway, or simply send.
const sendFor = (state: AccountState): ReturnType<ReturnType<typeof chatOn>["surfaces"]>["send"] => {
    const books = spentUntilOf(state, Date.now()) !== undefined;
    return { books, anyway: sendBlockOf(state) !== undefined, goes: books ? `scheduled` : `idle` };
};
const stateOf = (id: string): AccountState => {
    const row = (providerAccounts.value[`claude`] ?? []).find((entry) => entry.id === id)!;
    return accountState(`claude`, accountFacts(row), undefined);
};

const reads = Object.keys(READS) as Read[];
const CASES = HELD.flatMap((held) => reads.flatMap((mine) => ([`ready`, `spent until a reopen`] as const).map((other) => [held, mine, other] as const)));

describe(`the one account a chat is on`, () => {
    it.each(CASES)(`held by %s, reading %s beside one %s: every surface says it, and Send does what it reads`, async (held, mine, other) => {
        const { chat, marked, surfaces } = chatOn(held, mine, other);
        await nextTick();
        const on = marked();
        const before = surfaces();
        if (held !== `nothing yet`) {
            expect(on).toBe(`mine`);
        }
        expect(before).toEqual({ accounts: { picker: on, usageLeft: on, notices: on }, send: sendFor(stateOf(on!)) });

        // A press that goes now past what the account reads asks the sandbox for that very account, by hand's word.
        const { anyway, books } = before.send;
        const pressed = chat.selection.turnSettings({ insist: true });
        if (anyway || books) {
            expect(pressed).toMatchObject({ account: on, accountPicked: true });
        }

        // The reported tell: a click on the row already marked changed what Send did, so the mark had not been the truth.
        chat.selection.apply({ kind: `selectAccount`, account: on! });
        await nextTick();
        expect(surfaces()).toEqual(before);
    });

    // The sandbox's own placement answers only for a chat holding no account, and every surface follows it then.
    it(`is the sandbox's placement on a chat holding none, on every surface`, async () => {
        setDaemonRoutes([`usage.placement`, `agent.switchAccount`]);
        const { chat, marked, surfaces } = chatOn(`nothing yet`, `ready`, `ready`);
        queryClient.setQueryData(placementKey(`claude`, chat.selection.model.value, `claude-code`), { account: `other`, judgedAt: Date.now(), narrowed: true });
        await nextTick();
        expect([marked(), surfaces()]).toEqual([
            `other`,
            { accounts: { picker: `other`, usageLeft: `other`, notices: `other` }, send: { books: false, anyway: false, goes: `idle` } },
        ]);
    });

    // 2026-12-27: a chat's first turn, still being prepared, stood on one account on its card and on another in the picker.
    // The turn went out on the account shown, the sandbox counted it there, and so placed the NEXT unnamed turn elsewhere,
    // which is what the picker went on asking until the session named the account a quarter of a minute later.
    describe(`once its first turn went out`, () => {
        const placedOn = (chat: Conversation, id: string): void => {
            queryClient.setQueryData(placementKey(`claude`, chat.selection.model.value, `claude-code`), { account: id, judgedAt: Date.now(), narrowed: true });
        };
        const says = (id: string) => ({ picker: id, usageLeft: id, notices: id });
        let rev = 0;
        // The sandbox's card for the chat, and the account the board reads off it.
        const card = async (id: string | undefined): Promise<string | undefined> => {
            const held = id === undefined ? {} : { account: id };
            setAgents([{ id: `c-one`, status: `running`, provider: `claude`, harness: `native`, updatedAt: 1, attention: NO_ATTENTION, ...held }], (rev += 1));
            await nextTick();
            return fleet.value.find((agent) => agent.id === `c-one`)?.account;
        };
        const fresh = async () => {
            setDaemonRoutes([`usage.placement`, `agent.switchAccount`]);
            const opened = chatOn(`nothing yet`, `ready`, `ready`);
            // Its words went out with the turn.
            opened.chat.draft.value = ``;
            conversations.value = [opened.chat];
            const following = effectScope();
            following.run(followHeardPicks);
            cleanups.push(() => following.stop());
            await nextTick();
            return opened;
        };

        it(`is the account that turn named, on its card and every surface, wherever the next turn would be placed`, async () => {
            const { chat, surfaces } = await fresh();
            placedOn(chat, `mine`);
            const named = chat.selection.turnSettings().account;
            chat.selection.apply({ kind: `sent`, account: named });
            placedOn(chat, `other`);
            await nextTick();
            expect([named, surfaces().accounts]).toEqual([`mine`, says(`mine`)]);

            expect(await card(named)).toBe(`mine`);
            expect(surfaces().accounts).toEqual(says(`mine`));
        });

        it(`is the account its card names, for a turn the sandbox placed or moved before any session said so`, async () => {
            const { chat, surfaces } = await fresh();
            placedOn(chat, `other`);
            chat.selection.apply({ kind: `sent` });
            expect(await card(undefined)).toBeUndefined();
            for (const on of [`mine`, `other`]) {
                expect(await card(on)).toBe(on);
                expect(surfaces().accounts).toEqual(says(on));
            }
        });
    });
});
