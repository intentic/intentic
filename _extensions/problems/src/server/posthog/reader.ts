import { errorMessage } from "@intentic/base/errors";
import type { ExtensionCaller, ExtensionHealth, ExtensionServerApi, ProblemAttempt } from "@intentic/extension-api";
import { stepLeft } from "../../owed.js";
import { type ConnectionState, type Finding, fixBase, type FixRequest } from "../../wire.js";
import { noted, STEP_MOVED } from "../attempts.js";
import type { ProblemsDaemon } from "../daemon.js";
import type { Press, Reader } from "../reader.js";
import { dismissFinding, resolveFinding, snoozeFinding, wireAlerts } from "./actions.js";
import { briefOf, titleOf } from "./brief.js";
import type { PostHogClient, PostHogConnection } from "./client.js";
import type { Workspace } from "./joins.js";
import { forgetGone, pollConnection, type Transition } from "./poller.js";
import { cameInAs, PRODUCT_FIX, problemOf, startsUnasked, wakeMessageOf } from "./problems.js";
import { roundScheduler } from "./scheduler.js";
import { connectionsOf, earlierOn, findingIn, findingsOf } from "./snapshot.js";
import type { StateDocument } from "./state.js";

/* POSTHOG AS A PLACE PROBLEMS ARE READ FROM: rounds of reading every connection (scheduler.ts, poller.ts), what they left
   joined with the agents on it (snapshot.ts), and the presses. After a round the sandbox is told that what an agent may
   start on without a press may have moved (problems.ts), and starts it while the owner keeps this job on the model
   ladder. */

const POLL_MS = 10 * 60_000;
const TIMING = { every: POLL_MS, gap: 30_000, first: 5_000 };

export interface PostHogDeps {
    readonly daemon: Pick<ProblemsDaemon, "postHogConnections" | "postHogConnection" | "roster">;
    // The sandbox's agents on problems (`api.problems`).
    readonly problems: ExtensionServerApi["problems"];
    readonly state: StateDocument;
    readonly workspace: Workspace;
    readonly clientOf: (connection: PostHogConnection) => PostHogClient;
    readonly now: () => number;
    readonly log: (message: string) => void;
    // This extension's routing id, the `/door/<id>/` PostHog's alerts post through.
    readonly extensionId: string;
}

export interface PostHogReader extends Reader {
    // How the last round of each connection went.
    readonly connections: () => Promise<readonly ConnectionState[]>;
    // A round soon, for a caller that does not wait.
    readonly nudge: () => void;
    // Points PostHog's error alerts at this sandbox; answers how many it made.
    readonly wire: (connection: string, origin: string) => Promise<number>;
}

// What the last round found, for the backend's health on the Extensions tab.
interface RoundReport {
    readonly connections: number;
    readonly failing: readonly string[];
}

const healthOf = (round: RoundReport | undefined): ExtensionHealth => {
    if (round === undefined) {
        return { state: `starting`, detail: `reading PostHog for the first time` };
    }
    if (round.connections > 0 && round.failing.length === round.connections) {
        return { state: `degraded`, detail: `PostHog could not be read on ${round.failing.join(`, `)}: Problems says why` };
    }
    return { state: `ok` };
};

// PostHog's Inbox keeps who works a report, so a second agent (PostHog's own, or another sandbox's) does not start on it
// too. A refused claim is said in the log, never in the way of the fix.
const claimReport = async (deps: PostHogDeps, clientFor: (connection: string) => Promise<PostHogClient>, finding: Finding): Promise<void> => {
    try {
        const client = await clientFor(finding.connection);
        const claim = await client.claimReport(finding.sourceId, (await deps.state.read()).claims[finding.id]);
        if (claim !== undefined) {
            await deps.state.update((state) => ({ ...state, claims: { ...state.claims, [finding.id]: claim } }));
        }
    } catch (error) {
        deps.log(`could not claim the Inbox report behind ${finding.id}: ${errorMessage(error)}`);
    }
};

