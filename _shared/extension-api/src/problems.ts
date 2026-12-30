import { errorMessage } from "@intentic/base/errors";
import { parsedJsonLines } from "@intentic/base/json-lines";
import { chunksOf } from "@intentic/base/web-stream";
import { sandboxRouteAllowed } from "@intentic/extension-manifest/permissions";
import {
    type ExtensionAttempt,
    type ExtensionAttemptAsk,
    ExtensionAttemptSchema,
    extensionAttemptsUrl,
    type ExtensionOwedAnswer,
    type ExtensionOwedAsk,
    extensionOwedUrl,
    type ExtensionProblem,
} from "@intentic/sandbox-contract/protocol/raw/extension-problems";
import type { InputParameter } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import {
    LISTENER_DISPATCH_KEY_HEADER,
    type ListenerDispatchFrame,
    type ListenerMessage,
    listenerRouteUrl,
} from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import type { AgentRunPick } from "@intentic/sandbox-contract/schemas/agent";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { postJson, wordsOf } from "./daemon-door.js";
import type { Disposable } from "./disposable.js";
import type { ExtensionCaller, ExtensionServerApi } from "./server.js";

// (2026-12-21) `api.problems`: a problem this extension found, and the agent on it. The extension says what the problem is
// and what its agent is told. The sandbox owns the rest, once for every source: which attempt a press opens, continues
// or leaves alone, setting an earlier one aside, and the starts nobody pressed for, bounded over every source together
// (three agents on problems at once, twelve unasked starts a day). How an attempt goes is heard on
// `api.events.onRunSettled`, as any conversation this extension started.

// One problem, as its agent is handed it: its id (the conversation the first attempt runs in, derived from the problem and
// never drawn), title, brief, nudge, and whose words from outside the brief carries.
export type Problem = ExtensionProblem;

// What a press comes to. `refused` is the sandbox's own words (no model can serve, no access, the earlier attempt would
// not be set aside); a sandbox that cannot be asked rejects instead.
export type ProblemAttempt = ExtensionAttempt;

export interface OwedProblem {
    readonly id: string;
    // When it appeared or last moved (ms): the newest starts first, and one three days old waits for a press.
    readonly since: number;
    // (2.96.0) What it is called and its page, for the list of what a block stopped, and what it came in as where somebody
    // outside brought it: one a block names is passed over without being asked what its agent would be told.
    readonly title?: string | undefined;
    readonly url?: string | undefined;
    readonly parameters?: readonly InputParameter[] | undefined;
    // (2.107.0) It cannot wait for the night, when the sandbox starts on what was found through the day: a failed
    // pipeline, an outage. Absent, it waits with the rest while the owner keeps it so.
    readonly urgent?: boolean | undefined;
    // What its agent is told, asked only once there is room for one; undefined for a problem that needs none after all.
    problem(): Promise<Problem | undefined>;
}

export interface ProblemSource {
    // The job its agents run as, one its manifest declares (`contributes.modelRoles`), each job a source of its own. Its
    // place on the model ladder is the owner's switch: on no rung, nothing starts without a press.
    readonly job: string;
    // The problems nobody is on that an agent may start on without a press; absent, the sandbox starts none, and `start` is
    // a person's press or the extension's own policy (which reads the switch itself, the wire's `jobOnLadder`). Leave out
    // whatever a stranger's words decide: an agent that starts by itself on anybody's words spends the owner's allowance
    // from outside. One any attempt was ever made at is never started again, whatever this says.
    owed?(): Promise<readonly OwedProblem[]>;
}

// Who pressed, and what the run button was pressed with.
export interface ProblemPress {
    // Whoever pressed (`api.caller(request)`): the conversation is theirs, held to their access. Absent: the extension's own.
    readonly as?: ExtensionCaller | undefined;
    // The verb over an attempt that already exists; absent is the plain press.
    readonly mode?: FixResume | undefined;
    // A model a person picked at the caret; dropped when nobody pressed.
    readonly pick?: AgentRunPick | undefined;
    // The booking of a spent allowance's reopen, as the button said it would book the run.
    readonly sendAt?: number | undefined;
    readonly sendAtReopen?: boolean | undefined;
}

export interface ProblemDesk extends Disposable {
    // Starts, continues or declines an attempt at a problem. Needs `POST /agent` in `permissions.daemon`.
    start(problem: Problem, press?: ProblemPress): Promise<ProblemAttempt>;
    // What `owed` answers may have moved: the sandbox asks for it again, once a burst of these is over.
    owedChanged(): void;
    // Hands a problem to whichever automation listens on this extension's own listener, which decides whether it wakes an
    // agent (`contributes.listener`), and follows it for ten minutes: the conversation it opened, or will run in once a
    // person lets a held one. Undefined when nobody took it, or it could not be handed over, which the log says.
    wake(message: ListenerMessage): Promise<string | undefined>;
}

