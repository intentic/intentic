import { shallowRef } from "vue";
import type { SpeechEnd, SpeechPlayer, SpeechPlayerState } from "../../../models/voice/speechPlayer";
import { useNotifications } from "../../../workbench/notifications/notifications";

jest.doMock(`../../../client/sandbox/streams/wsTicket`, () => ({ socketUrl: async () => undefined }));
const { excerptOf, readAloud, readAloudNotice } = await import("./readAloud");

// What a person is told while a reply is read aloud: which one and how far it is, and why when it fails.
it.each([
    [`## Done\n\nThe **form** now rejects it.`, `Done`],
    ["```ts\nconst a = 1;\n```\n- See [the docs](https://x.dev) for `why`", `See the docs for why`],
    [`word `.repeat(40), `${`word `.repeat(14)}w…`],
])(`says which reply by its first line of plain prose: %j`, (reply, excerpt) => {
    expect(excerptOf(reply)).toBe(excerpt);
});

it(`draws a card only for the reply being read, not for what else the voice says`, () => {
    const read = { key: `read:m1`, excerpt: `Fixed the login form` };
    const card = (state: SpeechPlayerState, speaking: string | undefined = read.key, notice?: string) =>
        readAloudNotice({ state, speaking, progress: 0.424, notice }, read, () => undefined);
    expect(card(`preparing`)).toMatchObject({ spin: true, detail: `“Fixed the login form”` });
    expect(card(`downloading`)?.title).toContain(`42`);
    // A provider that failed over is still reading, in another voice, which is worth saying.
    expect(card(`speaking`, read.key, `Another voice is speaking.`)?.detail).toBe(`Another voice is speaking.`);
    expect([card(`idle`), card(`speaking`, `talk:c1:m2`)]).toEqual([undefined, undefined]);
});

it.each<[SpeechEnd, string | undefined]>([
    [`failed`, `The sandbox could not be reached to speak.`],
    [`stopped`, undefined],
])(`reads the whole reply, and says why when it %s, but a stop is no news`, async (end, reported) => {
    const said: string[] = [];
    const player: SpeechPlayer = {
        state: shallowRef(`idle`),
        speaking: shallowRef(),
        progress: shallowRef(),
        notice: shallowRef(`The sandbox could not be reached to speak.`),
        say: async (text) => {
            said.push(text);
            return end;
        },
        stop: () => undefined,
    };
    const { dismissReceipt, receipt } = useNotifications();
    dismissReceipt();
    await readAloud(`The whole reply.`, { key: `read:m1`, conversationId: `c1` }, player);
    expect([said, receipt.value?.detail]).toEqual([[`The whole reply.`], reported]);
});
