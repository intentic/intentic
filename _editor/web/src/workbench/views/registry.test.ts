import type { CapabilityFacts, Disposable, IntenticApi, ViewBadge, ViewRegistration } from "@intentic/extension-api";
import * as preview from "@intentic/ext-preview";
import type { PanelSummary } from "@intentic/sandbox-contract/schemas/panels";
import { reactive, toRef } from "vue";

// The reader's tier, switched by the guest tests below; everyone else is read as the owner the app defaults to.
const guestReader = reactive({ isGuest: false, homeOnly: false });
jest.doMock(`../../client/sandbox/useTier`, () => ({
    useTier: () => ({ isGuest: toRef(guestReader, `isGuest`), homeOnly: toRef(guestReader, `homeOnly`) }),
}));
import {
    activationBadge,
    sectionReachable,
    railBands,
    railGroups,
    detectActivations,
    railRank,
    onRail,
    registerView,
    railPolicy,
    provideBuiltinViews,
} from "./registry";
import { coreViews } from "../../core-views/coreViews";

// Registers packaged extensions' detects against the same registry the shell composes, so cross-extension
// rules (claiming, fallback) are exercised for real. `commands`/`viewers` stubs just keep activate() from throwing.
const registerApi = {
    views: { register: (view: ViewRegistration) => registerView(`test`, view) },
    viewers: { register: (): Disposable => ({ dispose: () => {} }) },
    // Accepted and dropped: this file is about the rail, not a broken registry stopping tested views.
    documents: { register: (): Disposable => ({ dispose: () => {} }) },
    commands: { register: (): Disposable => ({ dispose: () => {} }) },
} as unknown as IntenticApi;
// The app's own views join the rail as main.ts hands them in.
provideBuiltinViews(coreViews);
preview.activate(registerApi, { extensionId: `intentic.preview`, subscriptions: [] });

// Two LISTED first-party extensions (installed from the registry, not compiled in), registered here in the shape their
// own repositories declare, since the rail rules below are about what happens when they are present: Acceptance is one
// workspace-rooted tile that badges; Documentation is one tile plus an auxiliary per-repo directory panel.
registerView(`intentic.acceptance`, {
    id: `acceptance`,
    label: `Acceptance`,
    surface: `rail`,
    detect: (repos) =>
        repos.some((repo) => repo.userStories || repo.hasPanel) ? [{ key: `acceptance`, title: `Acceptance`, icon: `list-check` }] : [],
    view: async () => ({}),
});
registerView(`intentic.documentation`, {
    id: `documentation`,
    label: `Documentation`,
    surface: `rail`,
    detect: (repos) => (repos.length > 0 ? [{ key: `documentation`, title: `Documentation`, icon: `question-circle` }] : []),
    view: async () => ({}),
});
registerView(`intentic.documentation`, {
    id: `documentation-repo`,
    label: `Docs`,
    surface: `directory`,
    auxiliary: true,
    detect: (repos) => repos.map((repo) => ({ key: repo.repo, title: `Docs`, repo: repo.repo })),
    view: async () => ({}),
});

// A PanelSummary with everything false; override only the facts a case exercises.
const panel = (over: Partial<PanelSummary> & { repo: string }): PanelSummary => ({
    hasPanel: false,
    installed: true,
    running: false,
    healthy: false,
    servers: [],
    directoryUi: false,
    monorepo: false,
    tests: false,
    userStories: false,
    docs: false,
    ...over,
});

// Whether extension `id` contributed an activation keyed `key`.
const contributes = (id: string, key: string, panels: PanelSummary[]): boolean =>
    detectActivations(panels, []).some(({ extension, activation }) => extension.id === id && activation.key === key);

// Auxiliary views add a surface beside the claiming view without replacing its fallback.
describe(`auxiliary views`, () => {
    const register = (id: string, extra: Partial<ViewRegistration>): Disposable =>
        registerView(`test`, {
            id,
            label: id,
            surface: `directory`,
            detect: (repos) => repos.map((repo) => ({ key: repo.repo, title: repo.repo, repo: repo.repo })),
            view: async () => await Promise.resolve({}),
            ...extra,
        });

    it(`renders for its repo AND leaves a fallback in place`, () => {
        const fallback = register(`stand-in`, { fallback: true });
        const disposable = register(`aux`, { auxiliary: true });
        const panels = [panel({ repo: `site`, hasPanel: true })];
        expect(contributes(`aux`, `site`, panels)).toBe(true);
        expect(contributes(`stand-in`, `site`, panels)).toBe(true);
        disposable.dispose();
        fallback.dispose();
    });

    it(`the same view without the flag claims the repo and suppresses the fallback`, () => {
        const fallback = register(`stand-in`, { fallback: true });
        const disposable = register(`claimer`, {});
        const panels = [panel({ repo: `site`, hasPanel: true })];
        expect(contributes(`claimer`, `site`, panels)).toBe(true);
        expect(contributes(`stand-in`, `site`, panels)).toBe(false);
        disposable.dispose();
        fallback.dispose();
    });
});

