import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { opt } from "../opt.js";
import { capLines } from "./diagnostics-shape.js";
import { MAX_ANSWER_CHARS, reachText, type Window, windowText } from "./diagnostics-render.js";
import { logPaths, LOG_BUDGET_BYTES } from "./diagnostics.js";
import { REFRESH_LANE } from "../privacy/gateway/cache-watch.js";
import { PROMPT_CACHE_FILE } from "./log-files.js";
import { parseRecord, type ScanCoverage, scanNewestFirst } from "./log-read.js";

/* WHERE AND WHY A CONVERSATION'S PROMPT CACHE BROKE (historyRoot/logs/prompt-cache.jsonl).

   One line per Messages request the privacy gateway forwarded (privacy/gateway/cache-breaks.ts reads it): its stream's
   lane and model, whether it extended an earlier request, found that prefix expired, or changed something inside it (and
   which block), and what its answer was charged for the cache. Places and counts only, never content. `diagnostics
   cache` reads them back per conversation: requests by class, and the mutation sites that cost the most cache writes. It
   sees only what passes the gateway, which is a runtime's traffic while the privacy shield masks or watches. */

const SiteSchema = z.object({
    kind: z.enum(["tools", "system", "settings", "message"]),
    index: z.number().optional(),
    role: z.string().optional(),
    types: z.array(z.string()).readonly().optional(),
});

const PromptCacheLineSchema = z.object({
    // First, so the log reader takes the stamp without parsing the line (log-read.ts).
    at: z.number(),
    conversationId: z.string().optional(),
    lane: z.string(),
    model: z.string(),
    class: z.enum(["new", "extends", "expired", "mutated"]),
    blocks: z.number(),
    shared: z.number(),
    gapMs: z.number().optional(),
    ttlMs: z.number().optional(),
    site: SiteSchema.optional(),
    dropped: z.number().optional(),
    tools: z.object({ before: z.number(), after: z.number() }).optional(),
    status: z.number(),
    read: z.number().optional(),
    written: z.number().optional(),
    input: z.number().optional(),
});
export type PromptCacheLine = z.infer<typeof PromptCacheLineSchema>;

/** Appends one request's line to the file in `logsDir` (historyRoot/logs). */
export const recordPromptCache = async (logsDir: string, line: PromptCacheLine): Promise<void> => {
    if (logsDir === "") {
        return;
    }
    await mkdir(logsDir, { recursive: true });
    await appendFile(join(logsDir, PROMPT_CACHE_FILE), `${JSON.stringify(line)}\n`);
};

const thousands = (n: number): string => n.toLocaleString("en-US");

const typesText = (types: readonly string[] | undefined): string => (types === undefined || types.length === 0 ? "" : ` (${types.join(", ")})`);

/** Where a mutated request first differed, worded the same for every request that broke there, so they group. */
const siteLabel = (line: Pick<PromptCacheLine, "site" | "dropped" | "tools">): string => {
    const { site, dropped = 0 } = line;
    if (site === undefined) {
        return `cut short: the earlier request's last ${dropped} block${dropped === 1 ? "" : "s"} left off`;
    }
    switch (site.kind) {
        case "tools":
            return line.tools === undefined || line.tools.before === line.tools.after
                ? "tools: a definition changed"
                : `tools: ${line.tools.before} → ${line.tools.after} tools`;
        case "system":
            return `system block ${site.index ?? "?"}`;
        case "settings":
            return "tool_choice or thinking";
        case "message":
            return `message, ${site.role ?? "?"}${typesText(site.types)}, ${dropped} block${dropped === 1 ? "" : "s"} from the earlier request's end`;
    }
};

interface Tally {
    readonly byClass: Map<PromptCacheLine["class"], number>;
    readonly byLane: Map<string, number>;
    readonly sites: Map<string, { count: number; written: number }>;
    requests: number;
    read: number;
    written: number;
    wasted: number;
}

