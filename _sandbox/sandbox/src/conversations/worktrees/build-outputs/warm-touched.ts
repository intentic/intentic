import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Services } from "../../../composition.js";
import { cargoDirsOf, warmCheckout } from "./warm-checkout.js";

// WHEN A CONVERSATION'S CHECKOUT IS GIVEN A CARGO TARGET (2026-12-26). Every new checkout was seeded as it was cut, for
// every Cargo workspace it holds (warm-checkout.ts). Over 23 h that was 108 targets for 69 conversations: 76 GB copied
// and 114 GB linked, 67 GB of it into the 58 that never ran cargo, on a disk already 95% busy. A workspace is seeded now
// when a call first names it and something of Rust in it: a source file, its manifest, cargo itself. Over 1,188
// conversations that came a median of 9 to 27 minutes before the first build there, by workspace, and under a minute in
// 14 of 144 cases; a build that starts first keeps the target it makes (warm-seed.ts). The desktop app, 84% of the bytes
// copied, was named by 92 of them.

// A Cargo workspace of the checkout: its repo, and its folder there ("" the repo's own).
export interface CrateDir {
    readonly repo: string;
    readonly rel: string;
}

const RUST = /\.rs\b|\bCargo\.(?:toml|lock)\b|\bcargo\b/u;

// What a call says it acts on: its command or file, its input where it has no one-line target, the files it names.
const saidBy = (event: Extract<AgentEvent, { kind: "tool_call" | "tool_call_update" }>): string =>
    [event.target, event.input, ...(event.locations ?? []).map(({ path }) => path)].filter((part) => part !== undefined).join("\n");

// Whether `text` names the folder `path` or something in it, not a folder whose name only starts or ends alike.
const names = (text: string, path: string): boolean => {
    for (let at = text.indexOf(path); at >= 0; at = text.indexOf(path, at + 1)) {
        if (!/[\w.-]/u.test(text[at - 1] ?? "") && !/[\w.-]/u.test(text[at + path.length] ?? "")) {
            return true;
        }
    }
    return false;
};

// A workspace in a folder is named by the folder, since a call may stand in the repo or above it; one at its repo's own
// folder by the repo's, and at the workspace's own by any Rust at all.
const namesCrate = (text: string, { repo, rel }: CrateDir): boolean => {
    const path = rel === "" && repo !== "root" ? repo : rel;
    return path === "" || names(text, path);
};

/**
 * Watches one turn's calls and hands `seed` each Cargo workspace the first time a call names it. `crates` is asked once,
 * at the first call that speaks of Rust.
 */
export const watchTouchedCrates = (crates: () => Promise<readonly CrateDir[]>, seed: (crate: CrateDir) => void): ((event: AgentEvent) => Promise<void>) => {
    let known: Promise<readonly CrateDir[]> | undefined;
    const touched = new Set<CrateDir>();
    return async (event) => {
        if (event.kind !== "tool_call" && event.kind !== "tool_call_update") {
            return;
        }
        const text = saidBy(event);
        if (!RUST.test(text)) {
            return;
        }
        known ??= crates();
        for (const crate of await known) {
            if (!touched.has(crate) && namesCrate(text, crate)) {
                touched.add(crate);
                seed(crate);
            }
        }
    };
};

/**
 * Seeds each Cargo target a conversation's checkout lacks as its turn first touches the workspace, from its parent's
 * checkout first when it was cut from one. In the background, so no call waits on it; answers what each frame is told to.
 */
export const warmTouchedCrates = (services: Pick<Services, "agents" | "agentWorktrees" | "config" | "logger">, id: string): ((event: AgentEvent) => void) => {
    const { agentWorktrees, logger } = services;
    const { historyRoot } = services.config;
    const placement = () => {
        const at = services.agents.entry(id)?.placement;
        return at?.kind === "worktree" ? at : undefined;
    };
    const checkouts = (): { repo: string; dir: string }[] =>
        (placement()?.repos ?? []).map(({ repo }) => ({ repo, dir: agentWorktrees.worktreeDir(id, repo) }));
    const crates = async (): Promise<CrateDir[]> =>
        (await Promise.all(checkouts().map(async ({ repo, dir }) => (await cargoDirsOf(dir)).map((rel) => ({ repo, rel }))))).flat();
    const seed = (crate: CrateDir): void =>
        void warmCheckout(
            { historyRoot, worktreesRoot: join(historyRoot, "worktrees"), mainDir: agentWorktrees.mainDir, worktreeDir: agentWorktrees.worktreeDir, logger },
            { checkouts: checkouts(), only: crate, preferred: placement()?.parent, exclude: [id], label: id },
        );
    const watch = watchTouchedCrates(crates, seed);
    return (event) => {
        watch(event).catch((error: unknown) => logger.warn({ err: error, id }, "warm builds: could not read which Cargo workspaces a checkout holds"));
    };
};