export const createPostHogReader = (deps: PostHogDeps): PostHogReader => {
    let lastRound: RoundReport | undefined;
    const clientFor = async (connection: string): Promise<PostHogClient> => deps.clientOf(await deps.daemon.postHogConnection(connection));

    const findings: Reader["findings"] = async (roster) => findingsOf(await deps.state.read(), roster, await deps.daemon.postHogConnections());

    const context = async (finding: Finding) => {
        const held = await deps.state.read();
        return { project: held.connections[finding.connection]?.project, now: deps.now(), earlier: earlierOn(held, finding.id) };
    };

    // What the last round turned up, left to the listener first: an automation woken on it is joined to the finding by the
    // next round, which then starts nothing; with none listening, the next round's agent is this finding's.
    let turned: ReadonlySet<string> = new Set();
    const desk = deps.problems.source({
        job: PRODUCT_FIX,
        owed: async () => {
            const now = deps.now();
            return (await findings(await deps.daemon.roster()))
                .filter((finding) => !turned.has(finding.id) && startsUnasked(finding, now))
                .map((finding) => ({
                    id: fixBase(finding.id),
                    // When PostHog last saw it: an error still happening is fresh however long ago it first appeared.
                    since: finding.lastSeen ?? finding.since ?? 0,
                    title: titleOf(finding),
                    url: finding.link,
                    parameters: cameInAs(finding),
                    urgent: finding.severity === `critical`,
                    problem: async () => problemOf(finding, await context(finding)),
                }));
        },
    });

    // The conversation the wake opened is kept by finding, so the row shows that agent too.
    const wake = async (finding: Finding, transition: Transition): Promise<void> => {
        const woken = await desk.wake(wakeMessageOf(finding, transition, await context(finding)));
        if (woken !== undefined) {
            await deps.state.update((state) => ({ ...state, woken: { ...state.woken, [finding.id]: woken } }));
        }
    };

    const fix = async (finding: Finding, { step, ...press }: FixRequest, caller: ExtensionCaller | undefined): Promise<ProblemAttempt> => {
        // The yes is to the words the owner read, never to whatever stands there by now.
        if (step !== undefined && stepLeft(finding) !== step) {
            return { kind: `refused`, reason: STEP_MOVED };
        }
        const attempt = await desk.start(problemOf(finding, { ...(await context(finding)), step }), { as: caller, ...press });
        if (attempt.kind === `started` && finding.source === `report`) {
            await claimReport(deps, clientFor, finding);
        }
        return attempt;
    };

    const round = async (): Promise<void> => {
        const connections = await deps.daemon.postHogConnections();
        await forgetGone(deps.state, connections);
        const heard = new Set<string>();
        for (const connection of connections) {
            await pollConnection(
                {
                    ...deps,
                    transitioned: (finding, transition) => {
                        heard.add(finding.id);
                        wake(finding, transition).catch((error: Error) => deps.log(`could not keep who was woken on ${finding.id}: ${errorMessage(error)}`));
                    },
                },
                connection,
            );
        }
        const held = await deps.state.read();
        lastRound = { connections: connections.length, failing: connections.filter((id) => held.connections[id]?.problems.some((problem) => problem.source === `connection`) === true) };
        turned = heard;
        desk.owedChanged();
    };
    const scheduler = roundScheduler(round, TIMING, deps.now, deps.log);

    const presses: Partial<Record<Press, (client: PostHogClient, finding: Finding) => Promise<void>>> = {
        resolve: (client, finding) => resolveFinding(client, deps.state, finding, deps.now()),
        dismiss: (client, finding) => dismissFinding(client, deps.state, finding),
        snooze: (client, finding) => snoozeFinding(client, deps.state, finding, deps.now()),
    };

    return {
        findings,
        finding: async (id, roster) => findingIn(await deps.state.read(), roster, id),
        connections: async () => connectionsOf(await deps.state.read(), await deps.daemon.postHogConnections()),
        brief: async (finding) => briefOf(finding, await context(finding)),
        refresh: scheduler.refresh,
        nudge: scheduler.nudge,
        fix,
        press: async (finding, press) => presses[press]?.(await clientFor(finding.connection), finding),
        wire: async (connection, origin) => {
            const token = (await deps.state.read()).hookToken;
            const url = `${origin.replace(/\/+$/, ``)}/door/${deps.extensionId}/hook/${token}`;
            return wireAlerts(await clientFor(connection), deps.state, connection, url, token);
        },
        settled: async (run) => {
            await deps.state.update((state) => (run.conversationId.startsWith(`health-`) || Object.values(state.woken).includes(run.conversationId) ? noted(state, run, deps.now()) : state));
        },
        start: scheduler.start,
        stop: () => {
            desk.dispose();
            scheduler.stop();
        },
        health: () => healthOf(lastRound),
    };
};
