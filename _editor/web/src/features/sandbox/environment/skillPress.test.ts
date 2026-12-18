// Pins what a skill's switch shows when the sandbox refuses it: the row goes back, so the switch does too, and the
// refusal is said. Both doors: a built-in tool's press is a settings write, one of the owner's own is skills.switch.
import "@intentic/testing/dom";
import { type SandboxSettings, SandboxSettingsSchema, type SkillSummary, type SkillSwitch } from "@intentic/sandbox-contract/schemas/settings";
import { QueryClient } from "@tanstack/vue-query";
import { stubGlobal, waitFor } from "@intentic/testing/bun";
import { computed } from "vue";
import { inSetup } from "../../../testing/inSetup";

stubGlobal(`localStorage`, { getItem: () => null, setItem: () => {}, removeItem: () => {} });

const { SandboxHttpError } = await import("../../../client/sandbox/sandboxHttpError");
const { rpcKey } = await import("../../../lib/queryKeys");
const { useSkillPress } = await import("./skillPress");

const SETTINGS: SandboxSettings = SandboxSettingsSchema.parse({ skills: [`lsp`] });
const NEVER = new Promise<never>(() => {});

const row = (over: Partial<SkillSummary>): SkillSummary => ({
    id: `notes`,
    name: `notes`,
    description: `Use when the user asks for notes.`,
    origin: `own`,
    enabled: true,
    switchable: true,
    editable: true,
    removable: true,
    ...over,
});
const OWN = row({});
const BUILTIN = row({ id: `lsp`, name: `lsp`, origin: `builtin`, editable: false, removable: false });

// A write the daemon answers only when the suite says, so the press is seen landing on the row before it is taken back.
const held = () => {
    let refuse: (words: string) => void = () => {};
    const answer = new Promise<never>((_resolve, reject) => {
        refuse = (words) => reject(new SandboxHttpError(409, words));
    });
    return { write: (): Promise<never> => answer, refuse: (words: string) => refuse(words) };
};

const switchOwn = jest.fn<(input: SkillSwitch) => Promise<void>>();
const saveSettings = jest.fn<(settings: SandboxSettings) => Promise<void>>();
let stop: (() => void) | undefined;

// The list as the daemon last answered it, on a client of the suite's own, and the press handed the fake doors.
const pressed = (settings: SandboxSettings | undefined) => {
    const client = new QueryClient();
    client.setQueryData(rpcKey(`skills.list`), [OWN, BUILTIN]);
    const setUp = inSetup(() => useSkillPress({ settings: computed(() => settings), switchOwn, saveSettings, client }));
    stop = setUp.stop;
    const enabledOf = (id: string): boolean | undefined => client.getQueryData<SkillSummary[]>(rpcKey(`skills.list`))?.find((entry) => entry.id === id)?.enabled;
    return { ...setUp.result, enabledOf };
};

afterEach(() => {
    stop?.();
    switchOwn.mockReset();
    saveSettings.mockReset();
});

test("a refused switch of one of the owner's own goes back and says why", async () => {
    const refused = `The skill's folder is read-only.`;
    const daemon = held();
    switchOwn.mockImplementation(daemon.write);
    const { setEnabled, refusal, enabledOf } = pressed(SETTINGS);

    setEnabled(OWN, false);

    await waitFor(() => expect(enabledOf(`notes`)).toBe(false));
    daemon.refuse(refused);
    await waitFor(() => expect(refusal.value?.detail).toBe(refused));
    expect(refusal.value?.title).toBe(`Couldn't switch notes`);
    expect(refusal.value?.tone).toBe(`danger`);
    expect(enabledOf(`notes`)).toBe(true);
    expect(switchOwn).toHaveBeenCalledWith({ name: `notes`, on: false });
    expect(saveSettings).not.toHaveBeenCalled();
});

test("a refused switch of a built-in tool goes back and says why, and the next press clears it", async () => {
    const unreadable = `settings.json could not be read by this build`;
    const daemon = held();
    saveSettings.mockImplementation(daemon.write);
    const { setEnabled, refusal, enabledOf } = pressed(SETTINGS);

    setEnabled(BUILTIN, false);

    await waitFor(() => expect(enabledOf(`lsp`)).toBe(false));
    daemon.refuse(unreadable);
    await waitFor(() => expect(refusal.value?.detail).toBe(unreadable));
    expect(refusal.value?.title).toBe(`Couldn't switch lsp`);
    expect(enabledOf(`lsp`)).toBe(true);
    // The whole settings object, with only the built-in list changed: the route replaces it entirely.
    expect(saveSettings).toHaveBeenCalledWith({ ...SETTINGS, skills: [] });
    expect(switchOwn).not.toHaveBeenCalled();

    // A second press is a new attempt: the old reason goes while it runs.
    saveSettings.mockImplementation(() => NEVER);
    setEnabled(BUILTIN, false);
    await waitFor(() => expect(refusal.value).toBeUndefined());
});

test("a built-in tool's press writes nothing before the settings are read", async () => {
    const { setEnabled, refusal, enabledOf } = pressed(undefined);

    setEnabled(BUILTIN, false);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(saveSettings).not.toHaveBeenCalled();
    expect(enabledOf(`lsp`)).toBe(true);
    expect(refusal.value).toBeUndefined();
});
