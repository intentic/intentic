import type { ChatRoute } from "@intentic/sandbox-contract/schemas/chat-route";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { effectScope, type EffectScope, type Ref, ref } from "vue";
import type { ProcedureInput } from "../../../client/sandbox/sandboxRpc";
import type { PickAction } from "../../../models/conversations/session/selectionReducer";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// Pins the composer's half of routing: that nothing is read until the message is sent, that ONE call answers whichever
// halves the chat still has open, that the chat says so while the reading runs and what it cost when it lands, and
// what a send does with the answer. The daemon's own choosing is not what this tests.

// `backend` is on a model setup, `social` on none: the two cases that decide whether a routed role answers the model
// question itself.
const SETTINGS = SandboxSettingsSchema.parse({
    modelSetups: [{ id: `setup-1`, name: `Heavy`, pins: [{ provider: `claude`, model: `claude-opus-5`, effort: `max` }] }],
    roleSetups: { "role-backend": `setup-1` },
});
const settings = ref<SandboxSettings>(SETTINGS);
jest.doMock(`../../../models/sandbox/useSandboxSettings`, () => ({ useSandboxSettings: () => ({ settings }) }));

const roles = ref<Role[]>([
    {
        id: `backend`,
        label: `Backend`,
        capabilities: [],
        brief: `Backend work.`,
        context: { repos: [`api`] },
    },
    { id: `social`, capabilities: [] },
]);
jest.doMock(`../../../models/sandbox/roles/useRoles`, () => ({ useRoles: () => ({ roles }) }));

// A guest is never routed onto a role: its chat wears one of its own from the start.
const isGuest = ref(false);
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ isGuest }) }));

// The one daemon read under test: the reading itself.
const routeChat = jest.fn<(input: ProcedureInput<`agent.routeChat`>, options?: { readonly signal?: AbortSignal }) => Promise<ChatRoute>>();
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ agent: { routeChat } }) }));

// Claude connected, nothing else: the backend role's setup resolves to its one pin.
jest.doMock(`../../../models/providers/roleModel`, () => ({
    roleSources: ref([{ provider: `claude`, ready: true, models: [] }]),
    readConnectedCatalogs: () => undefined,
    readLatestCatalogs: () => undefined,
    openingPin: (chain: readonly unknown[]) => chain[0],
}));

const { SEND_WAIT_MS, chatRouteRead, chatRouteWait, useChatRoute } = await import("./chatRoute");
type Chat = Parameters<typeof useChatRoute>[0] extends () => infer C ? C : never;

// Only the fields routing reads and writes; a real Conversation drags a transcript and stream along. `notice` and
// `rewordNotice` stand in for the transcript rows the chat writes about the reading.
const wearModel = jest.fn();
const notice = jest.fn<(text: string, standing: string, extra?: { noticeWait?: string }) => number>(() => 7);
const rewordNotice = jest.fn<(id: number, text: string, extra?: { noticeWait?: string }, standing?: string) => void>();
const dropLocal = jest.fn<(id: number) => void>();
const setAuto = jest.fn();
// What a test sets apart from a fresh chat of this sandbox's, per part of the conversation it lives on.
interface ChatOver {
    readonly box?: unknown;
    readonly attachments?: unknown;
    readonly selection?: Record<string, unknown>;
    readonly transcript?: Record<string, unknown>;
}
const chatWith = (over: ChatOver = {}): Chat => {
    const auto = ref(true);
    setAuto.mockImplementation((value: boolean) => {
        auto.value = value;
    });
    const selection: Record<string, unknown> = {
        auto,
        autoPicked: ref(false),
        actsAs: ref(undefined),
        account: ref(undefined),
        modePick: ref(`bypassPermissions`),
        ...over.selection,
    };
    // The one write routing makes, read back as the two picks it can ask for and the plain writes it lands.
    selection[`apply`] = (action: PickAction): void => {
        if (action.kind === `wearModel`) {
            wearModel(action.pin);
        } else if (action.kind === `setAuto`) {
            setAuto(action.auto);
        } else if (action.kind === `set`) {
            for (const [pick, value] of Object.entries(action.picks)) {
                (selection[pick] as Ref<unknown>).value = value;
            }
        }
    };
    return {
        box: over.box ?? ref(undefined),
        attachments: over.attachments ?? ref([]),
        selection,
        transcript: { messages: ref([]), notice, rewordNotice, dropLocal, ...over.transcript },
    } as unknown as Chat;
};

// A pin the static catalog knows, so the sentence under test carries the label a reader would actually see.
const JUDGE_PIN = { provider: `claude`, model: `claude-haiku-4-5-20251001` };
const JUDGE_LABEL = `Claude Haiku 4.5`;
const JUDGE = `${JUDGE_PIN.provider}:${JUDGE_PIN.model}`;
const PICK = { provider: `claude`, model: `claude-opus-5`, effort: `high`, account: `work` };
const WORK = `the invoice totals are off in billing`;

