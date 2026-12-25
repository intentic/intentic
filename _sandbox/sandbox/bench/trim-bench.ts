import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { z } from "zod";
import { TRIM_KEEPS_RESULTS } from "@intentic/sandbox-contract/schemas/providers/handoff";
import {
    answeredChain,
    chainBefore,
    chainContext,
    contentChars,
    copySession,
    estimateCopy,
    humanText,
    mainBlocks,
    parseSession,
    type SessionBlock,
    type SessionLine,
} from "../src/agent/providers/claude/claude-session-copy.js";
import { isInstructionFile, TRIM_REFERENCE_WINDOW, type TrimPlan, trimPlan } from "../src/agent/providers/claude/claude-session-trim.js";
import { FROZEN } from "../src/sessions/session-freeze.js";
import { statePath } from "../src/state-paths.js";

/* TRIM BENCH: what a cold trim keeps, the policy before 2026-12-03 against today's, over the sandbox's own sessions.
   Free: no model call, nothing written but the optional JSON.

   pnpm bench:trim [--sessions 300] [--cuts 3] [--min-tokens 100000] [--json out.json]

   A cut is the session as a cold trim would find it: the chain before a person's message, once its measured context is
   over `--min-tokens` (cold-trim.ts COLD_TRIM_MIN_TOKENS), uncompacted, as cold-trim.ts refuses a compacted one. Up to `--cuts`
   per session, spread over its eligible messages and always including the last. Sessions are the newest by file time,
   frozen ones included, so the corpus follows how agents work now.

   It reports, old against new: results cleared, characters and estimated tokens the copy keeps, guidance results the
   old policy stubbed that today's keeps, the old policy's lossy supersedes (a Read cleared by a later Read that showed
   fewer of its lines, or by an Edit), and what each part of today's policy costs: the reference window swept, a later
   Edit superseding a Read. */

const flags = (): Map<string, string> => {
    const map = new Map<string, string>();
    const argv = process.argv.slice(2);
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index]!;
        if (arg.startsWith("--")) {
            const [name, inline] = arg.slice(2).split("=", 2);
            map.set(name!, inline ?? (argv[index + 1]?.startsWith("--") === false ? argv[++index]! : "true"));
        }
    }
    return map;
};

/* ---------- the calls and results of a chain, as the bench reads them ---------- */

const optionalText = z.string().optional().catch(undefined);
const InputSchema = z
    .object({ file_path: optionalText, path: optionalText, command: optionalText, pattern: optionalText, query: optionalText, url: optionalText, description: optionalText, subject: optionalText, prompt: optionalText })
    .catch({});
const UseSchema = z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string(), input: InputSchema });
const ResultSchema = z.object({
    type: z.literal("tool_result"),
    tool_use_id: z.string(),
    is_error: z.boolean().optional().catch(undefined),
    content: z
        .union([z.string().transform((text) => [{ type: "text", text }]), z.array(z.object({ type: z.string(), text: optionalText }))])
        .optional()
        .catch(undefined),
});

interface Call {
    readonly name: string;
    readonly input: z.infer<typeof InputSchema>;
}

interface Result {
    readonly id: string;
    readonly ok: boolean;
    readonly text: string;
}

const callsOf = (blocks: readonly SessionBlock[]): Map<string, Call> =>
    new Map(blocks.flatMap((block) => {
        const use = UseSchema.safeParse(block);
        return use.success ? [[use.data.id, { name: use.data.name, input: use.data.input }] as const] : [];
    }));

const resultsOf = (blocks: readonly SessionBlock[]): Result[] =>
    blocks.flatMap((block) => {
        const result = ResultSchema.safeParse(block);
        const parts = result.data?.content ?? [];
        const text = parts.map((part) => (part.type === "text" ? (part.text ?? "") : `[${part.type}]`)).join("\n");
        return result.success ? [{ id: result.data.tool_use_id, ok: result.data.is_error !== true, text }] : [];
    });

const filePath = (call: Call | undefined): string | undefined => {
    const path = call !== undefined && ["Read", "Edit", "Write", "MultiEdit"].includes(call.name) ? (call.input.file_path ?? call.input.path) : undefined;
    return path === undefined ? undefined : normalize(path);
};

/* ---------- the policy before, kept to compare against ---------- */

