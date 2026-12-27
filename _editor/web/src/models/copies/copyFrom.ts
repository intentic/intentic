import type { SandboxSummary } from "@intentic/api-contract";
import { page, type PageLink } from "../../lib/routes/links";
import { orderedSandboxes } from "../home/homeFacts";
import { switchableSandboxes } from "../sandbox/live/roster";

// WHICH SANDBOX TO COPY FROM, and the address that says so: `settings/copy?from=<sandbox>&pick=app:discord`. Every door to
// the copy page (an app's tile, a new tab, a new sandbox's first screen) goes there with what it already knows, so the
// person chooses nothing twice.

/**
 * The sandboxes this one can copy from: ones that have run, with an address, that the reader has full access to, since
 * what they hold goes with them.
 */
export const copySources = (rows: readonly SandboxSummary[], here: string | undefined): readonly SandboxSummary[] =>
    switchableSandboxes(rows).filter((row) => row.id !== here && (row.daemonUrl ?? ``) !== `` && (row.tier === `owner` || row.tier === `maintainer`));

/**
 * The one a new sandbox is offered to be made like: the first the person pinned, else the first of their own in the order
 * they keep them. Never one that is not theirs.
 */
export const usualSource = (
    rows: readonly SandboxSummary[],
    here: string | undefined,
    pinned: readonly string[],
    arranged: readonly string[],
): SandboxSummary | undefined => {
    const own = copySources(rows, here).filter((row) => row.tier === `owner`);
    return pinned.map((id) => own.find((row) => row.id === id)).find((row) => row !== undefined) ?? orderedSandboxes(own, arranged)[0];
};

export interface CopyAsk {
    readonly from?: string | undefined;
    /** Item ids (`app:discord`), or `<kind>:<name>` where the id is not known. */
    readonly pick?: readonly string[] | undefined;
}

// Each written so that a comma in a file's name is not read as the next one, and the ordinary ones stay readable.
const written = (id: string): string => id.replaceAll(`%`, `%25`).replaceAll(`,`, `%2C`);
const readBack = (id: string): string => id.replaceAll(`%2C`, `,`).replaceAll(`%25`, `%`);

/** The copy page of a sandbox, for the caller to place (`here`, `toInside`). */
export const copyPage = ({ from, pick = [] }: CopyAsk = {}): PageLink =>
    page.sandboxSettings(`copy`, { query: { from, pick: pick.length === 0 ? undefined : pick.map(written).join(`,`) } });

const one = (value: unknown): string | undefined => (typeof value === `string` && value !== `` ? value : undefined);

/** What an address asks of the copy page. */
export const copyAsk = (query: Readonly<Record<string, unknown>>): { readonly from: string | undefined; readonly pick: readonly string[] } => ({
    from: one(query[`from`]),
    pick:
        one(query[`pick`])
            ?.split(`,`)
            .filter((id) => id !== ``)
            .map(readBack) ?? [],
});
