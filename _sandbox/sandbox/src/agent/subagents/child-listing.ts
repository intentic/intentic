import { modelRungOf } from "@intentic/sandbox-contract/models/model-order";
import { within } from "@intentic/base/async";
import { isIsolated } from "../../conversations/registry/agents-store.js";
import { landingPaths } from "../../conversations/land/landing-paths.js";
import type { Services } from "../../composition.js";
import { spawnBlocked, spawnCatalogText, type SpawnableProvider, spawnableProviders } from "./spawn-catalog.js";
import { mentionsSpentAllowance } from "../../engines/failure-sentences.js";
import { spentRung } from "../models/role-model-quota.js";
import type { LandResult } from "@intentic/sandbox-contract/schemas/agents";
import type { ChildActionResult, ChildRecord, ChildSpawnSpec, DrivenTurn } from "./children.js";
import { bookedRerunWords, sayToParent } from "../../conversations/land/child-lands.js";
import { otherModelWords } from "@intentic/sandbox-contract/events/child-news";
import { parentOf } from "./child-records.js";
import { runsAs, sameModel, taskLine } from "./child-spec.js";
import { CANCELLED } from "./child-words.js";
import { signInRerunOf } from "./paused-children.js";

// What the records say a child can still run on, and what a failed one leaves behind: the spawn preflight against a
// spent model, and the words that name a child's work and the doors that keep it.

// How long the allowance listing gets before whoever wanted it carries on without it. It probes every connected
// provider's readiness and catalog, which takes seconds; nothing that reads it here is worth stalling a settle or a
// refusal for, so a slow one simply goes unquoted.
const LISTING_MS = 3_000;

// The listing, or undefined when it failed or took too long. Never raises: every caller is composing a sentence, and a
// sentence without its alternatives still says what happened.
const listingWithin = async (services: Services, what: string): Promise<readonly SpawnableProvider[] | undefined> => {
    const read = async (): Promise<readonly SpawnableProvider[] | undefined> => {
        try {
            return await spawnableProviders(services);
        } catch (error) {
            services.logger.warn({ err: error, what }, "the allowance listing could not be read");
            return undefined;
        }
    };
    return within(read(), LISTING_MS, undefined, { unref: true });
};

// What a failed child's parent can do next, appended to the vendor's own sentence, which alone ("You're out of usage.
// Switch to Auto or Composer 2.5") leaves the parent a turn of working out where the work can go. It names what the
// child already did and the two doors that keep it: a move with `send` carries the work on in the same worktree, `merge`
// brings it in as it stands. Telling the parent to re-spawn instead cost it twelve replacement prompts and seven
// hand-copied patches when the work was a `send` away (2026-10-17). Only a spent allowance is worth the listing's round
// trips for where else; a listing that cannot be read leaves that half out. Never raises.
const elsewhereFor = async (
    services: Services,
    childId: string,
    spec: ChildSpawnSpec | undefined,
    failure: string,
): Promise<string | undefined> => {
    if (spec === undefined) {
        return undefined;
    }
    const spent = mentionsSpentAllowance(failure);
    const [providers, work] = await Promise.all([spent ? listingWithin(services, "child failure") : undefined, workSoFar(services, childId)]);
    const room = childAlternatives(providers ?? [], spec);
    const where =
        providers === undefined
            ? ``
            : room.length === 0
              ? ` Nothing else connected has measured room right now, so moving it would be refused too.`
              : ` With room right now: ${room.join(", ")} (\`agents providers\` for the rest).`;
    return `${work} send(child: "${childId}", message, provider, model) carries it on elsewhere in that worktree; merge(child: "${childId}") brings it into your checkout as it stands; a fresh spawn would start over.${where}`;
};

/** Keep the child's model on another account first, then its capability tier on another provider. */
export const childAlternatives = (providers: readonly SpawnableProvider[], spec: ChildSpawnSpec): readonly string[] => {
    const candidates = providers.flatMap((provider) => provider.models.map((model) => ({ provider: provider.id, model: model.id })));
    const rung = modelRungOf(spec.model);
    return candidates.toSorted((a, b) =>
        Number(b.model === spec.model) - Number(a.model === spec.model) ||
        Math.abs(modelRungOf(a.model) - rung) - Math.abs(modelRungOf(b.model) - rung))
        .filter((candidate, index, sorted) => sorted.findIndex((other) => other.provider === candidate.provider) === index)
        .slice(0, 4)
        .map((candidate) => `${candidate.provider}/${candidate.model}`);
};

/** What a child already did, as its parent reads it before deciding where its task goes: files changed in its worktree. */
const workSoFar = async (services: Pick<Services, "agents" | "agentWorktrees" | "logger">, childId: string): Promise<string> => {
    const entry = services.agents.entry(childId);
    if (entry === undefined || !isIsolated(entry)) {
        return "Its work so far stays in its worktree.";
    }
    const paths = await landingPaths(services, entry, entry.placement.repos).catch((): readonly string[] => []);
    return paths.length === 0
        ? "It changed nothing yet."
        : `Its work so far stays in its worktree: ${String(paths.length)} ${paths.length === 1 ? "file" : "files"} changed (${namedPaths(paths)}).`;
};

