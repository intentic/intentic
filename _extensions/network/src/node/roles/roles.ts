import type { DatabaseSync } from "node:sqlite";
import type { IdentityReach } from "@intentic/extension-api";
import { gapsOf, type Json, type Role, type SignedLabel, sizeOf } from "@intentic/network-protocol";
import { z } from "zod";
import type { RolesView, ScopedView } from "../../wire.js";
import { PERSON_KEY } from "../authors.js";
import type { CatalogRoles } from "../catalog.js";
import { createFinder } from "../client/holders.js";
import { createShelterClient } from "../client/shelter-client.js";
import type { ShelterIntake } from "../deliver.js";
import { FollowStore } from "../follow/follow-store.js";
import type { PeerNet } from "../../peers/net.js";
import type { NodeStore } from "../node-store.js";
import type { SelfAuthor } from "../self.js";
import { createGuide } from "./guide.js";
import { createLabels, type Labels } from "./labels.js";
import { createRegistry } from "./registry.js";
import { doorUrlsOf, type RoleSettings } from "./role-settings.js";
import { RoleStore, type Scoped } from "./role-store.js";
import { type Admitted, createShelter, type DoorAnswer, SHELTER_LIMITS } from "./shelter.js";
import { wordsOf } from "../../values.js";

/* THE THREE HOLDER ROLES AND THE CLIENT SIDE, built once beside the node (node.ts): the shelter, the registry and the
   guide, each a setting, off by default, any of them on at once; the labels for what the owner refused; this author's
   shelters (client/shelter-client.ts); and the finder a reader asks the guides with (client/holders.ts). The roles'
   work runs in the poll the "Read Network sources" automation fires, and every five minutes while the backend runs,
   each part gated by its own gap: the shelters' inboxes pulled, the guide's holders read, the registry's authors synced.
   Right before the sandbox sleeps, what the shelters lack is pushed. */

const PASS_EVERY_MS = 5 * 60_000;
const FIRST_PASS_MS = 30_000;
const PASS_DEADLINE_MS = 4 * 60_000;
const SLEEP_PUSH_MAX_MS = 20_000;
const VIEW_ROWS = 100;

export interface RolesDeps {
    readonly db: DatabaseSync;
    readonly node: NodeStore;
    readonly self: SelfAuthor;
    readonly identity: IdentityReach;
    readonly settings: () => Promise<RoleSettings>;
    readonly net: PeerNet;
    readonly now: () => number;
    readonly log: (message: string) => void;
    // The work `guide/announce` asks, in zero bits; the guide's own default when left out.
    readonly announceBits?: number | undefined;
}

// The doors the roles add to the node's (doors.ts).
export interface RoleDoors {
    readonly push: (raw: Json) => Promise<DoorAnswer>;
    readonly inbox: (raw: Json) => Promise<DoorAnswer>;
    readonly guideSearch: (request: Request) => Promise<DoorAnswer>;
    readonly announce: (raw: Json) => Promise<DoorAnswer>;
    readonly labels: (subject: string) => Promise<readonly SignedLabel[]>;
}

const NameSchema = z.object({ name: z.string() });
const nameOf = (node: NodeStore, author: string): string | null => NameSchema.safeParse(node.currentRecord(author, PERSON_KEY)?.record).data?.name ?? null;

// One scoped author as the Roles tab shows it: what is held of it here against the highest counts known, and its gaps.
const scopedView = (node: NodeStore, scoped: Scoped): ScopedView => {
    const heads = node.heads(scoped.author).keys;
    return {
        ...scoped,
        name: nameOf(node, scoped.author),
        held: heads.reduce((sum, head) => sum + sizeOf(head.held), 0),
        known: heads.reduce((sum, head) => sum + head.max, 0),
        gaps: heads.flatMap((head) => {
            const ranges = gapsOf(head.held, head.max);
            return ranges.length === 0 ? [] : [{ key: head.key, ranges }];
        }),
        holders: [...scoped.holders],
    };
};

interface ViewParts {
    readonly node: NodeStore;
    readonly roles: RoleStore;
    readonly labels: Labels;
    readonly admitted: Admitted;
    readonly settings: RoleSettings;
    readonly crawledAt: number | null;
}

const viewOf = async ({ node, roles, labels, admitted, settings, crawledAt }: ViewParts, catalogUrl: string | undefined): Promise<RolesView> => {
    const waiting = roles.waiting();
    const scoped = roles.scoped();
    const counts = roles.guideCounts();
    const synced = scoped.flatMap((each) => each.syncedAt ?? []);
    const view: RolesView = {
        shelter: {
            on: settings.roleShelter,
            authors: [...admitted.authors].slice(0, VIEW_ROWS).map(([author, named]) => ({ author, named, name: nameOf(node, author), held: node.listedCount(author), bytes: roles.heldBytes(author), waiting: waiting.get(author) ?? 0 })),
            unresolved: [...admitted.unresolved],
            limits: { ...SHELTER_LIMITS },
        },
        registry: {
            on: settings.roleRegistry,
            types: wordsOf(settings.registryTypes),
            languages: wordsOf(settings.registryLanguages),
            authors: scoped.slice(0, VIEW_ROWS).map((each) => scopedView(node, each)),
            syncedAt: synced.length === 0 ? null : Math.max(...synced),
        },
        guide: {
            on: settings.roleGuide,
            holders: roles
                .guideHolders()
                .slice(0, VIEW_ROWS)
                .map((each) => ({ url: each.url, holder: each.holder, via: each.via, roles: [...each.roles], authors: roles.authorsAt(each.url), fetchedAt: each.fetchedAt, problem: each.problem })),
            authors: counts.authors,
            pages: counts.pages,
            crawledAt,
        },
        guides: doorUrlsOf(settings.guides),
        refused: (await labels.refusals()).map((refusal) => (refusal.note === undefined ? { subject: refusal.subject, value: refusal.value } : { subject: refusal.subject, value: refusal.value, note: refusal.note })),
    };
    if (catalogUrl !== undefined) {
        view.catalogUrl = catalogUrl;
    }
    return view;
};

