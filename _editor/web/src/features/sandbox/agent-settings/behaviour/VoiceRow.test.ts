// The preview's progress is a status under the pickers, never a long label that changes their layout.
import "@intentic/testing/dom";
import type { VoicesView } from "@intentic/sandbox-contract/schemas/voice";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, ref } from "vue";
import type { SpeechPlayerState } from "../../../../models/voice/speechPlayer";

const view: VoicesView = {
    voices: [{ id: `kokoro/am_michael`, label: `Michael`, languages: [`en`], accent: `US`, gender: `male`, installed: true }],
    defaults: { en: `kokoro/am_michael` },
    provisioned: true,
};
jest.doMock(`../../../../client/sandbox/useSandboxQuery`, () => ({ useSandboxQuery: () => ({ query: { data: ref(view) }, error: ref() }) }));

const player = {
    state: ref<SpeechPlayerState>(`idle`),
    speaking: ref<string>(),
    progress: ref<number>(),
    notice: ref<string>(),
    say: jest.fn(),
    stop: jest.fn(),
};
jest.doMock(`../../../../models/voice/speechPlayer`, () => ({ useSpeechPlayer: () => player }));

const { default: VoiceRow } = await import(`./VoiceRow.vue`);

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

test(`preparing and downloading stay out of the compact preview button`, async () => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(VoiceRow, { speaking: { voices: { en: `kokoro/am_michael` } } }) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);

    const button = (): HTMLButtonElement => el.querySelector(`button[aria-pressed]`)!;
    expect(button().textContent).toBe(`Play`);
    expect(el.querySelector(`[role="status"]`)).toBeNull();

    player.speaking.value = `preview:kokoro/am_michael`;
    player.state.value = `preparing`;
    await nextTick();
    expect(button().textContent).toBe(`Stop`);
    expect(el.querySelector(`[role="status"]`)?.textContent).toBe(`Getting the voice ready…`);

    player.state.value = `downloading`;
    player.progress.value = 0.42;
    await nextTick();
    expect(button().textContent).toBe(`Stop`);
    expect(el.querySelector(`[role="status"]`)?.textContent).toBe(`Downloading the voice… 42%`);

    player.state.value = `speaking`;
    await nextTick();
    expect(button().textContent).toBe(`Stop`);
    expect(el.querySelector(`[role="status"]`)).toBeNull();
});