// A workspace-rooted rail tile (Acceptance's shape: one tile for the whole workspace, rooted at no repo) is the
// registry's other claiming rule: rooted at no repo means it claims none.
describe(`workspace-rooted tiles`, () => {
    const tiles = (panels: PanelSummary[]) => detectActivations(panels, []).filter(({ extension }) => extension.id === `acceptance`);

    // A fallback view for a repo with stories still stands.
    it(`costs no repo its own surface`, () => {
        const fallback = registerView(`test`, {
            id: `stand-in`,
            label: `Stand-in`,
            surface: `directory`,
            fallback: true,
            detect: (repos) => repos.map((repo) => ({ key: repo.repo, title: repo.repo, repo: repo.repo })),
            view: async () => await Promise.resolve({}),
        });
        const panels = [panel({ repo: `site`, hasPanel: true, userStories: true })];
        expect(tiles(panels)).toHaveLength(1);
        expect(contributes(`stand-in`, `site`, panels)).toBe(true);
        fallback.dispose();
    });
});

// The registry outlives the host modules that write to it, so a dev-server hot reload activates an
// extension a second time against the same registry. Appending there is what put a duplicate of every icon on the rail.
describe(`re-activation`, () => {
    const panels = [panel({ repo: `shop`, monorepo: true })];

    it(`activating an extension again replaces its views instead of stacking duplicates`, () => {
        const before = detectActivations(panels, []);
        preview.activate(registerApi, { extensionId: `intentic.preview`, subscriptions: [] });
        expect(detectActivations(panels, []).map(({ extension }) => extension.id)).toEqual(before.map(({ extension }) => extension.id));
    });

    it(`a superseded registration's disposable cannot evict the live replacement`, () => {
        const view = (): ViewRegistration => ({
            id: `ghost`,
            label: `Ghost`,
            surface: `rail`,
            detect: () => [{ key: `ghost`, title: `Ghost` }],
            view: async () => ({}),
        });
        const stale = registerView(`test`, view());
        const live = registerView(`test`, view());
        stale.dispose();
        expect(detectActivations(panels, []).some(({ extension }) => extension.id === `ghost`)).toBe(true);
        live.dispose();
        expect(detectActivations(panels, []).some(({ extension }) => extension.id === `ghost`)).toBe(false);
    });
});

// The rail's order is a product decision, not an accident of registration order (Acceptance landed between
// Automations and Documentation for no reason). railGroups() declares it; checked here since the rail and mobile menu
// must agree.
describe(`rail order`, () => {
    const railIds = (): string[] =>
        detectActivations([panel({ repo: `demo`, hasPanel: true, userStories: true })], [])
            .filter(({ extension }) => extension.surface === `rail`)
            .map(({ extension }) => extension.id);

    // Keep every compiled-in rail view listed in railGroups().
    it(`ranks every compiled-in rail view, so none falls through to the end unnoticed`, () => {
        const listed = new Set(railGroups().flatMap((group) => group.items.map((item) => item.id)));
        const capabilities: CapabilityFacts[] = [
            { id: `bot`, kind: `cli`, config: { provider: `discord` } },
            { id: `repos`, kind: `cli`, config: { provider: `github` } },
            { id: `production`, kind: `cli`, config: { provider: `komodo` } },
        ];
        const rail = detectActivations([panel({ repo: `demo`, hasPanel: true, userStories: true })], capabilities)
            .filter(({ extension }) => extension.surface === `rail`)
            .map(({ extension }) => extension.id);
        expect(rail.filter((id) => !listed.has(id))).toEqual([]);
    });

    it(`keeps an unlisted view at the end instead of letting it jump the queue`, () => {
        // A third-party extension appends; it can't land between two first-party tiles by registering early.
        const stray = registerView(`test`, {
            id: `stray`,
            label: `Stray`,
            surface: `rail`,
            detect: () => [{ key: `stray`, title: `Stray` }],
            view: async () => ({}),
        });
        const ids = railIds();
        expect(ids.at(-1)).toBe(`stray`);
        stray.dispose();
    });
});