export const createRoles = (deps: RolesDeps) => {
    const roles = new RoleStore(deps.db);
    const { node, settings } = deps;
    const labels = createLabels({ ...deps, settings });
    const shelter = createShelter({ ...deps, roles, labels });
    const guide = createGuide({ ...deps, roles });
    const finder = createFinder({ node, roles, net: deps.net, guides: async () => doorUrlsOf((await settings()).guides), ownGuide: (author) => roles.pagesFor({ author }, 20), now: deps.now });
    const sheltered = async (): Promise<string[]> => [...(await shelter.admitted()).authors.keys()];
    const registry = createRegistry({ ...deps, roles, follows: new FollowStore(deps.db), finder, labels, sheltered });
    const client = createShelterClient({ ...deps, roles });
    let crawledAt: number | null = null;
    let timer: NodeJS.Timeout | undefined;
    let passing: Promise<void> | undefined;

    // One pass of every role's work, each part's failure logged and the rest still run. It starts by reading this
    // sandbox's identity again, so a rotation of its s2s key is handed over as soon as a pass sees it (self.ts): the
    // daemon keeps only the latest vouch, and one missed between two passes cannot be followed.
    const pass = async (signal: AbortSignal, pull: boolean): Promise<void> => {
        if (deps.self.author() !== undefined) {
            await deps.self.ensure(true).catch((error: Error) => deps.log(`intentic-network/4: this sandbox's key set did not follow its identity: ${error.message}`));
        }
        if (pull) {
            await client.sync(signal).catch((error: Error) => deps.log(`intentic-network/4: the shelters were not reached: ${error.message}`));
        }
        await guide.crawl(signal).then(
            () => {
                crawledAt = deps.now();
            },
            (error: Error) => deps.log(`intentic-network/4: the guide's pass failed: ${error.message}`),
        );
        await registry.sync(signal).catch((error: Error) => deps.log(`intentic-network/4: the registry's pass failed: ${error.message}`));
    };

    return {
        roles,
        finder,
        client,
        intake: { shelters: shelter.shelters, hold: shelter.hold } satisfies ShelterIntake,
        doors: { push: shelter.push, inbox: shelter.inbox, guideSearch: guide.search, announce: guide.announce, labels: labels.about } satisfies RoleDoors,
        // What the roles add to this sandbox's signed catalog.
        catalogRoles: async (): Promise<CatalogRoles> => {
            const current = await settings();
            const played: Role[] = [...(current.roleShelter ? [`shelter` as const] : []), `registry`, ...(current.roleGuide ? [`guide` as const] : [])];
            return {
                roles: played,
                types: current.roleRegistry ? wordsOf(current.registryTypes) : undefined,
                languages: current.roleRegistry ? wordsOf(current.registryLanguages) : undefined,
                peers: [...(current.roleRegistry ? registry.peers() : []), ...(current.roleGuide ? guide.peers() : [])],
                announceBits: current.roleGuide ? guide.announceBits : undefined,
                sheltered: new Set(await sheltered()),
                refused: new Set((await labels.refusals()).flatMap((refusal) => refusal.author ?? [])),
            };
        },
        // The poll's share: the shelters pushed to and pulled from, the guide's holders read, the registry synced.
        poll: (signal: AbortSignal): Promise<void> => pass(signal, true),
        // Right before the sandbox sleeps: what the shelters lack, pushed within the time left.
        beforeSleep: async (deadline: number): Promise<void> => {
            const left = Math.max(1000, Math.min(deadline - deps.now() - 1000, SLEEP_PUSH_MAX_MS));
            await client.pushAll(AbortSignal.timeout(left)).catch((error: Error) => deps.log(`intentic-network/4: the shelters were not brought up to date before sleep: ${error.message}`));
        },
        start: (): void => {
            const run = (): void => {
                passing ??= pass(AbortSignal.timeout(PASS_DEADLINE_MS), false).finally(() => {
                    passing = undefined;
                });
            };
            timer = setTimeout(() => {
                run();
                // allow(product-polling): the shelters' inboxes, the guides and the registry are other nodes over HTTPS,
                // which push nothing to this one; each part keeps its own gap, and a write is pushed at once (`kick`).
                timer = setInterval(run, PASS_EVERY_MS);
                timer.unref();
            }, FIRST_PASS_MS);
            timer.unref();
        },
        stop: (): void => {
            clearTimeout(timer);
            clearInterval(timer);
        },
        // The Roles tab: what each role is set to and what it holds.
        view: async (catalogUrl: string | undefined): Promise<RolesView> => viewOf({ node, roles, labels, admitted: await shelter.admitted(), settings: await settings(), crawledAt }, catalogUrl),
    };
};