type Daemon = ExtensionServerApi["daemon"];

// How long a wake is followed for the conversation it opens; the turn itself runs on regardless.
const FOLLOW_MS = 10 * 60_000;

const wakeOn = async (daemon: Daemon, log: (message: string) => void, message: ListenerMessage): Promise<string | undefined> => {
    const what = message.thread ?? message.id;
    const signal = AbortSignal.timeout(FOLLOW_MS);
    try {
        const answered = await daemon.request(`${listenerRouteUrl("dispatch", message.provider)}?stream=1`, {
            method: "POST",
            headers: { "content-type": "application/json", [LISTENER_DISPATCH_KEY_HEADER]: message.id },
            body: JSON.stringify(message),
            signal,
        });
        if (!answered.ok || answered.body === null) {
            log(`the sandbox refused the wake on ${what} (${answered.status}): ${await wordsOf(answered)}`);
            return undefined;
        }
        for await (const line of parsedJsonLines(chunksOf(answered.body))) {
            // SAFETY: only the daemon writes these frames, which the contract keeps a type rather than a schema.
            const frame = line as ListenerDispatchFrame;
            const conversationId = frame.opened?.conversationId ?? frame.heldWake?.conversationId;
            if (frame.failed !== undefined) {
                log(`the wake on ${what} failed: ${frame.failed}`);
            }
            if (conversationId !== undefined || frame.steered === true || frame.end === true) {
                return conversationId;
            }
        }
    } catch (error) {
        if (!signal.aborted) {
            log(`could not wake anyone on ${what}: ${errorMessage(error)}`);
        }
    }
    return undefined;
};

const answeredOr = async (answered: Response): Promise<Response> => {
    if (!answered.ok) {
        throw new Error(`the sandbox refused (${answered.status}): ${await wordsOf(answered)}`);
    }
    return answered;
};

const owedRow = ({ id, since, title, url, parameters, urgent }: OwedProblem): NonNullable<ExtensionOwedAnswer["owed"]>[number] => ({
    id,
    since,
    title,
    url,
    parameters: parameters === undefined ? undefined : [...parameters],
    urgent,
});

// A source that stands, and what it last said was owed, by id, for the one the daemon then opens.
interface Standing {
    readonly source: ProblemSource;
    listed: ReadonlyMap<string, OwedProblem>;
}

// `api.problems` for one extension, and what answers the daemon's `POST /problems/<id>` asks of it: undefined for a job no
// source with an `owed` stands for. A second source of the same job replaces the first.
export const createProblems = (id: string, daemon: Daemon, permissions: readonly string[], log: (message: string) => void) => {
    const sources = new Map<string, Standing>();
    return {
        source: (source: ProblemSource): ProblemDesk => {
            const standing: Standing = { source, listed: new Map() };
            sources.set(source.job, standing);
            return {
                start: async (problem, { as, ...press } = {}) => {
                    // allow(contract-paths): the permission the manifest is read for, not a route called here
                    if (!sandboxRouteAllowed(permissions, "POST", "/agent")) {
                        throw new Error(`extension "${id}" put an agent on a problem without declaring it: declare "POST /agent" in permissions.daemon in its manifest`);
                    }
                    const ask: ExtensionAttemptAsk = { job: source.job, problem, ...press };
                    const answered = await answeredOr(await postJson((as === undefined ? daemon : daemon.asCaller(as)).request, extensionAttemptsUrl(), ask));
                    return ExtensionAttemptSchema.parse(await answered.json());
                },
                owedChanged: () => {
                    postJson(daemon.request, extensionOwedUrl(), { job: source.job })
                        .then(answeredOr)
                        .catch((error: Error) => log(`the sandbox was not told which problems are owed an agent: ${errorMessage(error)}`));
                },
                wake: (message) => wakeOn(daemon, log, message),
                dispose: () => {
                    if (sources.get(source.job) === standing) {
                        sources.delete(source.job);
                    }
                },
            };
        },
        owed: ({ job, open }: ExtensionOwedAsk): Promise<ExtensionOwedAnswer> | undefined => {
            const standing = sources.get(job);
            if (standing?.source.owed === undefined) {
                return undefined;
            }
            const answer = async (): Promise<ExtensionOwedAnswer> => {
                if (open !== undefined) {
                    return { problem: await standing.listed.get(open)?.problem() };
                }
                const owed = (await standing.source.owed?.()) ?? [];
                standing.listed = new Map(owed.map((problem) => [problem.id, problem]));
                return { owed: owed.map(owedRow) };
            };
            return answer();
        },
    };
};