// One answer, in the shape the daemon sends it: a half that was not asked about is absent, not empty.
const answer = (route: ChatRoute) => routeChat.mockResolvedValueOnce({ judge: JUDGE, ...route });
const sent = (call = 0): ProcedureInput<`agent.routeChat`> | undefined => routeChat.mock.calls[call]?.[0];
const verdict = (): string => String(rewordNotice.mock.calls.at(-1)?.[1]);

// Each test's composables run in a scope stopped afterward, as a pane's would be on unmount.
let scope: EffectScope;
const route = (chat: Chat): ReturnType<typeof useChatRoute> => scope.run(() => useChatRoute(() => chat))!;

beforeEach(() => {
    jest.useFakeTimers();
    scope = effectScope();
});
afterEach(() => {
    scope.stop();
    jest.useRealTimers();
    settings.value = SETTINGS;
    isGuest.value = false;
    routeChat.mockReset();
    wearModel.mockReset();
    setAuto.mockReset();
    notice.mockClear();
    rewordNotice.mockReset();
    dropLocal.mockReset();
});

test("both questions open: one call asks for both, and nothing is read until the message is sent", async () => {
    expect(settings.value.roleRouting).toBe(true);
    const chat = chatWith({ attachments: ref([{ path: `docs/spec.md` }]) });
    const text = `the invoice totals are off in @api/src/totals.ts`;
    answer({
        role: { id: `social`, reason: `The message reads like social's work.` },
        model: { pick: PICK, reason: `Read the opening message as work for Opus 5.` },
    });
    const routing = route(chat);

    // A whole session of typing, and nothing has been asked of any model.
    await advanceTimersByTimeAsync(60_000);
    expect(routeChat).not.toHaveBeenCalled();

    await routing.beforeSend(text, false)?.done;
    expect(routeChat).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual({
        prompt: text,
        paths: [`docs/spec.md`, `api/src/totals.ts`],
        editorContext: false,
        planMode: false,
        model: true,
        role: true,
    });
    // A role on no setup leaves the model question to the reading's own pick.
    expect(chat.selection.actsAs.value).toBe(`social`);
    expect(wearModel).toHaveBeenCalledWith({ provider: `claude`, model: `claude-opus-5`, effort: `high` });
    expect(chat.selection.account.value).toBe(`work`);
    expect(chat.selection.autoPicked.value).toBe(true);
    expect(verdict()).toBe(
        `Acting as social. The message reads like social's work. Read the opening message as work for Opus 5. It stays until you change it. Read by ${JUDGE_LABEL}.`,
    );
});

test("a role on a model setup answers the model question itself, and the line says so", async () => {
    const chat = chatWith();
    answer({
        role: { id: `backend`, reason: `The message reads like Backend's work.` },
        model: { pick: PICK, reason: `Read the opening message as work for Opus 5.` },
    });
    await route(chat).beforeSend(WORK, false)?.done;
    expect(chat.selection.actsAs.value).toBe(`backend`);
    expect(wearModel).toHaveBeenCalledTimes(1);
    expect(wearModel).toHaveBeenCalledWith({ provider: `claude`, model: `claude-opus-5`, effort: `max` });
    // The pick the same reading made stands down, so nothing claims a model the chat is not running.
    expect(chat.selection.account.value).toBeUndefined();
    expect(chat.selection.autoPicked.value).toBe(false);
    expect(verdict()).toBe(
        `Acting as Backend. The message reads like Backend's work. Backend runs on its own model. Read by ${JUDGE_LABEL}.`,
    );
});

test("auto model on, role matching off: only the model is asked for", async () => {
    settings.value = { ...settings.value, roleRouting: false };
    const chat = chatWith();
    answer({ model: { pick: PICK, reason: `Read the opening message as work for Opus 5.` } });
    await route(chat).beforeSend(WORK, false)?.done;
    expect(sent()).toMatchObject({ model: true, role: false });
    expect(notice).toHaveBeenCalledWith(`Picking this chat's model…`, `upcoming`, { noticeWait: `chatRoute` });
    expect(chat.selection.actsAs.value).toBeUndefined();
    expect(verdict()).toBe(
        `Read the opening message as work for Opus 5. It stays until you change it. Read by ${JUDGE_LABEL}.`,
    );
});