// A model the records already call spent, refused before a seat is taken. Nothing validated a spawn against the
// allowance listing before this, so a fan-out onto a spent provider cost a spawn, a wait and a re-spawn for every child
// — five of them in 32 seconds on one occasion (2026-10-11). Advisory still where it has to be: only a model measured
// spent is refused, an unreadable listing refuses nothing, and the refusal names what can run so the retry is one call.
export const spentAsked = async (services: Services, asked: ChildSpawnSpec): Promise<string | undefined> => {
    // The catalog's default, which names no pool to judge.
    if (asked.model === "") {
        return undefined;
    }
    // One provider's own records, not the whole listing: `spawnableProviders` probes every connected provider's
    // readiness and catalog and takes seconds, which a fan-out would pay for every child. `spentRung` only ever says
    // spent, so an unmeasured model and a failed read both go ahead as before.
    const spent = await spentRung(services, { provider: asked.provider, model: asked.model });
    if (spent === undefined) {
        return undefined;
    }
    // Only now, on the rare refusal, is the full listing worth its round trips: it is what makes the retry one call.
    // The refusal stands on `spentRung`'s own reading either way, so a listing that cannot be read only costs it the
    // alternatives, never its clarity.
    const providers = await listingWithin(services, "spawn preflight");
    const elsewhere = providers === undefined ? undefined : spawnBlocked(providers, { provider: asked.provider, model: asked.model });
    const listing = providers === undefined ? `` : `\n\nConnected right now:\n${spawnCatalogText(providers)}`;
    return `${elsewhere ?? `${asked.provider}/${asked.model} is out of allowance: ${spent.reason}`}${listing}`;
};

// A path list as a parent reads it: the first few named, the rest counted.
const namedPaths = (paths: readonly string[]): string =>
    [
        paths
            .slice(0, 5)
            .map((path) => `\`${path}\``)
            .join(", "),
        ...(paths.length > 5 ? [`and ${paths.length - 5} more`] : []),
    ].join(" ");

// What a parent hears of a merge into `where`: in, in with markers to resolve, already there, or nothing written.
export const mergeOutcome = (result: LandResult, where: string, childId: string): ChildActionResult => {
    // Asked first: a land that wrote nothing is never "in your checkout now", whatever its books say.
    if (result.landed && !result.changed) {
        return { ok: true, note: `Nothing of it is outstanding: ${where} already holds its work.` };
    }
    if (result.landed) {
        const open = (result.resolving ?? []).flatMap(({ repo, paths }) => paths.map((path) => (repo === "root" ? path : `${repo}/${path}`)));
        return {
            ok: true,
            note:
                open.length === 0
                    ? `Its changes are in ${where} now.`
                    : `Its changes are in ${where} now, with conflict markers to resolve in ${namedPaths(open)}.`,
        };
    }
    const reasons = {
        workspace: "conflicts with uncommitted edits in the destination checkout",
        diverged: "conflicts with changes to the shared tree (including files modified on one side and deleted on the other)",
        binary: "cannot be merged as text (binary content)",
    } as const;
    const pathsByReason = new Map<keyof typeof reasons, string[]>();
    for (const { repo, paths } of result.conflicts ?? []) {
        for (const { path, reason } of paths) {
            const group = pathsByReason.get(reason) ?? [];
            group.push(repo === "root" ? path : `${repo}/${path}`);
            pathsByReason.set(reason, group);
        }
    }
    const blocked = [...pathsByReason].map(([reason, paths]) => `${namedPaths(paths)}: ${reasons[reason]}`);
    return {
        ok: false,
        message: `Nothing was written: ${blocked.length === 0 ? "the merge could not run" : blocked.join("; ")}. Its work stays on its branch \`agent/${childId}\`.`,
    };
};

/** How a child's turn ended, in the words its parent reads, and whether a re-run is booked past it. */
export interface ChildEnding {
    // The whole sentence: what ended it, then the re-run or where else the task could go.
    readonly error: string | undefined;
    // Set only where the sandbox booked one, which is what makes the child paused rather than failed.
    readonly rerun: string | undefined;
}

// A cancel and an outside kill each explain themselves; anything else is the child's own ending, dressed with the
// re-run that is coming or, where none is, somewhere the task could go instead.
export const childEnding = async (
    services: Services,
    childId: string,
    kid: ChildRecord,
    turn: DrivenTurn,
    outside: { readonly cancelled: boolean; readonly killed: string | undefined },
): Promise<ChildEnding> => {
    if (outside.cancelled) {
        return { error: CANCELLED, rerun: undefined };
    }
    if (outside.killed !== undefined) {
        return { error: outside.killed, rerun: undefined };
    }
    const { failure } = turn;
    if (failure === undefined) {
        return { error: undefined, rerun: undefined };
    }
    // A refused sign-in the sandbox renews and re-runs by itself is booked too, though the frame read here named none.
    const booked = turn.rerun ?? signInRerunOf(services.conversations, childId);
    const rerun = booked === undefined ? undefined : bookedRerunWords(booked, childId);
    // Only where nothing is bringing it back: with a re-run booked, where else it could go is noise.
    const elsewhere = rerun !== undefined ? undefined : await elsewhereFor(services, childId, runsAs(services.agents, childId, kid), failure);
    return { error: [failure, rerun, elsewhere].filter((part) => part !== undefined).join(" "), rerun };
};

// A turn that opens on another model than its child was spawned on is said to the parent at once, never left to the
// row: a re-run of a Kimi child once ran on kimi-k3 after kimi-k3-256k was taken off the list, and nothing said so
// (2026-10-17).
export const takeServedModel = (services: Services, childId: string, kid: ChildRecord, turn: DrivenTurn, served: string): void => {
    const asked = kid.spec.model;
    const parent = parentOf(services.conversations, childId);
    if (parent === undefined || turn.substituted || asked === "" || sameModel(served, asked)) {
        return;
    }
    turn.substituted = true;
    void sayToParent(
        services,
        parent,
        otherModelWords({ child: childId, title: taskLine(kid.spec) }, served, asked),
    );
};
