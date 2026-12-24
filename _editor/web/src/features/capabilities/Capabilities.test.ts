// The FortiClient import: these tests open the real tile and drop a file on it, since anything short of that (finding,
// opening, copying the config by hand) is slow enough to make re-typing a gateway the faster path.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { ForticlientConnection } from "@intentic/sandbox-contract/schemas/vpn";
import { nextTick } from "vue";
import { capabilitiesPage } from "../../testing/capabilitiesPage";

const page = await capabilitiesPage();
afterEach(() => page.importForticlient.mockReset());

const connection = (overrides: Partial<ForticlientConnection> = {}): ForticlientConnection => ({
    id: `safety-hab`,
    label: `safety-hab`,
    provider: `fortinet`,
    server: `91.234.246.82`,
    port: 10444,
    needs: [`username`, `password`],
    ...overrides,
});

// The only droppable element in the import block; it names what it wants in words.
const dropZone = (el: HTMLElement): HTMLButtonElement =>
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Drop the configuration file here`))!;
// Everything the import section renders, not the vpn form (which has its own WireGuard textarea); anchored on the
// file input rather than the zone, since the zone relabels itself as it reads.
const importBlock = (el: HTMLElement): HTMLElement => el.querySelector<HTMLInputElement>(`input[type="file"]`)!.parentElement!;

// jsdom has no DragEvent and `dataTransfer` isn't assignable on a plain Event, so it's defined directly; `size` is
// likewise read-only on a real File and is what the refusal test relies on.
const dropFile = async (el: HTMLElement, file: File): Promise<void> => {
    const event = new Event(`drop`, { bubbles: true, cancelable: true });
    Object.defineProperty(event, `dataTransfer`, { value: { files: [file], types: [`Files`] } });
    dropZone(el).dispatchEvent(event);
    await nextTick();
};
const configFile = (xml: string, size?: number): File => {
    const file = new File([xml], `forticlient_config.conf`, { type: `text/xml` });
    if (size !== undefined) {
        Object.defineProperty(file, `size`, { value: size });
    }
    return file;
};

it(`reads a dropped configuration and lists its connections, with nothing to paste into`, async () => {
    page.importForticlient.mockResolvedValue([connection(), connection({ id: `warszawa`, label: `ZTM Warszawa`, port: 10443 })]);
    const el = page.open(`vpn`);

    expect(dropZone(el)).toEqual(expect.any(Object));
    // The paste lane is gone, not just deprioritised: no textarea sits beside the zone as a quiet fallback.
    expect(importBlock(el).querySelector(`textarea`)).toBeNull();

    await dropFile(el, configFile(`<forticlient_configuration/>`));
    await waitFor(() => expect(page.importForticlient).toHaveBeenCalledWith(`<forticlient_configuration/>`));
    await nextTick();

    expect(importBlock(el).textContent).toContain(`safety-hab`);
    expect(importBlock(el).textContent).toContain(`ZTM Warszawa`);
    // Named back, so a list of unfamiliar connections is attributable to the file that produced it.
    expect(importBlock(el).textContent).toContain(`forticlient_config.conf`);
});

it(`refuses a file far too big to be a configuration without reading it into the tab`, async () => {
    const el = page.open(`vpn`);

    await dropFile(el, configFile(`<forticlient_configuration/>`, 900_000_000));

    await waitFor(() => expect(el.textContent).toContain(`far too big to be a FortiClient configuration`));
    expect(page.importForticlient).not.toHaveBeenCalled();
});