test("role matching on, auto model off: only the role is asked for, and Auto is left as the owner set it", async () => {
    const chat = chatWith({ selection: { auto: ref(false) } });
    answer({ role: { id: `backend`, reason: `The message reads like Backend's work.` } });
    await route(chat).beforeSend(WORK, false)?.done;
    expect(sent()).toMatchObject({ model: false, role: true });
    expect(notice).toHaveBeenCalledWith(`Picking this chat's role…`, `upcoming`, { noticeWait: `chatRoute` });
    expect(chat.selection.actsAs.value).toBe(`backend`);
    // Nothing to disarm: Auto was never armed here, and the next new chat's default is not this reading's business.
    expect(setAuto).not.toHaveBeenCalled();
    expect(verdict()).toBe(`Acting as Backend. The message reads like Backend's work. Read by ${JUDGE_LABEL}.`);
});

test("neither question open means no call at all", () => {
    settings.value = { ...settings.value, roleRouting: false };
    expect(route(chatWith({ selection: { auto: ref(false) } })).beforeSend(WORK, false)).toBeUndefined();
    expect(routeChat).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
});

test("the chat says the reading is running, and the row settles in place", async () => {
    const chat = chatWith();
    let resolve!: (value: ChatRoute) => void;
    routeChat.mockReturnValueOnce(new Promise<ChatRoute>((done) => (resolve = done)));
    const wait = route(chat).beforeSend(WORK, false);

    expect(notice).toHaveBeenCalledWith(`Picking this chat's role and model…`, `upcoming`, { noticeWait: `chatRoute` });
    expect(chatRouteWait(chat)).toMatchObject({ since: expect.any(Number) });

    resolve({
        role: { id: `social`, reason: `The message reads like social's work.` },
        model: { reason: `Couldn't choose a model for this chat, so it keeps the one it had.` },
        judge: JUDGE,
    });
    await wait?.done;
    expect(chatRouteWait(chat)).toBeUndefined();
    expect(rewordNotice).toHaveBeenCalledWith(7, expect.any(String), { noticeWait: undefined }, `happened`);
});

test("a half that named nothing is still reported: the call was paid for either way", async () => {
    const chat = chatWith();
    answer({
        role: { reason: `No role fits this message.` },
        model: { reason: `Couldn't choose a model for this chat, so it keeps the one it had.` },
    });
    await route(chat).beforeSend(`what is a closure exactly?`, false)?.done;
    expect(chat.selection.actsAs.value).toBeUndefined();
    expect(wearModel).not.toHaveBeenCalled();
    expect(chat.selection.autoPicked.value).toBe(false);
    expect(verdict()).toBe(
        `No role matched, so this chat acts as All accounts. No role fits this message. Couldn't choose a model for this chat, so it keeps the one it had. Read by ${JUDGE_LABEL}.`,
    );
});

test("a reading nothing was spent on names no model as having read it", async () => {
    routeChat.mockResolvedValueOnce({ role: { id: `backend`, reason: `Opened in api, which Backend works in.` } });
    const chat = chatWith({ selection: { auto: ref(false) } });
    await route(chat).beforeSend(WORK, false)?.done;
    expect(verdict()).toBe(`Acting as Backend. Opened in api, which Backend works in.`);
    expect(chatRouteRead(chat)).toBe(false);
});

test("a chat already under way disarms Auto instead of leaving a question nothing will answer", () => {
    const chat = chatWith({ transcript: { messages: ref([{ id: 1 }]) } });
    expect(route(chat).beforeSend(`carry on`, false)).toBeUndefined();
    expect(setAuto).toHaveBeenCalledWith(false);
    expect(routeChat).not.toHaveBeenCalled();
    // Same for a chat that belongs to another sandbox, or one that has already had its reading.
    expect(route(chatWith({ box: ref(`other-sandbox`) })).beforeSend(WORK, false)).toBeUndefined();
    expect(routeChat).not.toHaveBeenCalled();
});

test("each half has its own floor: a short message is still worth a model, and not yet worth a role", async () => {
    answer({ model: { pick: PICK, reason: `Read the opening message as work for Opus 5.` } });
    await route(chatWith()).beforeSend(`fix it`, false)?.done;
    expect(sent()).toMatchObject({ model: true, role: false });

    // Two characters is not a description of work at all: nothing is read, and Auto disarms rather than standing armed.
    const greeting = chatWith();
    expect(route(greeting).beforeSend(`hi`, false)).toBeUndefined();
    expect(setAuto).toHaveBeenCalledWith(false);
    expect(routeChat).toHaveBeenCalledTimes(1);
});

test("a chat pointed at a role by hand asks only about the model, and a pick by hand overrules the reading", async () => {
    const pinned = chatWith({ selection: { actsAs: ref(`social`) } });
    answer({ model: { pick: PICK, reason: `Read the opening message as work for Opus 5.` } });
    await route(pinned).beforeSend(WORK, false)?.done;
    expect(sent()).toMatchObject({ model: true, role: false });

    // The pill pressed before the send does the same for the rest of the chat's life.
    const chat = chatWith();
    const routing = route(chat);
    routing.byHand();
    answer({ model: { pick: PICK, reason: `Read the opening message as work for Opus 5.` } });
    await routing.beforeSend(WORK, false)?.done;
    expect(sent(1)).toMatchObject({ model: true, role: false });
});

