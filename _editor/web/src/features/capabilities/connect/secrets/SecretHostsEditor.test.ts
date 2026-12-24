// A secret's host guard as its open row shows it: read as its answer ("Any host", or the hosts it goes to unasked), and
// changed in a panel hanging off that answer. Nothing is written until someone who runs secrets presses Save there; a
// host still in the box counts; turning it off keeps the hosts; a connector's own guard says whose it is; and anybody
// else reads the answer with nothing to press.
import "@intentic/testing/dom";
import { ref } from "vue";
import type { SecretRow } from "../../../sandbox/secrets/secretRows";
import { rowWith, secretMounting, SecretPopoverStub } from "../../../../testing/secretPopover";

const setHosts = {
    mutateAsync: jest.fn(async (input: { subject: string; kind: string; guard: boolean; hosts: string[] }) => ({ guard: input.guard, hosts: input.hosts })),
};
// Whether the reader runs secrets: the owner, Full access, or someone given Secrets.
const runsSecrets = ref(true);

jest.doMock(`../../../../models/capabilities/useSecrets`, () => ({
    useRunsSecrets: () => runsSecrets,
    useSecretHosts: () => ({ setHosts }),
}));
jest.doMock(`./SecretPopover.vue`, () => ({ default: SecretPopoverStub }));

const { default: SecretHostsEditor } = await import("./SecretHostsEditor.vue");

const mountSecret = secretMounting();
const mount = (row: SecretRow) => mountSecret(SecretHostsEditor, { row });
const ANSWER = `button[aria-label^="Change where it may go"]`;

beforeEach(() => {
    setHosts.mutateAsync.mockClear();
    runsSecrets.value = true;
});

it("reads as any host, and limits it to the hosts typed or pasted only when someone who runs secrets presses Save", async () => {
    const { el, press, choose, add, save, chips } = mount(rowWith());
    expect(el.textContent).toContain(`Goes to`);
    expect(el.textContent).toContain(`Any host`);
    expect(el.querySelector(`[data-popover]`)).toBeNull();
    await press(ANSWER);
    await choose(`Only these hosts`);
    expect(el.textContent).toContain(`No host listed yet, so every use counts as somewhere new.`);
    await add(`https://API.github.com/user`);
    await add(`*.githubusercontent.com`);
    expect(chips()).toEqual([`api.github.com`, `*.githubusercontent.com`]);
    expect(setHosts.mutateAsync).not.toHaveBeenCalled();
    await save();
    expect(setHosts.mutateAsync).toHaveBeenCalledWith({
        subject: `GITHUB_TOKEN`,
        kind: `secret`,
        guard: true,
        hosts: [`api.github.com`, `*.githubusercontent.com`],
    });
    expect(el.querySelector(`[data-popover]`)).toBeNull();
});

it("counts a host still in the box when Save is pressed, rather than dropping what was typed", async () => {
    const { press, choose, fill, save } = mount(rowWith());
    await press(ANSWER);
    await choose(`Only these hosts`);
    await fill(`gitlab.lan`);
    await save();
    expect(setHosts.mutateAsync).toHaveBeenCalledWith({ subject: `GITHUB_TOKEN`, kind: `secret`, guard: true, hosts: [`gitlab.lan`] });
});

it("says so when what was typed is not a host, adds nothing, and saves nothing", async () => {
    const { el, press, choose, add, save, chips } = mount(rowWith());
    await press(ANSWER);
    await choose(`Only these hosts`);
    await add(`*.com`);
    expect(el.textContent).toContain(`That is not a host. Write one like api.example.com, or *.example.com for every host under it.`);
    expect(chips()).toEqual([]);
    await save();
    expect(setHosts.mutateAsync).not.toHaveBeenCalled();
    expect(el.querySelector(`[data-popover]`)).not.toBeNull();
});

it("reads a connector's own guard as its hosts, says whose they are, and lets them go anywhere while keeping them", async () => {
    const { el, press, choose, save, chips } = mount(
        rowWith({ key: `github`, kind: `capability`, status: `connected`, hosts: { guard: true, list: [`api.github.com`, `github.com`], source: `connector` } }),
    );
    expect(el.textContent).toContain(`api.github.com, github.com`);
    expect(el.textContent).toContain(`Set by its connector`);
    await press(ANSWER);
    expect(el.textContent).toContain(`Its connector's own hosts for its service.`);
    expect(chips()).toEqual([`api.github.com`, `github.com`]);
    await choose(`Any host`);
    await save();
    expect(setHosts.mutateAsync).toHaveBeenCalledWith({ subject: `github`, kind: `capability`, guard: false, hosts: [`api.github.com`, `github.com`] });
});

it("limits a guard that is off to the hosts it kept, when turned back on", async () => {
    const { el, press, choose, save, chips } = mount(
        rowWith({ key: `github`, kind: `capability`, status: `connected`, hosts: { guard: false, list: [`api.github.com`], source: `owner` } }),
    );
    expect(el.textContent).toContain(`Any host`);
    await press(ANSWER);
    await choose(`Only these hosts`);
    expect(chips()).toEqual([`api.github.com`]);
    await save();
    expect(setHosts.mutateAsync).toHaveBeenCalledWith({ subject: `github`, kind: `capability`, guard: true, hosts: [`api.github.com`] });
});

it("shows anyone who does not run secrets the answer as it stands, with nothing to press", () => {
    runsSecrets.value = false;
    const { el } = mount(rowWith({ hosts: { guard: true, list: [`api.github.com`], source: `owner` } }));
    expect(el.textContent).toContain(`api.github.com`);
    expect(el.querySelector(ANSWER)).toBeNull();
    expect(el.querySelector(`input`)).toBeNull();
});
