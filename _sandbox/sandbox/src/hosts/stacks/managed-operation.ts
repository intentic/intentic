import { sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type {
    DeviceStackManagedDeployResult,
    ManagedOperationInput,
    ManagedOperationResult,
    StackOperation,
    StackOperationAnswer,
    StackOperationAsk,
} from "@intentic/sandbox-contract/schemas/device-stacks";
import { ORPCError } from "@orpc/server";
import { DEVICE_ANSWER_MARGIN_MS, QUICK_CALL_MS } from "../../peers/device-call-deadline.js";
import type { HostClient } from "../host-peer.js";
import { changingStacks, type ManagedStackDeploy, managedStackClient, stagedDeploy, type StackServices } from "./device-stacks.js";

/* A MANAGED DEPLOY THE COMPUTER CARRIES OUT WHOLE (2026-12-31, schemas/device-stacks.ts StackOperationAskSchema): this
   sandbox decides everything first (managed-deploy.ts), hands it over in one call, and from then on only asks how it
   stands. What becomes of the deploy no longer hangs on this daemon, the link, or the extension that asked:

     start    asks for the operation by its id before anything else, so one the computer already has is joined and never
              handed over twice; then decides, carries the tree and hands it over
     follow   asks how it stands. `unknown` is the computer's word that it holds none by that id: it never arrived, or the
              agent stopped before it had changed anything, and forgot it with the secrets it carried. The caller hands it
              over again under the same id.
     collect  the caller has kept how it ended, so the computer may forget it

   Each answers within about a minute, sooner when it is over or has begun to go back, so a caller that is restarted loses
   a minute's wait and nothing else. A link that drops under a call is waited for inside it. */

// How long one call waits for the operation to be over, how long the computer waits for something to change before it
// answers a read, and the pause before a computer that did not answer is asked again.
export interface OperationPace {
    readonly callMs: number;
    readonly readSeconds: number;
    readonly retryMs: number;
}
const PACE: OperationPace = { callMs: 60_000, readSeconds: 20, retryMs: 2_000 };

// A deploy handed over with no time limit of its own gets what one driven from here had: the hub's ceiling on one call,
// less the time to answer.
const LIMIT_S = 14 * 60;

export interface OperatedDeps {
    readonly device: StackServices;
    readonly pace?: OperationPace | undefined;
    // Everything decided and rendered, or its refusal; asked only when the operation is to be handed over.
    readonly ready: () => Promise<{ readonly deploy: ManagedStackDeploy; readonly secretMarks: Readonly<Record<string, string>>; readonly mask: (text: string) => string }>;
    readonly maskOfFollowed: () => Promise<(text: string) => string>;
}

export interface OperatedInput {
    // The device's connection key, as the hub keys it.
    readonly device: string;
    readonly stack: string;
    readonly commit: string | undefined;
    readonly secretNames: readonly string[];
    readonly operation: ManagedOperationInput;
}

// What the computer answered, or that nothing came back: the link dropped, or the agent went away under the call.
type Reply = StackOperationAnswer | "silent";

// A refusal is the computer's word, and is thrown; anything else that went wrong is the link.
const isRefusal = (error: unknown): error is ORPCError<string, unknown> => error instanceof ORPCError && (error.code === "FORBIDDEN" || error.code === "BAD_REQUEST");

const asked = async (client: HostClient, ask: StackOperationAsk, deadlineMs: number): Promise<Reply> => {
    try {
        return await client.stackOperation(ask, { signal: AbortSignal.timeout(deadlineMs) });
    } catch (error) {
        if (isRefusal(error)) {
            throw new ORPCError(error.code === "FORBIDDEN" ? "FORBIDDEN" : "BAD_REQUEST", { message: errorMessage(error) });
        }
        return "silent";
    }
};

const noAnswer = (device: string, message: string): ORPCError<string, unknown> => new ORPCError("BAD_GATEWAY", { message: `"${device}" ${message}` });

// The client while the computer is there; undefined while it is away, which a wait outlasts.
const connected = (device: StackServices, id: string): HostClient | undefined => (device.hostHub.online(id) ? device.hostHub.client(id) : undefined);

// How the operation stands once it is over, has begun to go back, or the call has waited long enough: the last thing the
// computer said, "forgotten" when it says it holds none, and "silent" when it said nothing at all.
const followed = async (deps: OperatedDeps, { device, stack, operation }: OperatedInput, known: StackOperation | undefined): Promise<StackOperation | "forgotten" | "silent"> => {
    const { callMs, readSeconds, retryMs } = deps.pace ?? PACE;
    const until = performance.now() + callMs;
    let stands = known;
    // allow(product-polling): each read is held by the computer until something changes; the pause is only for a link that is down
    while (stands === undefined || (stands.endedAt === undefined && stands.state === (known?.state ?? "running"))) {
        const left = until - performance.now();
        if (left <= 0) {
            return stands ?? "silent";
        }
        const client = connected(deps.device, device);
        const waitSeconds = Math.min(readSeconds, Math.ceil(left / 1000));
        const wait = stands === undefined ? {} : { seen: stands.revision, waitSeconds };
        const reply = client === undefined ? "silent" : await asked(client, { op: "read", id: operation.id, name: stack, ...wait }, waitSeconds * 1000 + DEVICE_ANSWER_MARGIN_MS);
        if (reply === "silent") {
            await sleep(Math.min(retryMs, left));
            continue;
        }
        if (reply.operation === undefined) {
            return "forgotten";
        }
        stands = reply.operation;
    }
    return stands;
};

// How the computer stands to this operation, asked before anything is decided.
const lookedUp = async (deps: OperatedDeps, { device, stack, operation }: OperatedInput): Promise<StackOperation | undefined> => {
    const reply = await asked(managedStackClient(deps.device, device), { op: "read", id: operation.id, name: stack }, QUICK_CALL_MS);
    if (reply === "silent") {
        throw noAnswer(device, `did not say how the deploy "${operation.id}" stands there: the link to it dropped.`);
    }
    return reply.operation;
};

const handedOver = async (deps: OperatedDeps, { operation }: OperatedInput, { deploy, secretMarks }: Awaited<ReturnType<OperatedDeps["ready"]>>): Promise<StackOperation | undefined> => {
    const { client, args } = await stagedDeploy(deps.device, deploy);
    const reply = await asked(
        client,
        { op: "begin", id: operation.id, deploy: args, ...(operation.back === undefined ? {} : { back: operation.back }), limitSeconds: operation.limitSeconds ?? LIMIT_S, secretMarks },
        QUICK_CALL_MS,
    );
    // With no answer it may have arrived or not: the computer is asked for it by its id, never sent it twice from here.
    return reply === "silent" ? undefined : reply.operation;
};

const collected = async (deps: OperatedDeps, { device, stack, operation }: OperatedInput): Promise<void> => {
    let reply: Reply;
    try {
        reply = await asked(managedStackClient(deps.device, device), { op: "collect", id: operation.id, name: stack }, QUICK_CALL_MS);
    } catch (error) {
        // The computer's one refusal here: it is not over yet.
        throw isRefusal(error) ? new ORPCError("CONFLICT", { message: errorMessage(error) }) : error;
    }
    if (reply === "silent") {
        throw noAnswer(device, `did not answer that the deploy "${operation.id}" was collected: ask again.`);
    }
};

const answerOf = (input: OperatedInput, stands: StackOperation, mask: (text: string) => string): DeviceStackManagedDeployResult => {
    const { digests, envDigest, healthySeconds, back } = stands;
    const operation: ManagedOperationResult = {
        id: stands.id,
        state: stands.state,
        step: stands.step,
        ...(stands.error === undefined ? {} : { error: mask(stands.error) }),
        ...(back === undefined ? {} : { back: { ...back, ...(back.output === undefined ? {} : { output: mask(back.output) }), ...(back.error === undefined ? {} : { error: mask(back.error) }) } }),
    };
    return {
        stack: input.stack,
        commit: stands.commit,
        path: stands.path,
        output: mask(stands.output),
        ...(digests === undefined ? {} : { digests }),
        ...(envDigest === undefined ? {} : { envDigest }),
        ...(healthySeconds === undefined ? {} : { healthySeconds }),
        secretNames: [...input.secretNames],
        // As they were when it was handed over: the store may hold other values by now.
        secretMarks: stands.secretMarks ?? {},
        operation,
    };
};

const without = (input: OperatedInput, state: "unknown" | "collected"): DeviceStackManagedDeployResult => ({
    stack: input.stack,
    commit: input.commit ?? "",
    path: "",
    output: "",
    secretNames: [...input.secretNames],
    secretMarks: {},
    operation: { id: input.operation.id, state },
});

/** One managed deploy as an operation of the computer's own: handed over, followed or let go, as the caller asks. */
export const operated = async (deps: OperatedDeps, input: OperatedInput): Promise<DeviceStackManagedDeployResult> => {
    const { device, operation } = input;
    if (operation.ask === "collect") {
        await collected(deps, input);
        return without(input, "collected");
    }
    const known = await lookedUp(deps, input);
    if (known === undefined && operation.ask === "follow") {
        return without(input, "unknown");
    }
    return await changingStacks(deps.device, device, async () => {
        const decided = known === undefined ? await deps.ready() : undefined;
        const taken = decided === undefined ? known : await handedOver(deps, input, decided);
        const stands = await followed(deps, input, taken);
        if (stands === "forgotten") {
            return without(input, "unknown");
        }
        if (stands === "silent") {
            throw noAnswer(device, `was handed the deploy "${operation.id}" and has not answered since: it may be carrying it out. Ask how it stands before anything else is deployed there.`);
        }
        return answerOf(input, stands, decided?.mask ?? (await deps.maskOfFollowed()));
    });
};