test("a hand on either control while the reading ran is the last word", async () => {
    const chat = chatWith();
    answer({
        role: { id: `social`, reason: `The message reads like social's work.` },
        model: { pick: PICK, reason: `Read the opening message as work for Opus 5.` },
    });
    const routing = route(chat);
    const pending = routing.beforeSend(WORK, false);
    // Exactly what selectModel and the role pill do while the call is out.
    chat.selection.apply({ kind: `set`, picks: { auto: false } });
    routing.byHand();
    await pending?.done;
    expect(wearModel).not.toHaveBeenCalled();
    expect(chat.selection.actsAs.value).toBeUndefined();
    expect(verdict()).toBe(
        `social matched, but this chat was already set by hand. Read the opening message as work for Opus 5. Read by ${JUDGE_LABEL}.`,
    );
});

test("a reading dropped by a stop leaves the chat as it was, its answer unheard and its one reading unspent", async () => {
    const chat = chatWith();
    let resolve!: (value: ChatRoute) => void;
    routeChat.mockReturnValueOnce(new Promise<ChatRoute>((done) => (resolve = done)));
    const routing = route(chat);
    expect(chatRouteRead(chat)).toBe(false);
    const reading = routing.beforeSend(WORK, false);
    reading?.drop();
    expect(routeChat.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(dropLocal).toHaveBeenCalledWith(7);
    expect(chatRouteWait(chat)).toBeUndefined();

    resolve({ role: { id: `social`, reason: `because` }, model: { pick: PICK, reason: `because` }, judge: JUDGE });
    await reading?.done;
    expect(wearModel).not.toHaveBeenCalled();
    expect(chat.selection.actsAs.value).toBeUndefined();
    expect(rewordNotice).not.toHaveBeenCalled();
    // It did go out, which a chat claiming that nothing was sent has to know.
    expect(chatRouteRead(chat)).toBe(true);

    answer({ model: { pick: PICK, reason: `because` } });
    await routing.beforeSend(WORK, false)?.done;
    expect(routeChat).toHaveBeenCalledTimes(2);
});

test("a second message never buys another reading", async () => {
    answer({ role: { id: `social`, reason: `because` }, model: { pick: PICK, reason: `because` } });
    const chat = chatWith();
    const routing = route(chat);
    await routing.beforeSend(WORK, false)?.done;
    expect(chatRouteRead(chat)).toBe(true);
    expect(routing.beforeSend(`now do the same for the other file`, false)).toBeUndefined();
    expect(routeChat).toHaveBeenCalledTimes(1);
    expect(chatRouteRead(chat)).toBe(false);
});

test("a send is not held past the wait, and each half says what the chat keeps instead", async () => {
    routeChat.mockReturnValue(new Promise<ChatRoute>(() => undefined));
    const chat = chatWith();
    const pending = route(chat).beforeSend(WORK, false);
    await advanceTimersByTimeAsync(SEND_WAIT_MS + 1);
    await pending?.done;
    expect(wearModel).not.toHaveBeenCalled();
    expect(chatRouteWait(chat)).toBeUndefined();
    expect(verdict()).toBe(`Couldn't pick a role or model in time; nothing changed.`);

    settings.value = { ...settings.value, roleRouting: false };
    const alone = chatWith();
    const second = route(alone).beforeSend(WORK, false);
    await advanceTimersByTimeAsync(SEND_WAIT_MS + 1);
    await second?.done;
    expect(verdict()).toBe(`Couldn't pick a model in time; it stays on the current one.`);
});

test("a failed call reads as no answer rather than an error", async () => {
    routeChat.mockRejectedValue(new Error(`offline`));
    const chat = chatWith();
    await route(chat).beforeSend(WORK, false)?.done;
    expect(wearModel).not.toHaveBeenCalled();
    expect(chat.selection.actsAs.value).toBeUndefined();
    expect(setAuto).toHaveBeenCalledWith(false);
});

test("a guest's chat is never asked about roles, whatever the setting says", async () => {
    isGuest.value = true;
    answer({ model: { pick: PICK, reason: `Read the opening message as work for Opus 5.` } });
    await route(chatWith()).beforeSend(WORK, false)?.done;
    expect(sent()).toMatchObject({ model: true, role: false });
});

test("plan mode and the editor chip ride along: facts the words alone cannot carry", async () => {
    answer({ model: { pick: PICK, reason: `because` }, role: { reason: `No role fits this message.` } });
    await route(chatWith({ selection: { modePick: ref(`plan`) } })).beforeSend(WORK, true)?.done;
    expect(sent()).toMatchObject({ planMode: true, editorContext: true });
});
