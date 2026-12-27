import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { type VpnLink, VpnProviderSchema } from "@intentic/sandbox-contract/schemas/vpn";
import { osMarkOf } from "@intentic/ui/device-machine";
import { phoneSystem } from "../../../models/capabilities/connections";
import { type CapabilityMark, entryMark } from "../../../models/capabilities/tiles";
import type { ConnectionSources } from "./connectionSources";

// WHAT A CONNECTION IS RECOGNISED BY (2026-12-27): its own operating system, VPN or browser, where the tile it was added
// from only knows "a computer", "a VPN", "a browser". What a mark draws its row does not say again in words: until then a
// computer's row read "Microsoft Windows 11 Home (build 10…", cut off, beside a glyph every computer shared. The whole of
// it (`says`) is one hover away, and what a screen reader hears.

export interface ConnectionMark extends CapabilityMark {
    /** What the mark stands for, in full: "Windows 11 Home (build 26200)", "Brave 159 on Windows". */
    readonly says?: string | undefined;
}

// The glyphs that stand for no one system: a Linux nobody draws, and a machine that has not said what it is.
const GENERIC_GLYPHS: ReadonlySet<string> = new Set([`linux`, `desktop`]);
/** Whether an OS's glyph is that very system's own, so nothing has to name it. */
export const isOwnGlyph = (icon: string): boolean => !GENERIC_GLYPHS.has(icon);

/**
 * A computer's own string for its OS, as its mark, its short name ("NixOS 24.11") and whether the mark is that very
 * system's (`drawn`), or only a kind of it. Undefined until the computer has described itself.
 */
export const hostOs = (os: string | undefined) => {
    if (os === undefined || os.trim() === ``) {
        return undefined;
    }
    const mark = osMarkOf([os]);
    // Windows names its vendor first, which the mark already says.
    const says = os.replace(/^microsoft\s+(?=windows\b)/i, ``);
    return { mark, says, name: says.split(` (`)[0]!.trim(), drawn: isOwnGlyph(mark.icon) };
};

// A browser is its brand's logo, by the name it gives itself ("Brave 159 on Windows"). Edge is absent: its maker's marks
// are in no icon set the app fetches from, so it keeps its tile's glyph and its name in words.
const BROWSER_LOGOS: readonly (readonly [RegExp, string])[] = [
    [/\bbrave\b/i, `brave`],
    [/\bopera\b/i, `opera`],
    [/\bvivaldi\b/i, `vivaldi`],
    [/\bfirefox\b/i, `firefoxbrowser`],
    [/\bchrome\b/i, `googlechrome`],
];
export const browserLogo = (browser: string): string | undefined => BROWSER_LOGOS.find(([name]) => name.test(browser))?.[1];

// The VPNs a tunnel goes through, by the name on the box, and the logo of those that have one to draw.
const VPN_PROVIDERS = {
    wireguard: { name: `WireGuard`, logo: `wireguard` },
    fortinet: { name: `FortiGate SSL-VPN`, logo: `fortinet` },
    ipsec: { name: `IPsec`, logo: undefined },
    tailscale: { name: `Tailscale`, logo: `tailscale` },
} as const satisfies Record<VpnLink["provider"], { readonly name: string; readonly logo: string | undefined }>;

/** A tunnel's provider, by what its card stores: undefined for one written before the card held it. */
export const vpnProvider = (instance: CapabilitySummary) => {
    const provider = VpnProviderSchema.safeParse(instance.config[`provider`]);
    return provider.success ? VPN_PROVIDERS[provider.data] : undefined;
};

/** A connection's mark: what a live source or its config knows it to be, else its tile's own. */
export const connectionMark = (entry: CapabilityCatalogEntry, instance: CapabilitySummary, sources: ConnectionSources): ConnectionMark => {
    const tile = entryMark(entry);
    switch (entry.kind) {
        case `device`: {
            const os = hostOs(sources.host(instance.id)?.facts?.os);
            return os === undefined ? tile : { ...os.mark, says: os.says };
        }
        case `webext`: {
            const browser = sources.browser(instance.id)?.facts?.browser;
            return browser === undefined ? tile : { ...tile, logo: browserLogo(browser) ?? tile.logo, says: browser };
        }
        case `phone`: {
            const facts = sources.phone(instance.id)?.facts;
            return facts === undefined ? tile : { ...tile, says: phoneSystem(facts) };
        }
        case `vpn`: {
            const provider = vpnProvider(instance);
            return provider === undefined ? tile : { ...tile, logo: provider.logo ?? tile.logo, says: provider.name };
        }
        default:
            return tile;
    }
};