const legacyTarget = (call: Call): string => {
    const keys = ["file_path", "path", "command", "pattern", "query", "url", "description", "subject", "prompt"] as const;
    const flat = (keys.map((key) => call.input[key]).find((value) => value !== undefined && value !== "") ?? "").replaceAll(/\s+/gu, " ");
    // allow(primitive-tiers): the policy before, cut exactly as it was, so the bench measures what really ran.
    return flat.length > 120 ? `${flat.slice(0, 120)}…` : flat;
};

const legacyStub = (call: Call | undefined, text: string): string => {
    const lines = text === "" ? 0 : text.split("\n").length;
    const what = call === undefined ? "tool" : `${call.name}${legacyTarget(call) === "" ? "" : ` ${legacyTarget(call)}`}`;
    const target = call?.name === "Read" ? call.input.file_path : call?.input.command;
    const verb = call?.name === "Read" ? "Re-read" : "Re-run";
    const recovery = target !== undefined && (call?.name === "Read" || call?.name === "Bash") ? `${verb} ${target} if you need it.` : "Run it again if you need it.";
    return `[Output cleared at hand-off to save context: ${what}, was ${lines} line${lines === 1 ? "" : "s"}. ${recovery}]`;
};

type Legacy = Pick<TrimPlan, "kept" | "cleared"> & { readonly stale: ReadonlySet<string> };

// Any later successful Read, Edit or Write of a path made every earlier Read of it stale; the newest `keep` results
// that were not stale stayed, and everything else went.
const legacyPlan = (calls: ReadonlyMap<string, Call>, results: readonly Result[], keep: number): Legacy => {
    const succeeded = new Set(results.filter((result) => result.ok).map((result) => result.id));
    const later = new Set<string>();
    const stale = new Set<string>();
    for (const [id, call] of [...calls].toReversed()) {
        const path = succeeded.has(id) ? filePath(call) : undefined;
        if (path !== undefined && call.name === "Read" && later.has(path)) {
            stale.add(id);
        }
        if (path !== undefined) {
            later.add(path);
        }
    }
    const current = results.filter((result) => !stale.has(result.id));
    const kept = new Set(current.slice(Math.max(0, current.length - keep)).map((result) => result.id));
    const cleared = new Map(
        results.filter((result) => !kept.has(result.id)).map((result) => [result.id, { why: "aged" as const, stub: legacyStub(calls.get(result.id), result.text) }] as const),
    );
    return { kept, cleared, stale };
};

/* ---------- cuts ---------- */

