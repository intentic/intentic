import type { ChatRoute } from "@intentic/sandbox-contract/schemas/chat-route";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { effectScope, ref } from "vue";
import type { ProcedureInput } from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// `backend` is on a model setup, `social` on none: what decides whether a routed role answers the model question itself.
const SETTINGS = SandboxSettingsSchema.parse({
    modelSetups: [{ id: `setup-1`, name: `Heavy`, pins: [{ provider: `claude`, model: `claude-opus-5`, effort: `max` }] }],
    roleSetups: { "role-backend": `setup-1` },
});
const ROLES: Role[] = [
    { id: `backend`, label: `Backend`, capabilities: [] },
    { id: `social`, capabilities: [] },
];
const settings = ref<SandboxSettings>(SETTINGS);
const isGuest = ref(false);
const routeChat = jest.fn<(input: ProcedureInput<`agent.routeChat`>, options?: { readonly signal?: AbortSignal }) => Promise<ChatRoute>>();
jest.doMock(`../../../models/sandbox/useSandboxSettings`, () => ({ useSandboxSettings: () => ({ settings }) }));
jest.doMock(`../../../models/sandbox/roles/useRoles`, () => ({ useRoles: () => ({ roles: ref(ROLES) }) }));
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ isGuest }) }));
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ agent: { routeChat } }) }));
// Claude connected, nothing else: the backend role's setup resolves to its one pin.
jest.doMock(`../../../models/providers/roleModel`, () => ({
    roleSources: ref([
        {
            provider: `claude`,
            ready: true,
            models: [],
        },
    ]),
    readConnectedCatalogs: () => undefined,
    readLatestCatalogs: () => undefined,
    openingPin: (chain: readonly unknown[]) => chain[0],
}));

const { SEND_WAIT_MS, chatRouteRead, chatRouteWait, useChatRoute } = await import("./chatRoute");
const { Conversation } = await import("../../../models/conversations/session/conversation");

// One model call on the message a new chat opens with, for whichever of its role and model are still open; paid for, so
// asked once and never on a draft; and never the last word over a hand.
const WORK = `the invoice totals are off in @api/src/totals.ts`;
const PICK = { provider: `claude`, model: `claude-sonnet-5`, effort: `high`, account: `work` } as const;
const ROLE = { id: `social`, reason: `Reads like social's work.` };
const MODEL = { pick: PICK, reason: `Work for a heavy model.` };
const JUDGE = `claude:claude-haiku-4-5-20251001`;

const scope = effectScope();
afterAll(() => scope.stop());

const fresh = (picks: { auto?: boolean; actsAs?: string; modePick?: `plan` } = {}) => {
    const chat = new Conversation(`c-1`);
    chat.selection.apply({ kind: `set`, picks: { auto: true, ...picks } });
    const routing = scope.run(() => useChatRoute(() => chat))!;
    return {
        chat,
        routing,
        send: (text = WORK, editorContext = false) => routing.beforeSend(chat, text, editorContext),
        worn: () => {
            const { actsAs, model, effort, account, auto, autoPicked } = chat.selection;
            return {
                role: actsAs.value,
                model: model.value,
                effort: effort.value,
                account: account.value,
                auto: auto.value,
                autoPicked: autoPicked.value,
            };
        },
        said: (): string => chat.transcript.messages.value.map((row) => row.text).join(`\n`),
    };
};
const asked = (call = 0) => routeChat.mock.calls[call]?.[0];

beforeEach(() => {
    jest.useFakeTimers();
    settings.value = SETTINGS;
    isGuest.value = false;
    routeChat.mockReset().mockResolvedValue({ judge: JUDGE, role: ROLE, model: MODEL });
});
afterEach(() => jest.useRealTimers());

test(`asks both questions in one call, on the message sent and never on the draft, and wears both answers`, async () => {
    const { chat, send, worn, said } = fresh({ modePick: `plan` });
    chat.attachments.value = [{ id: `u1`, name: `spec.md`, path: `docs/spec.md`, status: `done`, progress: 1 }];
    await advanceTimersByTimeAsync(60_000);
    expect(routeChat).not.toHaveBeenCalled();
    const reading = send(WORK, true);
    expect(chatRouteWait(chat)).toEqual({ since: expect.any(Number) });
    await reading?.done;
    expect(routeChat.mock.calls.map(([input]) => input)).toEqual([
        { prompt: WORK, paths: [`docs/spec.md`, `api/src/totals.ts`], editorContext: true, planMode: true, model: true, role: true },
    ]);
    expect(worn()).toMatchObject({ role: `social`, model: PICK.model, effort: `high`, account: `work`, auto: false, autoPicked: true });
    // The row it spun on now says what was decided, and which model was paid to.
    expect(chatRouteWait(chat)).toBeUndefined();
    expect(chat.transcript.messages.value.some((row) => `noticeWait` in row && row.noticeWait !== undefined)).toBe(false);
    for (const words of [`social`, ROLE.reason, MODEL.reason, `Claude Haiku 4.5`]) {
        expect(said()).toContain(words);
    }
});

