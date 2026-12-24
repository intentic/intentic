// A sandbox-held secret's program guard as its open row shows it: read as its answer ("Asks each time", or the programs
// and apps it is typed into unasked), and changed in a panel hanging off that answer, where programs and Android apps are
// added as typed and saved together with "any field" only when someone who runs secrets presses Save. What is not a
// program or a package is said and not added, and anybody else reads the answer with nothing to press.
import "@intentic/testing/dom";
import { nextTick, ref } from "vue";
import type { SecretInventoryEntry, SecretProgramGuard } from "@intentic/sandbox-contract/schemas/secrets";
import { rowWith, secretMounting, SecretPopoverStub } from "../../../../testing/secretPopover";

const setPrograms = {
    mutateAsync: jest.fn(async (input: SecretProgramGuard) => ({ programs: input.programs, packages: input.packages, anyField: input.anyField })),
};
// Whether the reader runs secrets: the owner, Full access, or someone given Secrets.
const runsSecrets = ref(true);
const guards = ref<SecretProgramGuard[]>([]);

jest.doMock(`../../../../models/capabilities/useSecrets`, () => ({
    useRunsSecrets: () => runsSecrets,
    useSecretPrograms: () => ({
        programsFor: (subject: string) => guards.value.find((guard) => guard.subject === subject),
        setPrograms,
    }),
}));

jest.doMock(`./SecretPopover.vue`, () => ({ default: SecretPopoverStub }));

const { default: SecretProgramsEditor } = await import("./SecretProgramsEditor.vue");

const mountSecret = secretMounting();
const mount = (entry: Partial<SecretInventoryEntry> = {}) => mountSecret(SecretProgramsEditor, { row: rowWith({ key: `VPN_PASSWORD`, ...entry }) });
const ANSWER = `button[aria-label^="Change what it may be typed into"]`;
const WINDOW = `form[data-programs="window"]`;
const ANDROID = `form[data-programs="android"]`;

beforeEach(() => {
    setPrograms.mutateAsync.mockClear();
    runsSecrets.value = true;
    guards.value = [];
});

it("reads as asking each time, and saves the programs, apps and any-field choice together only on Save", async () => {
    const { el, press, add, save, chips } = mount();
    expect(el.textContent).toContain(`Typed into`);
    expect(el.textContent).toContain(`Asks each time`);
    await press(ANSWER);
    expect(el.textContent).toContain(`Nothing listed, so typing it into any window asks first.`);
    await add(`FortiClient.exe`, WINDOW);
    // One program by any case: Windows matches the name without it.
    await add(`forticlient.exe`, WINDOW);
    await add(`com.fortinet.forticlient`, ANDROID);
    expect(chips()).toEqual([`FortiClient.exe`, `com.fortinet.forticlient`]);
    el.querySelector<HTMLInputElement>(`input[role="switch"]`)?.click();
    await nextTick();
    expect(setPrograms.mutateAsync).not.toHaveBeenCalled();
    await save();
    expect(setPrograms.mutateAsync).toHaveBeenCalledWith({
        subject: `VPN_PASSWORD`,
        programs: [`FortiClient.exe`],
        packages: [`com.fortinet.forticlient`],
        anyField: true,
    });
    expect(el.querySelector(`[data-popover]`)).toBeNull();
});

it("says so when what was typed is not a program or an app, and adds nothing", async () => {
    const { el, press, add, chips } = mount();
    await press(ANSWER);
    await add(`forticlient`, ANDROID);
    expect(el.textContent).toContain(`That is not an Android app. Write its package name, like com.fortinet.forticlient.`);
    await add(`   `, WINDOW);
    expect(el.textContent).toContain(`That is not a program.`);
    expect(chips()).toEqual([]);
});

it("reads the list the sandbox keeps as its answer, and takes one away", async () => {
    guards.value = [{ subject: `VPN_PASSWORD`, programs: [`mstsc.exe`, `FortiClient.exe`], packages: [], anyField: false }];
    const { el, press, save, chips } = mount();
    expect(el.textContent).toContain(`mstsc.exe, FortiClient.exe`);
    expect(el.textContent).toContain(`Password fields only · anywhere else asks`);
    await press(ANSWER);
    expect(chips()).toEqual([`mstsc.exe`, `FortiClient.exe`]);
    el.querySelector<HTMLButtonElement>(`button[aria-label="Remove mstsc.exe"]`)?.click();
    await nextTick();
    await save();
    expect(setPrograms.mutateAsync).toHaveBeenCalledWith({ subject: `VPN_PASSWORD`, programs: [`FortiClient.exe`], packages: [], anyField: false });
});

it("shows anyone who does not run secrets the answer as it stands, with nothing to press", () => {
    runsSecrets.value = false;
    const listed = mount({ programs: { programs: [`FortiClient.exe`], packages: [], anyField: true, source: `owner` } });
    expect(listed.el.textContent).toContain(`FortiClient.exe`);
    expect(listed.el.textContent).toContain(`Any field · anywhere else asks`);
    expect(listed.el.querySelector(ANSWER)).toBeNull();
    expect(listed.el.querySelector(`input`)).toBeNull();
    const none = mount();
    expect(none.el.textContent).toContain(`Asks each time`);
});
