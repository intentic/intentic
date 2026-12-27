// What a connection's row draws in place of words: its own system, browser or VPN, never the words cut short beside it.
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import type { WebExtSummary } from "@intentic/sandbox-contract/schemas/webext";
import { connectionMark } from "./connectionMarks";
import type { ConnectionSources } from "./connectionSources";
import { rowFactsOf } from "./rowFacts";

const entry = (id: string, kind: CapabilityCatalogEntry[`kind`], over: Partial<CapabilityCatalogEntry> = {}): CapabilityCatalogEntry => ({
    id,
    kind,
    name: id,
    category: `devices`,
    description: ``,
    fields: [],
    ...over,
});
const instance = (id: string, kind: CapabilitySummary[`kind`], config: Record<string, string> = {}): CapabilitySummary => ({
    id,
    kind,
    status: { state: `active` },
    config,
    secrets: [],
});
const NONE: ConnectionSources = { host: () => undefined, browser: () => undefined, phone: () => undefined, vpn: [], netdisk: [], devices: [] };
const running = (os: string): ConnectionSources => ({ ...NONE, host: () => ({ facts: { os } }) as HostSummary });
const browsing = (browser: string): ConnectionSources => ({ ...NONE, browser: () => ({ facts: { browser, grants: [`a.dev`, `b.dev`] } }) as unknown as WebExtSummary });

const PC = instance(`rog`, `device`, { platform: `windows` });

it(`draws a computer's operating system and leaves its words to the hover`, () => {
    const windows = running(`Microsoft Windows 11 Home (build 26200)`);
    expect(connectionMark(entry(`windows`, `device`), PC, windows)).toMatchObject({ icon: `windows`, says: `Windows 11 Home (build 26200)` });
    expect(rowFactsOf(`device`, PC, windows)).toBe(``);

    const fedora = running(`Fedora Linux 40 (Workstation Edition)`);
    expect(connectionMark(entry(`linux`, `device`), PC, fedora).icon).toBe(`fedora`);
    expect(rowFactsOf(`device`, PC, fedora)).toBe(``);
});

it(`names in words the Linux no glyph is drawn for`, () => {
    const nix = running(`NixOS 24.11 (Vicuna)`);
    expect(rowFactsOf(`device`, PC, nix)).toBe(`NixOS 24.11`);
});

it(`draws its tile's own system before a computer has said what it runs`, () => {
    expect(connectionMark(entry(`windows`, `device`), PC, NONE).icon).toBe(`windows`);
    expect(connectionMark(entry(`linux`, `device`), PC, NONE).icon).toBe(`linux`);
});

it(`draws the browser that answered, and names the one it has no logo for`, () => {
    const own = instance(`mine`, `webext`);
    const chrome = entry(`chrome`, `webext`, { logo: `googlechrome` });
    expect(connectionMark(chrome, own, browsing(`Brave 159 on Windows`)).logo).toBe(`brave`);
    expect(rowFactsOf(`webext`, own, browsing(`Brave 159 on Windows`))).toBe(`2 sites allowed`);
    expect(rowFactsOf(`webext`, own, browsing(`Edge 159 on Windows`))).toContain(`Edge 159 on Windows`);
});

it(`draws a tunnel's provider, or the tile's glyph for one with no logo`, () => {
    const vpn = entry(`vpn`, `vpn`, { icon: `vpn` });
    expect(connectionMark(vpn, instance(`office`, `vpn`, { provider: `fortinet` }), NONE)).toMatchObject({ logo: `fortinet`, says: `FortiGate SSL-VPN` });
    expect(connectionMark(vpn, instance(`old`, `vpn`, { provider: `ipsec` }), NONE)).toMatchObject({ logo: undefined, icon: `vpn`, says: `IPsec` });
});