const emptyTally = (): Tally => ({ byClass: new Map(), byLane: new Map(), sites: new Map(), requests: 0, read: 0, written: 0, wasted: 0 });

const bump = <K>(map: Map<K, number>, key: K): void => {
    map.set(key, (map.get(key) ?? 0) + 1);
};

const add = (tally: Tally, line: PromptCacheLine): void => {
    tally.requests += 1;
    tally.read += line.read ?? 0;
    tally.written += line.written ?? 0;
    bump(tally.byClass, line.class);
    bump(tally.byLane, line.lane);
    if (line.class !== "mutated") {
        return;
    }
    tally.wasted += line.written ?? 0;
    const label = siteLabel(line);
    const site = tally.sites.get(label) ?? { count: 0, written: 0 };
    site.count += 1;
    site.written += line.written ?? 0;
    tally.sites.set(label, site);
};

const CLASSES = ["extends", "expired", "mutated", "new"] as const;
const SITES_SHOWN = 5;

const tallyRows = (name: string, tally: Tally): string[] => {
    const classes = CLASSES.map((kind) => `${kind} ${tally.byClass.get(kind) ?? 0}`).join(", ");
    const lanes = [...tally.byLane].toSorted((a, b) => b[1] - a[1]).map(([lane, count]) => `${lane} ${count}`).join(", ");
    const sites = [...tally.sites].toSorted((a, b) => b[1].written - a[1].written || b[1].count - a[1].count).slice(0, SITES_SHOWN);
    return [
        `${name}: ${tally.requests} requests: ${classes}; cache read ${thousands(tally.read)}, written ${thousands(tally.written)} ` +
            `(${thousands(tally.wasted)} after a mutation); by lane ${lanes}`,
        ...sites.map(([label, site]) => `  ${label}: ${site.count}×, ${thousands(site.written)} written`),
    ];
};

const mutationRow = (line: PromptCacheLine): string =>
    `${new Date(line.at).toISOString()}  ${line.lane}  ${line.model}  ${siteLabel(line)}` +
    `${line.site?.kind === "message" ? ` (message ${line.site.index ?? "?"})` : ""}; ${line.shared} of ${line.blocks} blocks kept, ` +
    `${line.gapMs === undefined ? "" : `${Math.round(line.gapMs / 1000)}s after, `}${thousands(line.written ?? 0)} written`;

const LEGEND =
    "extends: an earlier request of its stream is a prefix of it, inside that prefix's lifetime. expired: the prefix is intact " +
    "but outlived its lifetime. mutated: something inside the prefix changed, named by the first block that differs. new: " +
    "nothing earlier in its stream shares its opening (a stream's first request, or a side request). A stream is one " +
    "conversation's harness session, lane and model.";

interface CacheQuery {
    readonly window: Window;
    readonly conversationId?: string | undefined;
    readonly limit?: number | undefined;
}

const readLines = async (historyRoot: string, query: CacheQuery): Promise<{ readonly lines: PromptCacheLine[]; readonly coverage: ScanCoverage }> => {
    const lines: PromptCacheLine[] = [];
    const coverage = await scanNewestFirst(await logPaths(historyRoot, PROMPT_CACHE_FILE), { sinceMs: query.window.sinceMs, budgetBytes: LOG_BUDGET_BYTES }, (raw) => {
        const parsed = PromptCacheLineSchema.safeParse(parseRecord(raw));
        if (parsed.success && (query.conversationId === undefined || parsed.data.conversationId === query.conversationId)) {
            lines.push(parsed.data);
        }
    });
    return { lines, coverage };
};

/** What a stretch of a conversation's requests was charged, off this log: no output tokens, which it does not keep. */
export interface RequestSpend {
    /** The model its newest main-loop request named; undefined when only side requests answered. */
    readonly model: string | undefined;
    readonly requests: number;
    readonly input: number;
    readonly read: number;
    readonly written: number;
}

/** The answered requests of one conversation between two moments, summed; undefined when the log holds none of them. A
 *  cache refresh the gateway sent is left out, being on the ledger as its own row. */
