import type { IdentityReach } from "@intentic/extension-api";
import { buildCatalogPage, CATALOG_PAGE_MAX, type CatalogEntry, type CatalogPage, DOOR_MOUNT, type Role, type SignedCatalogPage, CATALOG_PEERS_MAX } from "@intentic/network-protocol";
import type { NodeStore } from "./node-store.js";
import { deviceSigner, type SelfAuthor } from "./self.js";

/* THIS NODE'S SIGNED CATALOG (`GET v3/catalog`): what it holds, page by page, each page signed by this sandbox's device
   key as the holder. The node's own author comes first, then every author it holds envelopes of (followed, or
   delivered here), each with its heads and the types and languages it holds of it, so a reader sees the gaps before it
   asks. It says `registry` always (it serves the read doors and the index over what it keeps), and `shelter` and `guide`
   when those roles are on (roles/roles.ts says what each page carries then: the authors it shelters marked `shelter`, the
   registry's types and languages, the holders it reads from or a guide's best as `peers`, the work `guide/announce`
   asks). An author the owner refused is listed on no page. A page names the proof of work its `deliver` door asks for.
   Pages are kept and signed again only once what the node holds or the roles changed, and never more than twice a minute
   each, so a door anyone can hit costs at most that many signatures. */

const KEPT_MS = 10 * 60_000;
const RESIGN_GAP_MS = 30_000;

// What the roles this sandbox plays add to its catalog (roles/roles.ts); left out, it is a registry and nothing more.
export interface CatalogRoles {
    readonly roles: readonly Role[];
    readonly types?: readonly string[] | undefined;
    readonly languages?: readonly string[] | undefined;
    readonly peers?: readonly string[] | undefined;
    readonly announceBits?: number | undefined;
    readonly sheltered: ReadonlySet<string>;
    readonly refused: ReadonlySet<string>;
}

const PLAIN: CatalogRoles = { roles: [`registry`], sheltered: new Set(), refused: new Set() };

export interface CatalogDeps {
    readonly store: NodeStore;
    readonly roles?: (() => Promise<CatalogRoles>) | undefined;
    readonly self: SelfAuthor;
    readonly identity: IdentityReach;
    readonly now: () => number;
    // The work `deliver` asks for, in zero bits.
    readonly deliverBits: number;
}

interface Kept {
    readonly page: SignedCatalogPage;
    readonly version: string;
    readonly at: number;
}

const entryOf = (store: NodeStore, author: string, sheltered: boolean): CatalogEntry => {
    const entry: CatalogEntry = { author, keys: store.heads(author).keys };
    const types = store.currentTypes(author).slice(0, 64);
    const languages = store.currentLanguages(author);
    if (types.length > 0) {
        entry.types = types;
    }
    if (languages.length > 0) {
        entry.languages = languages;
    }
    if (sheltered) {
        entry.shelter = true;
    }
    return entry;
};

// The page-wide fields the roles add.
const rolesOf = (roles: CatalogRoles, deliverBits: number): Pick<CatalogPage, `roles` | `pow` | `types` | `languages` | `peers`> => {
    const page: Pick<CatalogPage, `roles` | `pow` | `types` | `languages` | `peers`> = {
        roles: [...roles.roles],
        pow: roles.announceBits === undefined ? { deliver: deliverBits } : { deliver: deliverBits, announce: roles.announceBits },
    };
    if (roles.types !== undefined && roles.types.length > 0) {
        page.types = roles.types.slice(0, 64);
    }
    if (roles.languages !== undefined && roles.languages.length > 0) {
        page.languages = roles.languages.slice(0, 32);
    }
    if (roles.peers !== undefined && roles.peers.length > 0) {
        page.peers = [...new Set(roles.peers)].slice(0, CATALOG_PEERS_MAX);
    }
    return page;
};

export const createCatalog = (deps: CatalogDeps) => {
    const kept = new Map<number, Kept>();

    const listedOf = async (author: string): Promise<{ readonly authors: string[]; readonly roles: CatalogRoles }> => {
        const roles = (await deps.roles?.()) ?? PLAIN;
        return { authors: deps.store.authors(author).filter((each) => !roles.refused.has(each)), roles };
    };

    const sign = async (offset: number, authors: readonly string[], roles: CatalogRoles): Promise<SignedCatalogPage> => {
        const self = await deps.self.ensure();
        const listed = authors.slice(offset, offset + CATALOG_PAGE_MAX);
        const catalog: CatalogPage = {
            v: 3,
            holder: self.author,
            signer: self.signer,
            url: `https://${self.document.host}${DOOR_MOUNT}`,
            ...rolesOf(roles, deps.deliverBits),
            at: new Date(deps.now()).toISOString(),
            authors: listed.map((author) => entryOf(deps.store, author, roles.sheltered.has(author))),
        };
        if (offset > 0) {
            catalog.page = String(offset);
        }
        if (offset + CATALOG_PAGE_MAX < authors.length) {
            catalog.next = String(offset + CATALOG_PAGE_MAX);
        }
        return buildCatalogPage(catalog, deviceSigner(deps.identity, self.signer));
    };

    return {
        deliverBits: deps.deliverBits,
        // The page at a cursor, or the one listing `author`; undefined for a cursor past the end.
        page: async (cursor: string | undefined, author: string | undefined): Promise<SignedCatalogPage | undefined> => {
            const self = await deps.self.ensure();
            const { authors, roles } = await listedOf(self.author);
            const at = author === undefined ? Number(cursor ?? `0`) : authors.indexOf(author);
            if (!Number.isInteger(at) || at < 0 || (at > 0 && at >= authors.length)) {
                return undefined;
            }
            const offset = at - (at % CATALOG_PAGE_MAX);
            const version = `${deps.store.version()} ${JSON.stringify({ ...roles, sheltered: [...roles.sheltered], refused: [...roles.refused] })}`;
            const now = deps.now();
            const found = kept.get(offset);
            const fresh = found !== undefined && found.page.catalog.signer === self.signer && now - found.at < KEPT_MS && (found.version === version || now - found.at < RESIGN_GAP_MS);
            if (fresh) {
                return found.page;
            }
            const page = await sign(offset, authors, roles);
            kept.set(offset, { page, version, at: now });
            return page;
        },
    };
};

export type Catalog = ReturnType<typeof createCatalog>;
