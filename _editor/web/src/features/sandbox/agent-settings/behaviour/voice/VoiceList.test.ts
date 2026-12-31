// A language's line: its voice heard and changed where it is read, the wait said beside the button that was pressed.
import "@intentic/testing/dom";
import type { VoicePicks, VoicesView } from "@intentic/sandbox-contract/schemas/voice";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import type { SayOptions, SpeechEnd, SpeechPlayerState } from "../../../../../models/voice/speechPlayer";

const view: VoicesView = {
    voices: [
        { id: `kokoro/af_heart`, label: `Heart`, languages: [`en`], gender: `female`, model: `kokoro`, bytes: 1, installed: true },
        { id: `kokoro/am_fenrir`, label: `Fenrir`, languages: [`en`], gender: `male`, model: `kokoro`, bytes: 1, installed: true },
        { id: `piper/tr_TR-dfki-medium`, label: `DFKI`, languages: [`tr`], gender: `male`, model: `dfki`, bytes: 1, installed: true },
    ],
    defaults: { en: `kokoro/af_heart`, tr: `piper/tr_TR-dfki-medium` },
    provisioned: true,
};
jest.doMock(`../../../../../client/sandbox/useSandboxQuery`, () => ({
    useSandboxQuery: () => ({ query: { data: ref(view) }, loaded: computed(() => ({ state: `ready`, data: view })) }),
}));

const player = {
    state: ref<SpeechPlayerState>(`idle`),
    speaking: ref<string>(),
    progress: ref<number>(),
    notice: ref<string>(),
    say: jest.fn(),
    stop: jest.fn(),
};
let end: (how: SpeechEnd) => void = () => undefined;
const rest = (how: SpeechEnd): void => {
    player.state.value = `idle`;
    player.speaking.value = undefined;
    end(how);
};
jest.doMock(`../../../../../models/voice/speechPlayer`, () => ({ useSpeechPlayer: () => player }));

const { default: VoiceList } = await import(`./VoiceList.vue`);

let app: App | undefined;
const mount = (voices: VoicePicks) => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const held = ref(voices);
    app = createApp({ render: () => h(VoiceList, { speaking: { voices: held.value }, onPick: (next: VoicePicks) => (held.value = next) }) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    const line = (language: string): HTMLElement => el.querySelector(`[data-voice-language="${language}"]`)!;
    return {
        held,
        line,
        play: (within: ParentNode): HTMLButtonElement => within.querySelector(`[data-voice-stage]`)!,
        voice: (language: string): HTMLButtonElement | null => line(language).querySelector(`button[aria-haspopup]`),
        said: (language: string): string | null => line(language).querySelector(`[role="status"]`)!.textContent,
        choice: (id: string): HTMLElement | null => document.querySelector(`[data-voice="${id}"]`),
    };
};

beforeEach(() => {
    // A panel whose anchor has no size puts itself away, and nothing has one where nothing is laid out.
    jest.spyOn(Element.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 100, 20));
    player.say.mockImplementation((_text: string, { key }: SayOptions) => {
        player.speaking.value = key;
        player.state.value = `preparing`;
        return new Promise<SpeechEnd>((settle) => (end = settle));
    });
    player.stop.mockImplementation(() => rest(`stopped`));
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    rest(`stopped`);
    player.notice.value = undefined;
    jest.restoreAllMocks();
    player.say.mockReset();
    player.stop.mockReset();
    document.body.innerHTML = ``;
});

test(`the button carries every stage of the wait, and the words stand beside the language, not in its voice`, async () => {
    const { line, play, voice, said } = mount({ en: `kokoro/am_fenrir` });
    const shown = voice(`en`)!.textContent;
    play(line(`en`)).click();
    await nextTick();
    expect([play(line(`en`)).dataset[`voiceStage`], said(`en`)]).toEqual([`preparing`, ``]);

    player.state.value = `downloading`;
    player.progress.value = 0.42;
    await nextTick();
    expect([play(line(`en`)).dataset[`voiceStage`], said(`en`)]).toEqual([`downloading`, `Downloading 42%`]);
    expect(voice(`en`)!.textContent).toBe(shown);

    player.state.value = `speaking`;
    await nextTick();
    expect([play(line(`en`)).dataset[`voiceStage`], said(`en`)]).toEqual([`speaking`, ``]);
    play(line(`en`)).click();
    await nextTick();
    expect([player.stop.mock.calls.length, play(line(`en`)).dataset[`voiceStage`]]).toEqual([1, `idle`]);
});

test(`a voice is heard in the list without being picked, and picked while it speaks it goes on under the line`, async () => {
    const { held, line, play, voice, choice } = mount({});
    voice(`en`)!.click();
    await nextTick();
    play(choice(`kokoro/am_fenrir`)!).click();
    await nextTick();
    expect([held.value, play(line(`en`)).dataset[`voiceStage`]]).toEqual([{}, `idle`]);

    choice(`kokoro/am_fenrir`)!.querySelector<HTMLElement>(`[role="radio"]`)!.click();
    await nextTick();
    expect(held.value).toEqual({ en: `kokoro/am_fenrir` });
    expect([player.stop.mock.calls.length, play(line(`en`)).dataset[`voiceStage`]]).toEqual([0, `preparing`]);
});

test(`a sample nothing on the page shows any more is stopped: the list picked past it, and the page left`, async () => {
    const { voice, play, line, choice } = mount({});
    voice(`en`)!.click();
    await nextTick();
    play(choice(`kokoro/am_fenrir`)!).click();
    choice(`kokoro/af_heart`)!.querySelector<HTMLElement>(`[role="radio"]`)!.click();
    await nextTick();
    expect(player.stop).toHaveBeenCalledTimes(1);

    play(line(`en`)).click();
    app?.unmount();
    app = undefined;
    expect(player.stop).toHaveBeenCalledTimes(2);
});

test(`one that could not be heard says why under its line`, async () => {
    const { line, play } = mount({});
    play(line(`en`)).click();
    player.notice.value = `The sandbox could not be reached to speak.`;
    rest(`failed`);
    await nextTick();
    await nextTick();
    expect(line(`en`).parentElement!.textContent).toContain(`The sandbox could not be reached to speak.`);
});

test(`a language with one voice is heard and not chosen, and picking the default takes the pick away`, async () => {
    const { held, line, voice, choice } = mount({ en: `kokoro/am_fenrir`, tr: `piper/tr_TR-dfki-medium` });
    expect([voice(`tr`), line(`tr`).textContent]).toEqual([null, expect.stringContaining(`DFKI`)]);
    voice(`en`)!.click();
    await nextTick();
    choice(`kokoro/af_heart`)!.querySelector<HTMLElement>(`[role="radio"]`)!.click();
    await nextTick();
    expect(held.value).toEqual({ tr: `piper/tr_TR-dfki-medium` });
});