test(`lets a role on a model setup answer the model question itself, claiming no other model`, async () => {
    routeChat.mockResolvedValue({ judge: JUDGE, role: { id: `backend`, reason: `Backend's.` }, model: MODEL });
    const { send, worn, said } = fresh();
    await send()?.done;
    expect(worn()).toMatchObject({ role: `backend`, model: `claude-opus-5`, effort: `max`, autoPicked: false });
    expect(said()).not.toContain(MODEL.reason);
});

test.each<[string, { picks?: { auto?: boolean; actsAs?: string }; text?: string; routing?: boolean; guest?: boolean }, object | undefined]>([
    [`the model alone with role matching off`, { routing: false }, { model: true, role: false }],
    [`the role alone with Auto off`, { picks: { auto: false } }, { model: false, role: true }],
    [`the model alone of a chat pointed at a role by hand`, { picks: { actsAs: `social` } }, { model: true, role: false }],
    [`the model alone of a guest, whose chat wears one of its own roles`, { guest: true }, { model: true, role: false }],
    [`the model alone of a message too short to match a role on`, { text: `fix it` }, { model: true, role: false }],
    [`nothing of a greeting`, { text: `hi` }, undefined],
    [`nothing with neither question open`, { picks: { auto: false }, routing: false }, undefined],
])(`asks for %s`, async (_name, { picks, text, routing = true, guest = false }, halves) => {
    settings.value = { ...SETTINGS, roleRouting: routing };
    isGuest.value = guest;
    const { send, worn } = fresh(picks);
    await send(text)?.done;
    expect(asked()).toEqual(halves === undefined ? undefined : expect.objectContaining(halves));
    // Spent or never to be asked: Auto is not left standing as a question nothing will answer.
    expect(worn().auto).toBe(false);
});

test(`never asks a chat under way, one of another sandbox, or the same chat twice`, async () => {
    const [underWay, away, twice] = [fresh(), fresh(), fresh()];
    underWay.chat.transcript.append({ role: `user`, text: `hello` });
    away.chat.box.value = `other-sandbox`;
    expect([underWay.send(), away.send(), routeChat.mock.calls.length]).toEqual([undefined, undefined, 0]);
    await twice.send()?.done;
    expect(chatRouteRead(twice.chat)).toBe(true);
    twice.chat.transcript.adopt([]);
    expect([twice.send(), routeChat.mock.calls.length, chatRouteRead(twice.chat)]).toEqual([undefined, 1, false]);
});

test(`gives way to a hand on either control while the reading ran, and says so`, async () => {
    const { chat, routing, send, worn, said } = fresh();
    const before = worn();
    const reading = send();
    chat.selection.apply({ kind: `set`, picks: { auto: false } });
    routing.byHand();
    await reading?.done;
    expect(worn()).toEqual({ ...before, auto: false });
    expect(said()).toContain(`social`);
});

test(`leaves the chat as it was when a stop drops the reading, its answer unheard and its one reading unspent`, async () => {
    const answer = Promise.withResolvers<ChatRoute>();
    routeChat.mockReturnValueOnce(answer.promise);
    const { chat, send, worn, said } = fresh();
    const before = worn();
    const reading = send();
    reading?.drop();
    answer.resolve({ judge: JUDGE, role: ROLE, model: MODEL });
    await reading?.done;
    expect([worn(), said(), chatRouteWait(chat), routeChat.mock.calls[0]?.[1]?.signal?.aborted]).toEqual([before, ``, undefined, true]);
    // The words did go out, which a chat claiming that nothing was sent has to know.
    expect(chatRouteRead(chat)).toBe(true);
    await send()?.done;
    expect(worn().role).toBe(`social`);
});

test.each([
    [`no answer inside the wait`, () => new Promise<ChatRoute>(() => undefined), true],
    [`a failed call`, () => Promise.reject(new Error(`offline`)), true],
    [`an answer that named nothing`, () => Promise.resolve({ role: { reason: `None fits.` }, model: { reason: `Kept.` } }), false],
])(`holds a send no longer than the wait, and keeps what the chat had on %s`, async (_name, answered, read) => {
    routeChat.mockImplementation(answered);
    const { chat, send, worn, said } = fresh();
    const before = worn();
    const reading = send();
    await advanceTimersByTimeAsync(SEND_WAIT_MS);
    await reading?.done;
    expect([worn(), chatRouteWait(chat), chatRouteRead(chat)]).toEqual([{ ...before, auto: false }, undefined, read]);
    expect(said()).not.toBe(``);
});
