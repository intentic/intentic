import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { RunnerSummary } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { loopsOf, providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Services } from "../../composition.js";
import {
    type ChildFleet,
    type ChildPlacementAsk,
    type ChildPlacementVerdict,
    type ChildWeight,
    type LackingRunners,
    type OutdatedRunner,
    placeChild,
    roomContested,
} from "../../runners/child-placement.js";
import { ANY_SESSION, fleetMachine, type PendingWork, readHere, readRunners } from "../../runners/fleet-advice.js";
import { lackingRunners, parentNixPackages } from "../../environment/nix/nix-runner-gap.js";
import { runnerUpdateHeldUp } from "../../runners/fleet/runner-updating.js";
import { tooOldForChild } from "../../runners/runner-dispatch.js";
import { freshRunnerSummaries } from "../../runners/runner-peer.js";
import { signInLends, unreachedOn } from "../../runners/sign-ins/reach.js";
import type { ChildSpawnSpec } from "./children.js";
import { childRouting } from "./child-spec.js";
import { sizeChild } from "../models/subagent-sizing.js";
import { opt } from "../../opt.js";

/* The live half of a child's placement: the facts runners/child-placement.ts judges, read off this sandbox (its runners,
   the privacy shield, which harness the child runs in, how full each machine is), and the book of children placed a
   moment ago. A fan-out spawns its children within a second of each other, faster than any measurement moves: placed
   one at a time against that book, the fourth child of a burst sees the three before it, here or on a runner, as the
   agents and the memory they are about to be. */

// Long enough for a placed child's turn to register (after which the registry counts it), short enough that a child
// that never started stops holding room nobody uses.
const PENDING_FOR_MS = 60_000;

// Children placed and not yet seen running, by id: where each went (a runner's id, undefined for here) and when.
const placed = new Map<string, { readonly runner: string | undefined; readonly at: number }>();

const pendingWork = (services: Pick<Services, "conversations">, now: number): PendingWork => {
    let here = 0;
    const runners = new Map<string, number>();
    for (const [id, entry] of placed) {
        if (now - entry.at > PENDING_FOR_MS || services.conversations.running(id)) {
            placed.delete(id);
        } else if (entry.runner === undefined) {
            here += 1;
        } else {
            runners.set(entry.runner, (runners.get(entry.runner) ?? 0) + 1);
        }
    }
    return { here, runners };
};

// One placement at a time, so two siblings never read the book before either has written to it.
let line: Promise<unknown> = Promise.resolve();
const oneAtATime = <T>(work: () => Promise<T>): Promise<T> => {
    const next = line.then(work);
    // the failure is the caller's to see on `next`; the line only has to keep moving.
    line = next.catch(() => undefined);
    return next;
};

export const resetChildPlacementForTest = (): void => {
    placed.clear();
    line = Promise.resolve();
};

// Whether the privacy shield keeps a child on this provider here: it would refuse it on a runner, as it refuses its
// parent there (stream-agent.ts). A fresh child has no conversation of its own a grant could name.
const shieldHoldsHere = async (services: Pick<Services, "privacyShield">, provider: AgentProvider): Promise<boolean> =>
    (await services.privacyShield.refusal({ provider, route: "runner" })) !== undefined;

// The runners among these too old for a child's turn, each with why it cannot be updated first where a child names one.
const outdatedOf = async (services: Services, ids: readonly string[], named: boolean): Promise<ReadonlyMap<string, OutdatedRunner>> => {
    const old = ids.flatMap((id) => {
        const version = tooOldForChild(services, id);
        return version === undefined ? [] : [{ id, version }];
    });
    return new Map(await Promise.all(old.map(async ({ id, version }) => [id, { version, ...opt("heldUp", named ? await runnerUpdateHeldUp(services, id) : undefined) }] as const)));
};

