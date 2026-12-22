import type { KeySet } from "@intentic/network-protocol";
import type { HolderView } from "../../wire.js";
import { type Holder, keySetFrom } from "../authors.js";
import { type HoldersRead, readHolders } from "../follow/read.js";
import type { NodeNet } from "../node-net.js";
import type { NodeStore } from "../node-store.js";
import type { RoleStore } from "../roles/role-store.js";
import { type Finder, knownCandidates, mergeCandidates } from "./holders.js";
import { rankForRead } from "./rank.js";

/* ONE AUTHOR READ, as a follower reads it and a registry syncs it: its candidates (its own nodes, its shelters, any extra
   holder, and the registries the guides name, each page checked against its own registry), its key set merged from what
   they serve, the candidates ranked by coverage after spot checks (rank.ts), and its envelopes read from them in that
   order, each filling the gaps the ones before it left (follow/read.ts). What it found is handed back with every holder as
   the views show it: what it held of the author, whether it answered and whether the read took anything from it. */

export interface ReadAuthorDeps {
    readonly node: NodeStore;
    readonly roles: RoleStore;
    readonly net: Pick<NodeNet, `get` | `resolve`>;
    readonly now: () => number;
    // The registries the guides name for an author; left out, none are asked.
    readonly finder?: Finder | undefined;
}

export interface AuthorRead {
    readonly set: KeySet;
    readonly read: HoldersRead;
    readonly holders: readonly HolderView[];
    // What fell short on the way (a guide that did not answer, a page that did not check out).
    readonly problems: readonly string[];
}

export const readAuthor = async (deps: ReadAuthorDeps, author: string, extra: readonly Holder[], signal: AbortSignal): Promise<AuthorRead> => {
    const found = deps.finder === undefined ? { candidates: [], problems: [] } : await deps.finder(author, signal);
    const candidates = mergeCandidates(knownCandidates(deps.node, author, extra), found.candidates);
    if (candidates.length === 0) {
        throw new Error(`no holder of ${author} is known here: follow it by its host or domain, so its own node can be found, or name a guide that knows it`);
    }
    const set = await keySetFrom({ store: deps.node, net: deps.net, now: deps.now }, author, candidates.map((candidate) => candidate.holder), signal);
    if (!set.ok) {
        throw new Error(set.reason);
    }
    const ranked = await rankForRead(deps, author, set.value.state, candidates, signal);
    const read = await readHolders(deps, author, set.value.state, ranked.order, signal, ranked.heads);
    const holders = ranked.views.map((view) => ({ ...view, answered: read.answered.includes(view.url), used: (read.took.get(view.url) ?? 0) > 0 }));
    return { set: set.value, read, holders, problems: found.problems };
};
