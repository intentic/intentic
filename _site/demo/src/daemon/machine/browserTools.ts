import type { BrowserPermission, PermissionSetting } from "@intentic/sandbox-contract/schemas/browser-tools";
import type { BrowserSession } from "@intentic/sandbox-contract/schemas/terminal";
import { refuse } from "@intentic/contract-serve";
import { json } from "../../transport";
import { listeners } from "../board/roster";
import type { Doors } from "../doors";

// What the visitor's own window does besides its pages (the daemon's browser/uploads, permissions, devtools),
// answered from a record this page load keeps: a file chooser on any page whose address asks for an upload, a location
// ask on a maps page, and each site's permissions as the visitor sets them.
// Nothing is fetched or stored anywhere; what it downloads is in the sandbox's list (sends/sends.handler.ts).

const answered = new Set<string>();
const sites = new Map<string, Map<BrowserPermission, PermissionSetting>>();

const push = (): void => {
    for (const listener of listeners) {
        listener({ kind: `runtimeChanged`, domains: [`browsers`] });
    }
};

// A web page's site; a blank tab (about:blank, whose origin reads `null`) has none.
const originOf = (url: string | undefined): string | undefined =>
    url !== undefined && URL.canParse(url) && new URL(url).protocol.startsWith(`http`) ? new URL(url).origin : undefined;

/** The visitor's window with what it holds besides its pages: what its page in front asks. */
export const withBrowserTools = (session: BrowserSession): BrowserSession => {
    const front = session.pages.find((page) => page.active);
    const origin = originOf(front?.url);
    const chooser = front !== undefined && /upload/u.test(front.url) && !answered.has(`chooser:${front.id}`);
    const locating = front !== undefined && origin !== undefined && new URL(origin).host.startsWith(`maps.`) && sites.get(origin)?.get(`geolocation`) === undefined;
    return {
        ...session,
        fileChooser: chooser ? { id: `chooser:${front.id}`, pageId: front.id, multiple: true, accept: [`.pdf`, `image/*`] } : undefined,
        permissionAsk: locating ? { id: `ask:${front.id}`, pageId: front.id, origin, permission: `geolocation` } : undefined,
    };
};

const settingOf = (origin: string, permission: BrowserPermission): PermissionSetting => sites.get(origin)?.get(permission) ?? `ask`;
const setSetting = (origin: string, permission: BrowserPermission, setting: PermissionSetting): void => {
    const site = sites.get(origin) ?? new Map<BrowserPermission, PermissionSetting>();
    site.set(permission, setting);
    sites.set(origin, site);
};

// The visitor's site permissions as they set them; a first look at the shop's own site shows one already allowed.
setSetting(`https://acme-shop.test`, `notifications`, `allow`);

export const browserDoors = {
    answerFileChooser: ({ chooser }) => {
        answered.add(chooser);
        push();
        return { ok: true };
    },
    dropFiles: () => ({ ok: true }),
    answerPermission: ({ ask, setting }) => {
        const pageOrigin = `https://maps.acme-shop.test`;
        answered.add(ask);
        setSetting(pageOrigin, `geolocation`, setting);
        push();
        return { ok: true };
    },
    site: ({ origin }) => ({
        origin,
        permissions: ([`notifications`, `geolocation`, `clipboard-read`, `camera`, `microphone`] as const).map((permission) => ({ permission, setting: settingOf(origin, permission) })),
        location: false,
    }),
    setSitePermission: ({ origin, permission, setting }) => {
        setSetting(origin, permission, setting);
        push();
        return { ok: true };
    },
    clearSiteData: () => ({ ok: true }),
    printPage: ({ pageId }) => ({
        id: `dl-print-${pageId}`,
        name: `Printed page.pdf`,
        url: `https://acme-shop.test/`,
        state: `done`,
        receivedBytes: 96_000,
        totalBytes: 96_000,
        startedAt: Date.now(),
        finishedAt: Date.now(),
    }),
    viewSource: () => ({}),
    // No Chromium here to inspect: the frame opens on the demo's own page saying so.
    devtools: () => refuse(`The demo has no browser to inspect: DevTools opens on a real sandbox.`, 403),
} satisfies Doors<`browser`>;

// The raw half: an upload is taken whole and dropped.
export const browserRaw = {
    "POST /browser/uploads": () => json({ ok: true }),
};
