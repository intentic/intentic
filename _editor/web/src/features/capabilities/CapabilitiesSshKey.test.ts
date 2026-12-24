// Mounts the SSH tile and connects a machine with nobody handling a private key: the sandbox makes the pair, the form
// shows the public half and the one command that authorizes it, and what it sends is a marker naming the key the
// sandbox kept, never a key.
import "@intentic/testing/dom";
import type { AddCapabilityInput } from "@intentic/capability-catalog";
import { type SshKey, stashedMarker } from "@intentic/sandbox-contract/schemas/capabilities";
import { VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import { waitFor } from "@intentic/testing/bun";
import { nextTick } from "vue";
import { capabilitiesPage, submit, type } from "../../testing/capabilitiesPage";

const generateSshKey = jest.fn<() => Promise<SshKey>>();
jest.doMock(`../../models/capabilities/generateSshKey`, () => ({ generateSshKey: () => generateSshKey() }));

const page = await capabilitiesPage();
const { forgetOperations } = await import("../../workbench/operations/operations");

// A key made for a form is kept in the operations ledger until the connection is saved with it.
afterEach(() => forgetOperations());

const PUBLIC = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOTvguxSytEi7TywcezOzMNcrdb4VPOz4TuDP/ezdzI8 intentic-box`;
const AUTHORIZE = `mkdir -p ~/.ssh && echo '${PUBLIC}' >> ~/.ssh/authorized_keys`;
const TOKEN = `one-time-token`;

// An edit opens over a connection the daemon echoed: its settings, the public half of its key, and which credentials it
// holds but never shows.
const start = (editing?: { id: string; config: Record<string, string | number>; secrets: string[] }): HTMLElement => {
    page.capabilities.value = editing === undefined ? [] : [{ kind: `ssh`, status: { state: `active` }, ...editing }];
    page.add.mockClear();
    generateSshKey.mockReset();
    generateSshKey.mockResolvedValue({ publicKey: PUBLIC, token: TOKEN });
    return page.open(`ssh`, editing === undefined ? {} : { edit: editing.id });
};

const boxFor = (el: HTMLElement, label: string): HTMLInputElement =>
    [...el.querySelectorAll(`label`)].find((row) => row.textContent?.startsWith(label))!.querySelector(`input`)!;
const buttonNamed = (el: HTMLElement, name: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === name);
// A sign-in choice, by what it says: a labelled tab carries no aria-label of its own.
const authTab = (el: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll<HTMLButtonElement>(`[role="tab"]`)].find((tab) => tab.textContent?.trim() === label);
const pickAuth = async (el: HTMLElement, label: string): Promise<void> => {
    authTab(el, label)!.click();
    await nextTick();
};
const fillMachine = async (el: HTMLElement): Promise<void> => {
    await type(boxFor(el, `Host`), `box.example.com`);
    await type(boxFor(el, `User`), `deploy`);
};
const submitted = async (el: HTMLElement): Promise<AddCapabilityInput | undefined> => {
    submit(el);
    await waitFor(() => expect(page.add).toHaveBeenCalledTimes(1));
    return page.add.mock.calls[0]?.[0];
};

it(`generates the key in the sandbox by default, shows the public half and the command, and sends only a marker`, async () => {
    const el = start();
    // Nothing to paste: the tile opens on the generator, not on a box for a private key.
    expect(authTab(el, `Generate a key for me`)?.getAttribute(`aria-selected`)).toBe(`true`);
    expect(el.querySelector(`textarea`)).toBeNull();

    await fillMachine(el);
    buttonNamed(el, `Generate a key`)!.click();
    await waitFor(() => expect(el.textContent).toContain(AUTHORIZE));

    expect(generateSshKey).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain(`Public key`);
    // Whose authorized_keys it goes in: the user the connection signs in as.
    expect(el.textContent).toContain(`Authorize it: run this on the server, signed in as deploy`);

    const input = await submitted(el);
    expect(input?.kind).toBe(`ssh`);
    expect(input?.config).toEqual({
        host: `box.example.com`,
        port: `22`,
        user: `deploy`,
        auth: `generated`,
        privateKey: stashedMarker(TOKEN),
        adminPasswordOf: `user`,
    });
});

// Both answer the same key: a marker left behind would show up in the paste box as text, and would be sent as a key.
// The key made is the form's, though: its public half may already be on the server, so coming back shows it again
// rather than a button whose press would make one the server has never seen.
it(`switching to a pasted key after generating one leaves the box empty, and coming back shows the same key`, async () => {
    const el = start();
    await fillMachine(el);
    buttonNamed(el, `Generate a key`)!.click();
    await waitFor(() => expect(el.textContent).toContain(PUBLIC));

    await pickAuth(el, `Paste my own key`);
    expect(el.querySelector(`textarea`)?.value).toBe(``);

    await pickAuth(el, `Generate a key for me`);
    expect(el.textContent).toContain(AUTHORIZE);
    expect(generateSshKey).toHaveBeenCalledTimes(1);

    const input = await submitted(el);
    expect(input?.config[`privateKey`]).toBe(stashedMarker(TOKEN));
});

it(`editing a generated connection shows its public key again, and saving keeps the key it holds`, async () => {
    const el = start({
        id: `box`,
        config: { host: `box.example.com`, port: 22, user: `deploy`, auth: `generated`, publicKey: PUBLIC },
        secrets: [`privateKey`],
    });
    await waitFor(() => expect(el.textContent).toContain(AUTHORIZE));
    expect(buttonNamed(el, `Generate a new key`)).toBeInstanceOf(HTMLButtonElement);

    const input = await submitted(el);
    expect(input?.config).toEqual({
        host: `box.example.com`,
        port: `22`,
        user: `deploy`,
        auth: `generated`,
        privateKey: VAULTED,
        adminPasswordOf: `user`,
    });
    expect(generateSshKey).not.toHaveBeenCalled();
});
