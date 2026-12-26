import { type IntenticApi, resetSandboxScope } from "@intentic/extension-api";
import { fakeSessionApi } from "@intentic/extension-api/session-testing";
import { extensionIdOf } from "@intentic/extension-manifest";
import type { AgentRunPicker } from "@intentic/extension-ui";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { unstubbed } from "@intentic/testing";
import { computed, effectScope } from "vue";
import { CURATE, curateNow, pressOf } from "./curation";
import { bindHost, host } from "./host";
import { messages } from "./i18n";
import { manifest } from "./manifest";

// Curate now outlives the feed that pressed it: it is a run of the window's ledger, so a feed opened after the reader left
// and came back reads it as busy, a second press starts nothing, and a refusal is read there once. The agents board opens
// at the press, by the launch card, which says the outcome itself: no receipt beside it.

await registerExtensionMessages(extensionIdOf(manifest), messages);

const fakeHost = () => {
    const session = fakeSessionApi();
    const presses: { readonly path: string; readonly body: unknown; readonly go: () => void; readonly refuse: (why: Error) => void }[] = [];
    const cards: { readonly title: string }[] = [];
    const json = <T>(path: string, init?: RequestInit): Promise<T> => {
        const answer = Promise.withResolvers<T>();
        presses.push({ path, body: JSON.parse(String(init?.body)), go: () => answer.resolve(JSON.parse(`{ "conversationId": "network-curate-1" }`)), refuse: answer.reject });
        return answer.promise;
    };
    const launchAgent = async <T>(card: { readonly title: string }, start: () => Promise<T>): Promise<T> => {
        cards.push(card);
        return await start();
    };
    bindHost(
        unstubbed<IntenticApi>(`host`, {
            ...session.api,
            backend: unstubbed<IntenticApi[`backend`]>(`backend`, { json }),
            chat: unstubbed<IntenticApi[`chat`]>(`chat`, { launchAgent }),
        }),
    );
    return { session, presses, cards };
};

// One feed, as it sets up; `close` is it going.
const openFeed = () => {
    const scope = effectScope();
    const curate = scope.run(() => host().operations.use(CURATE()))!;
    return { curate, close: (): void => scope.stop() };
};

beforeEach(resetSandboxScope);

test(`a press stays busy for the feed that comes back, and a second press there starts nothing`, async () => {
    const { session, presses, cards } = fakeHost();
    const left = openFeed();
    const pressed = curateNow();
    left.close();

    const { curate } = openFeed();
    expect(curate.busy.value).toBe(true);
    await curateNow();
    expect(presses.map((press) => press.path)).toEqual([`/curate`]);
    expect(cards).toEqual([{ title: `Curate the Network feed` }]);

    presses[0]?.go();
    await pressed;
    expect(curate.busy.value).toBe(false);
    expect(session.receipts).toEqual([]);
});

test(`a refusal that landed with no feed open is on the next one, and only there`, async () => {
    const { session, presses } = fakeHost();
    const left = openFeed();
    const pressed = curateNow();
    left.close();
    presses[0]?.refuse(new Error(`no model has allowance left`));
    await pressed;

    const back = openFeed();
    expect(back.curate.failure.value?.detail).toBe(`no model has allowance left`);
    expect(session.receipts).toEqual([]);
    back.close();
    expect(openFeed().curate.failure.value).toBeUndefined();
});

test(`the press asks for the caret's model where one was picked, and leaves the job's own to the sandbox`, async () => {
    const { presses } = fakeHost();
    const cleared = jest.fn();
    const picker = (overridden: boolean) =>
        unstubbed<AgentRunPicker>(`picker`, {
            model: computed(() => ({ provider: `codex`, model: `gpt-5`, effort: `high`, label: `GPT-5` })),
            overridden: computed(() => overridden),
            booking: computed(() => undefined),
            clear: cleared,
        });
    for (const overridden of [false, true]) {
        const pressed = curateNow(pressOf(picker(overridden)));
        presses.at(-1)?.go();
        await pressed;
    }
    expect(presses.map(({ body }) => body)).toEqual([{}, { pick: { agent: `codex`, model: `gpt-5`, effort: `high` } }]);
    // The next press inherits none of it.
    expect(cleared).toHaveBeenCalledTimes(2);
});