// The sandbox's own Claude Code sessions of at least `minBytes`, newest first. The ones the cold-session sweep
// compressed (sessions/session-freeze.ts) count at their compressed size, about a third of the session's.
const newestSessions = (minBytes: number, most: number): string[] => {
    const root = statePath(WORKSPACE_ROOT, ".intentic/records/sessions/claude/", "projects");
    return readdirSync(root, { recursive: true, encoding: "utf8" })
        // One level down: a session's own folder below that holds its subagents' transcripts.
        .filter((name) => name.split("/").length === 2 && (name.endsWith(".jsonl") || name.endsWith(`.jsonl${FROZEN}`)))
        .map((name) => ({ file: join(root, name), stat: statSync(join(root, name)) }))
        .filter(({ stat }) => stat.size >= minBytes)
        .toSorted((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
        .slice(0, most)
        .map(({ file }) => file);
};

const readSession = (file: string): string => (file.endsWith(FROZEN) ? zstdDecompressSync(readFileSync(file)) : readFileSync(file)).toString("utf8");

const compactedBefore = (lines: readonly SessionLine[], cut: number): boolean =>
    lines.slice(0, cut).some(({ entry }) => entry?.isCompactSummary === true || entry?.["subtype"] === "compact_boundary");

interface Cut {
    readonly chain: SessionLine[];
    readonly context: number;
}

const cutsOf = (file: string, minTokens: number, most: number): Cut[] => {
    const lines = parseSession(readSession(file));
    const eligible: Cut[] = [];
    for (const [index, line] of lines.entries()) {
        if (humanText(line.entry) === undefined || compactedBefore(lines, index)) {
            continue;
        }
        const chain = answeredChain(chainBefore(lines, index), false);
        const context = chainContext(chain) ?? 0;
        if (context > minTokens) {
            eligible.push({ chain, context });
        }
    }
    if (eligible.length <= most) {
        return eligible;
    }
    const step = eligible.length / most;
    return Array.from({ length: most }, (_, order) => eligible[Math.min(eligible.length - 1, Math.round(eligible.length - 1 - order * step))]!);
};

/* ---------- measuring ---------- */

interface Tally {
    results: number;
    cleared: number;
    chars: number;
    tokens: number;
}

interface Count {
    results: number;
    chars: number;
}

const WINDOWS = [0, 10, 20, 40, 80, Number.POSITIVE_INFINITY];
const tally = (): Tally => ({ results: 0, cleared: 0, chars: 0, tokens: 0 });
const count = (): Count => ({ results: 0, chars: 0 });

const totals = () => ({
    cuts: 0,
    full: tally(),
    old: tally(),
    now: tally(),
    shares: new Array<number>(),
    sweep: new Map<string, Tally>([...WINDOWS.map((window) => [`window ${window}`, tally()] as const), ["edit supersedes", tally()]]),
    why: { reread: count(), rewritten: count(), rerun: count(), aged: count() },
    guidance: { skill: count(), read: count(), shell: count() },
    referenced: count(),
    lossy: { partial: count(), backReference: count(), edit: count(), keptByNew: count() },
    instructionReads: 0,
    left: 0,
});
type Totals = ReturnType<typeof totals>;

const add = (into: Tally, from: Tally): void => {
    into.results += from.results;
    into.cleared += from.cleared;
    into.chars += from.chars;
    into.tokens += from.tokens;
};

const bump = (into: Count, chars: number): void => {
    into.results += 1;
    into.chars += chars;
};

// What a copy under `plan` keeps, in characters and in tokens scaled as estimateCopy scales them.
const measure = (cut: Cut, plan: Pick<TrimPlan, "kept" | "cleared">, results: number, scale: (chars: number) => number): Tally => {
    const { text, stats } = copySession(cut.chain, TRIM_KEEPS_RESULTS, "bench", plan);
    const chars = contentChars(parseSession(text));
    return { results, cleared: stats.cleared, chars, tokens: scale(chars) };
};

const kindOf = (call: Call | undefined): "skill" | "read" | "shell" => {
    if (call?.name === "Skill") {
        return "skill";
    }
    return call?.name === "Read" ? "read" : "shell";
};

// The old policy's supersedes the new one does not make, sorted by what cleared the Read when nothing showed it again.
const lossyOf = (into: Totals["lossy"], before: Legacy, plan: TrimPlan, calls: ReadonlyMap<string, Call>, results: readonly Result[]): void => {
    for (const id of before.stale) {
        const why = plan.cleared.get(id)?.why;
        if (why === "reread" || why === "rewritten") {
            continue;
        }
        const at = results.findIndex((result) => result.id === id);
        const path = filePath(calls.get(id));
        const laterReads = results.slice(at + 1).filter((result) => result.ok && calls.get(result.id)?.name === "Read" && filePath(calls.get(result.id)) === path);
        const chars = results[at]?.text.length ?? 0;
        if (laterReads.length === 0) {
            bump(into.edit, chars);
        } else if (laterReads.every((result) => /unchanged since/iu.test(result.text))) {
            bump(into.backReference, chars);
        } else {
            bump(into.partial, chars);
        }
        if (plan.kept.has(id)) {
            bump(into.keptByNew, chars);
        }
    }
};

const measureCut = (into: Totals, cut: Cut): void => {
    const blocks = mainBlocks(cut.chain);
    const calls = callsOf(blocks);
    const results = resultsOf(blocks);
    const texts = new Map(results.map((result) => [result.id, result.text]));
    const whole = contentChars(cut.chain);
    const overhead = estimateCopy(cut.chain, cut.context)?.overhead ?? 0;
    const perChar = whole === 0 ? 0 : (cut.context - overhead) / whole;
    const scale = (chars: number): number => overhead + chars * perChar;
    const before = legacyPlan(calls, results, TRIM_KEEPS_RESULTS);
    const plan = trimPlan(blocks, TRIM_KEEPS_RESULTS);
    const now = measure(cut, plan, results.length, scale);
    into.cuts += 1;
    add(into.full, { results: results.length, cleared: 0, chars: whole, tokens: cut.context });
    add(into.old, measure(cut, before, results.length, scale));
    add(into.now, now);
    into.shares.push(now.tokens / cut.context);
    for (const window of WINDOWS) {
        add(into.sweep.get(`window ${window}`)!, measure(cut, trimPlan(blocks, TRIM_KEEPS_RESULTS, { referenceWindow: window }), results.length, scale));
    }
    add(into.sweep.get("edit supersedes")!, measure(cut, trimPlan(blocks, TRIM_KEEPS_RESULTS, { editSupersedes: true }), results.length, scale));
    for (const id of [...plan.guidance].filter((each) => !before.kept.has(each))) {
        bump(into.guidance[kindOf(calls.get(id))], texts.get(id)?.length ?? 0);
    }
    for (const id of [...plan.referenced].filter((each) => !before.kept.has(each))) {
        bump(into.referenced, texts.get(id)?.length ?? 0);
    }
    for (const [id, { why }] of plan.cleared) {
        bump(into.why[why], texts.get(id)?.length ?? 0);
    }
    into.left += results.filter((result) => before.cleared.has(result.id) && !plan.kept.has(result.id) && !plan.cleared.has(result.id)).length;
    into.instructionReads += [...calls].filter(([id, call]) => texts.has(id) && call.name === "Read" && isInstructionFile(filePath(call) ?? "")).length;
    lossyOf(into.lossy, before, plan, calls, results);
};

const report = (all: Totals, sessions: number, minTokens: number): string[] => {
    const pct = (part: number, of: number): string => `${of === 0 ? 0 : ((100 * part) / of).toFixed(1)}%`;
    const perCut = (tokens: number): string => Math.round(tokens / Math.max(1, all.cuts)).toLocaleString("en");
    const row = (name: string, t: Tally): string =>
        `${name.padEnd(18)} cleared ${String(t.cleared).padStart(6)} of ${t.results} (${pct(t.cleared, t.results)})  chars kept ${pct(t.chars, all.full.chars).padStart(6)}  tokens ${perCut(t.tokens)}/cut (${pct(t.tokens, all.full.tokens)})`;
    const counted = (entries: Record<string, Count>, unit = 1e6, suffix = "M"): string =>
        Object.entries(entries)
            .map(([name, { results, chars }]) => `${name} ${results} (${(chars / unit).toFixed(2)}${suffix} chars)`)
            .join(", ");
    const median = all.shares.toSorted((a, b) => a - b)[Math.floor(all.shares.length / 2)] ?? 0;
    return [
        `${all.cuts} cuts from ${sessions} sessions (context > ${minTokens.toLocaleString("en")}), keep ${TRIM_KEEPS_RESULTS}, reference window ${TRIM_REFERENCE_WINDOW}`,
        `carry              ${all.full.results} results, ${(all.full.chars / 1e6).toFixed(1)}M chars, ${perCut(all.full.tokens)} tokens/cut`,
        row("old", all.old),
        row("new", all.now),
        `new, median cut keeps ${(100 * median).toFixed(1)}% of its tokens`,
        "",
        "today's policy, one part changed:",
        ...[...all.sweep].map(([name, t]) => row(name, t)),
        "",
        `why new cleared: ${counted(all.why)}`,
        `left as they were, no longer than the stub the old policy put in their place: ${all.left}`,
        `kept for a recent call naming the file, which the old policy stubbed: ${counted({ results: all.referenced })}`,
        `guidance old stubbed, new keeps: ${counted(all.guidance, 1e3, "k")}; instruction-file Reads seen ${all.instructionReads}`,
        `old lossy supersedes: ${counted(all.lossy)}`,
    ];
};

const main = (): void => {
    const options = flags();
    const sessions = Number(options.get("sessions") ?? 300);
    const most = Number(options.get("cuts") ?? 3);
    const minTokens = Number(options.get("min-tokens") ?? 100_000);
    // A session over a few hundred kilobytes stored is the only kind that reaches 100k tokens of context.
    const newest = newestSessions(300_000, sessions);
    const all = totals();
    for (const file of newest) {
        for (const cut of cutsOf(file, minTokens, most)) {
            measureCut(all, cut);
        }
    }
    process.stdout.write(`${report(all, newest.length, minTokens).join("\n")}\n`);
    const json = options.get("json");
    if (json !== undefined) {
        writeFileSync(json, `${JSON.stringify({ ...all, sweep: Object.fromEntries(all.sweep), shares: undefined, sessions: newest.length }, undefined, 2)}\n`);
    }
};

main();
