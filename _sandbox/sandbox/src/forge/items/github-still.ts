import type { ForgeItemsResponse } from "@intentic/sandbox-contract/schemas/forge";
import { BoundedMap } from "@intentic/base/held";
import { z } from "zod";
import { cooling } from "../forge-cooldown.js";
import { type FetchFn, githubHeaders } from "../http.js";
import type { ForgeProject } from "../projects.js";
import { CiRefused, throwOn } from "../refusals.js";
import { ITEMS_READ } from "./items-client.js";

/* A REPOSITORY WITH NO PULL REQUEST OPEN IS NOT QUERIED WHILE NOTHING IN IT MOVES (2026-12-22). The Issues & PRs board
   reads every mapped repository every five minutes, and the query it reads with names no version to ask about and spends
   some six points of the 5,000 an hour that the agents' own `gh` draws on too. GitHub's REST list of a repository's open
   issues does name one (an ETag), answers 304 and nothing else while it stands, uncounted, and lists every open pull
   request among them: so while it stands, no issue changed and no pull request was opened. A pull request's checks and
   mergeability move without its row there moving, so a repository with one open is queried every time, as before.

   What is answered is always what the query made of the repository. It is kept only beside a list asked for BEFORE that
   query ran and naming the same issues at the same moments, so a change between the two, or a query answered from a
   copy of GitHub that had not heard of one yet, is never kept as what the list stood for. */

// More repositories than a workspace maps, each holding at most this much issue text.
const REPOSITORIES_KEPT = 50;
const TEXT_KEPT = 250_000;

interface Still {
    // The list's name and what the query made of the repository then; absent until a list and a query agree.
    readonly held?: { readonly etag: string; readonly listed: ForgeItemsResponse };
    // The repository has no such list to ask for (its issues are switched off), so it is not asked again.
    readonly listless?: true;
}

const byTransport = new WeakMap<FetchFn, BoundedMap<string, Still>>();

const RowsSchema = z.array(z.object({ number: z.number(), updated_at: z.string() }));

type Asked = "same" | "listless" | "unknown" | { readonly etag: string; readonly rows: z.infer<typeof RowsSchema> };

const askList = async (fetchFn: FetchFn, project: ForgeProject, etag: string | undefined): Promise<Asked> => {
    const headers = githubHeaders(project.account.token);
    const url = `${project.account.apiBase}/repos/${project.project}/issues?state=open&sort=updated&direction=desc&per_page=${ITEMS_READ}`;
    try {
        return await cooling(fetchFn)(project.account, async () => {
            const response = await fetchFn(url, { headers: etag === undefined ? headers : { ...headers, "If-None-Match": etag } });
            if (response.status === 304) {
                return "same";
            }
            const named = (await throwOn(response, "GitHub's open issues")).headers.get("etag");
            return named === null ? "unknown" : { etag: named, rows: RowsSchema.parse(await response.json()) };
        });
    } catch (error) {
        // allow(silent-catch): the list only spares the query; the query, asked next, answers or says what is wrong.
        return error instanceof CiRefused && (error.status === 404 || error.status === 410) ? "listless" : "unknown";
    }
};

const agree = (rows: z.infer<typeof RowsSchema>, listed: ForgeItemsResponse): boolean => {
    const moved = new Map(listed.issues.map((issue) => [issue.number, issue.updatedAt]));
    return rows.length === moved.size && rows.every((row) => moved.get(row.number) === Date.parse(row.updated_at));
};

// Whether the repository may be asked about by its list next time: no pull request in it, and every open issue read.
const listable = (listed: ForgeItemsResponse): boolean =>
    listed.pulls.length === 0 && !listed.truncated && listed.issues.reduce((sum, issue) => sum + issue.body.length, 0) <= TEXT_KEPT;

/** `query()`'s answer, or the last one where GitHub says nothing in the repository moved since. */
export const whileStill = async (fetchFn: FetchFn, project: ForgeProject, query: () => Promise<ForgeItemsResponse>): Promise<ForgeItemsResponse> => {
    const kept = byTransport.get(fetchFn) ?? new BoundedMap<string, Still>(REPOSITORIES_KEPT);
    byTransport.set(fetchFn, kept);
    const key = `${project.account.apiBase}\n${project.account.token}\n${project.project}`;
    const still = kept.get(key);
    const asked = still === undefined || still.listless === true ? "unknown" : await askList(fetchFn, project, still.held?.etag);
    if (asked === "same" && still?.held !== undefined) {
        // Written again so the bound drops the repository nobody asks about any more, not this one.
        kept.set(key, still);
        return still.held.listed;
    }
    const listed = await query();
    if (!listable(listed)) {
        kept.delete(key);
    } else if (asked === "listless" || still?.listless === true) {
        kept.set(key, { listless: true });
    } else {
        kept.set(key, typeof asked === "object" && agree(asked.rows, listed) ? { held: { etag: asked.etag, listed } } : {});
    }
    return listed;
};