const askOf = async (services: Services, spec: ChildSpawnSpec): Promise<ChildPlacementAsk> => {
    const { provider, harness } = childRouting(spec);
    const enrolled = await services.runners.list();
    return {
        on: spec.on,
        providerLabel: providerLabel(provider),
        travels: signInLends(provider, harness),
        older: new Set(enrolled.flatMap(({ id }) => (unreachedOn(services, id, { agent: provider, harness }) === "older" ? [id] : []))),
        outdated: await outdatedOf(services, enrolled.map(({ id }) => id), spec.on !== undefined && spec.on !== "here"),
        claudeCodeLoop: loopsOf(provider).includes("claude-code"),
        shieldHolds: await shieldHoldsHere(services, provider),
    };
};

// Every machine a child nobody placed could go to, or undefined when it could only run here anyway: a provider that
// cannot leave, or no runner online to leave for. The runners were just refreshed by freshRunnerSummaries.
const childFleet = async (services: Services, ask: ChildPlacementAsk, runners: readonly RunnerSummary[]): Promise<ChildFleet | undefined> => {
    if (ask.shieldHolds || !ask.travels || !runners.some((runner) => runner.online)) {
        return undefined;
    }
    const pending = pendingWork(services, Date.now());
    // Here as the turn door would find it for this child, not by free memory alone (fleet-advice.ts heldForAgents).
    const [here, readings] = await Promise.all([readHere(services, pending, true), readRunners(services, { refresh: false, pending })]);
    // The shield and the sign-in were judged above, for the child as a whole; a runner whose build cannot use it is no machine for it.
    return { here, machines: readings.flatMap((reading) => (ask.older?.has(reading.id) === true ? [] : [fleetMachine(reading, ANY_SESSION)])) };
};

// The runners known to lack what this sandbox's environment provides, by their facts just refreshed (environment/nix/nix-runner-gap.ts).
const lackingOf = async (runners: readonly RunnerSummary[]): Promise<LackingRunners> => lackingRunners(await parentNixPackages(), runners);

/** Why a spawn cannot run where it asked, said before it takes a seat; undefined when it can (always, when unplaced). */
export const childPlacementRefusal = async (services: Services, spec: ChildSpawnSpec): Promise<string | undefined> => {
    if (spec.on === undefined || spec.on === "here") {
        return undefined;
    }
    const runners = await freshRunnerSummaries(services);
    const verdict = placeChild(await askOf(services, spec), runners, undefined, await lackingOf(runners));
    return verdict.kind === "refused" ? verdict.message : undefined;
};

/**
 * Where a child that is starting now goes, written into the book so its siblings see it. Its weight is asked of the
 * sizing helper only when the room it would take is contested, outside the line, so a slow answer holds no sibling.
 */
export const placeStartingChild = async (services: Services, spec: ChildSpawnSpec, child: { readonly id: string; readonly parent: string }): Promise<ChildPlacementVerdict> => {
    const ask = await askOf(services, spec);
    if (ask.on !== undefined) {
        // A machine the parent named is not the fleet's to weigh; it is checked again here, since a runner may have gone.
        const runners = await freshRunnerSummaries(services);
        return placeChild(ask, runners, undefined, await lackingOf(runners));
    }
    let weight: ChildWeight | undefined;
    for (;;) {
        const sized = weight;
        const verdict = await oneAtATime(async () => {
            const runners = await freshRunnerSummaries(services);
            const [fleet, lacking] = await Promise.all([childFleet(services, ask, runners), lackingOf(runners)]);
            const weighed = { ...ask, weight: sized };
            if (sized === undefined && roomContested(weighed, fleet, lacking)) {
                return undefined;
            }
            const decided = placeChild(weighed, runners, fleet, lacking);
            if (decided.kind !== "refused") {
                placed.set(child.id, { runner: decided.kind === "runner" ? decided.runner : undefined, at: Date.now() });
            }
            return decided;
        });
        if (verdict !== undefined) {
            return verdict;
        }
        weight = await sizeChild(services, spec, child.parent);
    }
};
