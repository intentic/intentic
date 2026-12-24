// Opens the vpn tile over a live tunnel: a credential the form was never shown survives a save untouched.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import { capabilitiesPage, submit, type } from "../../testing/capabilitiesPage";

const page = await capabilitiesPage();

const openOffice = (): HTMLElement => {
    page.add.mockClear();
    // `secrets: ['config']` marks the WireGuard key as stored but withheld, distinguishing a real secret from an empty box.
    page.capabilities.value = [
        { id: `office`, kind: `vpn`, status: { state: `active` }, config: { provider: `wireguard`, autoConnect: `on` }, secrets: [`config`] },
    ];
    return page.open(`vpn`, { edit: `office` });
};

it(`saves over the same connection and keeps the credential it was never shown`, async () => {
    const el = openOffice();

    submit(el);
    await waitFor(() => expect(page.add).toHaveBeenCalledTimes(1));

    // Same id: an edit, not a second tunnel. VAULTED marks the kept key instead of an empty config.
    expect(page.add).toHaveBeenCalledWith(expect.objectContaining({ id: `office`, kind: `vpn` }));
    expect(page.add.mock.calls[0]?.[0].config).toEqual({ provider: `wireguard`, config: VAULTED, autoConnect: `on` });
});

it(`replaces the credential when one is actually typed`, async () => {
    const el = openOffice();

    const box = el.querySelector(`textarea`)!;
    await type(box, `[Interface]\nPrivateKey = NEW\n`);
    // A typed value is a value meant: the placeholder only covers a box left alone.
    expect(box.placeholder).not.toContain(`already set`);

    submit(el);
    await waitFor(() => expect(page.add).toHaveBeenCalledTimes(1));
    expect(page.add.mock.calls[0]?.[0].config[`config`]).toBe(`[Interface]\nPrivateKey = NEW`);
});