export const requestSpend = async (
    historyRoot: string,
    { conversationId, from, until }: { readonly conversationId: string; readonly from: number; readonly until: number },
): Promise<RequestSpend | undefined> => {
    let spend: RequestSpend | undefined;
    // Only the conversation's own lines are parsed: a night's log is some 4 MB, nearly all of it other conversations'.
    const named = `"conversationId":${JSON.stringify(conversationId)}`;
    await scanNewestFirst(await logPaths(historyRoot, PROMPT_CACHE_FILE), { sinceMs: from, budgetBytes: LOG_BUDGET_BYTES }, (raw, at) => {
        if (at === undefined || at > until || !raw.includes(named)) {
            return;
        }
        const { data: line } = PromptCacheLineSchema.safeParse(parseRecord(raw));
        if (line === undefined || line.status !== 200 || line.lane === REFRESH_LANE) {
            return;
        }
        spend = {
            model: spend?.model ?? (line.lane === "main" ? line.model : undefined),
            requests: (spend?.requests ?? 0) + 1,
            input: (spend?.input ?? 0) + (line.input ?? 0),
            read: (spend?.read ?? 0) + (line.read ?? 0),
            written: (spend?.written ?? 0) + (line.written ?? 0),
        };
    });
    return spend;
};

const DEFAULT_ROWS = 20;

/** The `cache` diagnostics answer: each conversation's requests by class and its costliest mutation sites; for one named
 *  conversation, its newest mutations one by one too. */
export const promptCacheAnswer = async (historyRoot: string, query: CacheQuery): Promise<string> => {
    const { lines, coverage } = await readLines(historyRoot, query);
    const reach = reachText(coverage, query.window, PROMPT_CACHE_FILE);
    const scope = query.conversationId === undefined ? "" : ` in ${query.conversationId}`;
    if (lines.length === 0) {
        return [
            `No model requests recorded ${windowText(query.window)}${scope}. Only requests the privacy gateway forwards are read, ` +
                "which is a runtime's traffic while the privacy shield masks or watches.",
            reach,
        ].join("\n");
    }
    const tallies = new Map<string, Tally>();
    for (const line of lines) {
        const key = line.conversationId ?? "(no conversation)";
        const tally = tallies.get(key) ?? emptyTally();
        add(tally, line);
        tallies.set(key, tally);
    }
    const limit = query.limit ?? DEFAULT_ROWS;
    const ranked = [...tallies].toSorted((a, b) => b[1].wasted - a[1].wasted || b[1].requests - a[1].requests).slice(0, limit);
    const mutations = query.conversationId === undefined ? [] : lines.filter((line) => line.class === "mutated").slice(0, limit);
    const head = [`${lines.length} model requests ${windowText(query.window)}${scope}, in ${tallies.size} conversation${tallies.size === 1 ? "" : "s"}.`, reach, LEGEND, ""];
    const rows = [
        ...ranked.flatMap(([name, tally]) => tallyRows(name, tally)),
        ...(mutations.length === 0 ? [] : ["", `Newest ${mutations.length} mutations:`, ...mutations.map(mutationRow)]),
    ];
    const { kept, dropped } = capLines(rows, MAX_ANSWER_CHARS - head.join("\n").length);
    return [...head, ...kept, ...(dropped > 0 ? [`… ${dropped} more lines not shown. Name a conversation or narrow the window.`] : [])].join("\n");
};

/** A gateway reading as the line it is kept as. */
export const promptCacheLineOf = (entry: {
    readonly at: number;
    readonly conversationId?: string | undefined;
    readonly reading: Omit<PromptCacheLine, "at" | "conversationId" | "status" | "read" | "written" | "input">;
    readonly status: number;
    readonly usage?: { readonly read: number; readonly written: number; readonly input: number } | undefined;
}): PromptCacheLine => ({
    at: entry.at,
    ...opt("conversationId", entry.conversationId),
    ...entry.reading,
    status: entry.status,
    ...entry.usage,
});
