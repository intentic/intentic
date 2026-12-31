// The "By voice" group: a name is written to the role when the field is left, and one that could never be told apart stays
// in the field with why.
import "@intentic/testing/dom";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { VoicePicks, VoiceSettings } from "@intentic/sandbox-contract/schemas/voice";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import type { Speaking } from "../../agent-settings/behaviour/voice/voiceChoices";

const roles = ref<Role[]>([]);
jest.doMock(`../../../../models/sandbox/roles/useRoles`, () => ({ useRoles: () => ({ roles }) }));
const voice: Partial<VoiceSettings> = { voices: { pl: `piper/pl_PL-gosia-medium` } };
jest.doMock(`../../../../models/sandbox/useSandboxSettings`, () => ({ useSandboxSettings: () => ({ settings: ref({ voice }) }) }));
const daemonVersion = ref<string>();
jest.doMock(`../../../../client/sandbox/daemon/useDaemonVersion`, () => ({ daemonVersion }));

// The list that picks the voices is the sandbox's too, and tested by what it is given and what it sends back.
let list: { readonly speaking: Speaking; readonly pick: (voices: VoicePicks) => void } | undefined;
const VoiceList = defineComponent({
    props: { speaking: { type: Object, required: true }, disabled: Boolean },
    emits: [`pick`],
    setup: (props, { emit }) => () => {
        list = { speaking: props.speaking as Speaking, pick: (voices) => emit(`pick`, voices) };
        return null;
    },
});
jest.doMock(`../../agent-settings/behaviour/voice/VoiceList.vue`, () => ({ default: VoiceList }));

const { default: RoleByVoice } = await import(`./RoleByVoice.vue`);

let app: App | undefined;
const mount = (name: string) => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const held = { name: ref(name), voices: ref<VoicePicks>({}) };
    app = createApp({
        render: () =>
            h(RoleByVoice, {
                roleId: `teni`,
                label: `Teni`,
                name: held.name.value,
                voices: held.voices.value,
                "onUpdate:name": (next: string) => (held.name.value = next),
                "onUpdate:voices": (next: VoicePicks) => (held.voices.value = next),
            }),
    });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    const field = (): HTMLInputElement => el.querySelector(`input`)!;
    const write = async (value: string): Promise<void> => {
        field().value = value;
        field().dispatchEvent(new Event(`input`));
        await nextTick();
        field().dispatchEvent(new Event(`change`));
        await nextTick();
    };
    return { el, held, field, write };
};

beforeEach(() => {
    daemonVersion.value = undefined;
    list = undefined;
    roles.value = [
        { id: `teni`, capabilities: [], wakeWord: `Teni` },
        { id: `max`, capabilities: [], wakeWord: `Max` },
    ];
});
afterEach(() => {
    app?.unmount();
    document.body.innerHTML = ``;
});

test(`a name is kept as the field is left, and cleared it calls nobody`, async () => {
    const { held, write } = mount(`Teni`);
    await write(` Oskar `);
    expect(held.name.value).toBe(`Oskar`);
    await write(``);
    expect(held.name.value).toBe(``);
});

test(`one that sounds like another role's stays in the field, marked, with whose it is, and the role keeps the old one`, async () => {
    const { el, held, field, write } = mount(`Teni`);
    await write(`Maks`);
    expect([held.name.value, field().value, field().getAttribute(`aria-invalid`)]).toEqual([`Teni`, `Maks`, `true`]);
    expect(el.textContent).toContain(`Max`);
});

test(`a voice picked is the role's, over what the sandbox speaks the other languages with`, async () => {
    const { held } = mount(`Teni`);
    expect(list?.speaking).toMatchObject({ voices: {}, under: { pl: `piper/pl_PL-gosia-medium` } });
    list?.pick({ en: `kokoro/am_michael` });
    await nextTick();
    expect(held.voices.value).toEqual({ en: `kokoro/am_michael` });
    expect(list?.speaking.voices).toEqual({ en: `kokoro/am_michael` });
});

// compat(daemon<1.497.0)
test(`a sandbox whose roles keep neither is not asked for them`, () => {
    daemonVersion.value = `1.496.0`;
    expect(mount(`Teni`).el.textContent).toBe(``);
});
