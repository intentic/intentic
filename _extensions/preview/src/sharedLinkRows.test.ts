import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "./i18n.js";
import { manifest } from "./manifest.js";
import { accessWords, badgeOf, changeable, copyable, expiryWords, listShown, noteOf, viewWords } from "./sharedLinkRows";
import type { ShareLink, ShareLinksList } from "./useShareLinks";

// The rows' words are asserted on, so the catalog is registered the way the host does before `activate`.
await registerExtensionMessages(extensionIdOf(manifest), messages);

const NOW = Date.UTC(2026, 11, 14, 12);
const HOUR = 3_600_000;

const link = (patch: Partial<ShareLink> = {}): ShareLink => ({
    id: `k3x9`,
    title: `Offer`,
    source: { kind: `file`, path: `offer.pdf` },
    access: { kind: `link` },
    url: `https://share.example/s/k3x9#k=abc`,
    state: `live`,
    createdAt: NOW - 48 * HOUR,
    updatedAt: NOW - 48 * HOUR,
    expiresAt: NOW + 30 * 24 * HOUR,
    notify: false,
    bytes: 1000,
    files: 1,
    views: 0,
    lastViewedAt: null,
    viewers: [],
    ...patch,
});

const list = (patch: Partial<ShareLinksList> = {}): ShareLinksList => ({ available: true, links: [], ...patch });

describe(`a shared link's row`, () => {
    it(`says who can open it, naming the first person invited`, () => {
        expect(accessWords(link())).toBe(`Anyone with the link`);
        expect(accessWords(link({ access: { kind: `password` } }))).toBe(`Link and password`);
        expect(accessWords(link({ access: { kind: `invite`, emails: [`maria@example.com`] } }))).toBe(`maria@example.com`);
        expect(accessWords(link({ access: { kind: `invite`, emails: [`maria@example.com`, `jan@example.com`, `ola@example.com`] } }))).toBe(
            `maria@example.com and 2 more`,
        );
    });

    it(`says until when, never, or that it is over`, () => {
        expect(expiryWords(link(), NOW)).toMatch(/^Until /u);
        expect(expiryWords(link({ expiresAt: null }), NOW)).toBe(`Never expires`);
        expect(expiryWords(link({ expiresAt: NOW - HOUR }), NOW)).toMatch(/^Expired /u);
        expect(expiryWords(link({ state: `expired` }), NOW)).toMatch(/^Expired /u);
    });

    it(`says whether anyone opened it, and how often`, () => {
        expect(viewWords(link(), NOW)).toBe(`Not opened yet`);
        expect(viewWords(link({ views: 1, lastViewedAt: NOW - 2 * HOUR }), NOW)).toMatch(/^Opened once, /u);
        expect(viewWords(link({ views: 4, lastViewedAt: NOW - 2 * HOUR }), NOW)).toMatch(/^Opened 4 times, last /u);
    });

    it(`wears a badge only for a state that asks something of the reader`, () => {
        expect(badgeOf(link())).toBeUndefined();
        expect(badgeOf(link({ state: `pending` }))?.variant).toBe(`info`);
        expect(badgeOf(link({ state: `expired` }))?.variant).toBe(`neutral`);
        expect(badgeOf(link({ state: `held` }))).toEqual({ variant: `warning`, label: `Held after a report` });
        expect(badgeOf(link({ state: `failed`, error: `Too large` }))?.variant).toBe(`danger`);
    });

    it(`keeps a held link from Update and Change access, and an expired one from Copy`, () => {
        expect(changeable(link({ state: `held` }))).toBe(false);
        expect(changeable(link({ state: `failed` }))).toBe(true);
        expect(copyable(link({ state: `expired` }))).toBe(false);
        expect(copyable(link({ state: `pending` }))).toBe(true);
    });
});

describe(`the list as a whole`, () => {
    it(`says nothing while links can be made`, () => {
        expect(noteOf(list())).toBeUndefined();
        expect(listShown(list())).toBe(true);
    });

    it(`says why none can be made, as a warning only when it is a matter of waiting`, () => {
        expect(noteOf(list({ available: false, unavailable: `unreachable` }))?.tone).toBe(`warning`);
        expect(noteOf(list({ available: false, unavailable: `not-offered` }))?.tone).toBe(`default`);
        expect(noteOf(list({ available: false, unavailable: `no-platform` }))?.text).toMatch(/isn't connected to Intentic/u);
    });

    it(`stays away on a sandbox that has no platform and no links, and shows links it has whatever the platform says`, () => {
        expect(listShown(list({ available: false, unavailable: `no-platform` }))).toBe(false);
        expect(listShown(list({ available: false, unavailable: `unreachable` }))).toBe(true);
        expect(listShown(list({ available: false, unavailable: `no-platform`, links: [link()] }))).toBe(true);
    });
});