// Which tiles are on the column at all: the rail's scarce resource is tiles, roughly nine fit above a
// 945px viewport. The rule is stated in registry.ts; this is it holding.
describe(`rail tiles`, () => {
    const resting = { pinned: false, active: false };

    it(`keeps a quiet queue off the rail, and tiles it the moment it owes the owner something`, () => {
        // The whole complaint this table answers: Approvals was permanent, carrying a tile for an empty queue all day.
        // Asks, in its place since 2026-12-19, keeps the rule.
        expect(onRail({ id: `asks` }, resting)).toBe(false);
        expect(onRail({ id: `asks`, badge: { count: 3, tooltip: `3 waiting on you` } }, resting)).toBe(true);
    });

    it(`never retires the section the reader is standing in`, () => {
        // Opened from More, a silent section would otherwise have no tile lit while its own view is on screen.
        expect(onRail({ id: `automations` }, { pinned: false, active: true })).toBe(true);
    });

    it(`lets a pin overrule the table for one route without touching the others`, () => {
        expect(onRail({ id: `deployments` }, { pinned: true, active: false })).toBe(true);
        expect(onRail({ id: `deployments` }, resting)).toBe(false);
    });
});

// Two claims a tile can make, and the rule that keeps them apart: what is OWED wears the chip, what is HAPPENING wears
// the turning mark. Both are the same badge, so a view says both at once instead of one evicting the other.
describe(`what a badge says`, () => {
    const badgeOf = (badge: ViewBadge | undefined): ViewBadge | undefined =>
        activationBadge({
            extension: { id: `probe`, label: `Probe`, surface: `rail`, detect: () => [], view: async () => ({}), badge: () => badge },
            activation: { key: `probe`, title: `Probe` },
        });

    it(`drops one with nothing to say, so every surface can go on testing presence alone`, () => {
        expect(badgeOf(undefined)).toBeUndefined();
        expect(badgeOf({ count: 0 })).toBeUndefined();
        expect(badgeOf({ tooltip: `a sentence about nothing` })).toBeUndefined();
    });
});

// A guest's rail is two tiles whichever audience it answered: every other tile opens on a read the daemon refuses it.
describe(`a guest's rail`, () => {
    it(`tiles only the chat and the board, and ranks nothing else`, () => {
        guestReader.isGuest = true;
        try {
            expect(railPolicy(`chat`)).toBe(`always`);
            expect(railPolicy(`agents`)).toBe(`always`);
            expect(railPolicy(`workspace`)).toBe(`signal`);
            expect(railPolicy(`preview`)).toBe(`signal`);
            expect(railRank(`workspace`)).toBe(2);
            expect(railBands([{ id: `chat` }, { id: `agents` }], (tile) => tile.id).map((band) => band.group.id)).toEqual([`work`]);
        } finally {
            guestReader.isGuest = false;
        }
    });

    // A `signal` tile is not a closed door: an extension that badges takes one, and every offRail tile is listed in
    // the More menu besides. Both put sections in front of a guest that answer a press by bouncing it to the chat, which
    // is what the reader reported as icons that do nothing.
    it(`withdraws the sections the fence would bounce, rather than putting them on the rail and refusing the press`, () => {
        guestReader.isGuest = true;
        try {
            expect(sectionReachable(`/chat`)).toBe(true);
            expect(sectionReachable(`/agents`)).toBe(true);
            expect(sectionReachable(`/sandbox/access`)).toBe(true);
            for (const closed of [`/workspace`, `/preview`, `/browsers`, `/sandbox`, `/ext/intentic.approvals`]) {
                expect(sectionReachable(closed), closed).toBe(false);
            }
        } finally {
            guestReader.isGuest = false;
        }
    });

    // A home-only guest has no chat to start and no board: its one conversation lives in the master view, which the rail
    // does not tile, so it is offered no tile and no section beyond the access page every guest has business in.
    it(`tiles nothing for a guest whose only way in is its home conversation`, () => {
        guestReader.isGuest = true;
        guestReader.homeOnly = true;
        try {
            expect(railPolicy(`chat`)).toBe(`signal`);
            expect(railPolicy(`agents`)).toBe(`signal`);
            expect(sectionReachable(`/sandbox/access`)).toBe(true);
            for (const closed of [`/chat`, `/agents`, `/workspace`, `/sandbox`]) {
                expect(sectionReachable(closed), closed).toBe(false);
            }
        } finally {
            guestReader.isGuest = false;
            guestReader.homeOnly = false;
        }
    });
});
