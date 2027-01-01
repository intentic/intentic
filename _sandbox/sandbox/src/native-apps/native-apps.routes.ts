import { nativeAppsContract } from "@intentic/sandbox-contract/contracts/native-apps.contract";
import type { AppFixPress, AppJobPhase, AppsState } from "@intentic/sandbox-contract/schemas/native-apps";
import { FIX_JOB } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { callerEmail, requireMaintainer } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import { assertionOfRequest } from "../extensions/backend/caller-assertion.js";
import { pressedFix } from "../extensions/problems/problems.routes.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { stopWindow } from "./desktop-quit.js";
import { fileInstallsOf } from "../needs/app-installers/file-installs-here.js";
import { type NativeApps, nativeAppsOf } from "./native-apps.js";
import { AppRefusal, type AppRefusalKind, type FixStarter } from "./source.js";

// The `nativeApps` routes (contracts/native-apps.contract.ts): GET /apps from every source at once, and each press handed
// to the source that offered what it names (native-apps.ts). Every press that changes something publishes the `apps`
// domain, so an open Apps view reads again at once. While any job has not ended, a read publishes it again a moment
// later, so an open view follows a job's bytes and phases without any source pushing them (an extension's backend has
// no way to); nobody reading, nothing is read.

const ERROR_CODE = {
    unknown: "NOT_FOUND",
    refused: "PRECONDITION_FAILED",
    invalid: "BAD_REQUEST",
    failed: "BAD_GATEWAY",
} as const satisfies Record<AppRefusalKind, string>;

const answering = async <T>(press: () => Promise<T>, changes = true): Promise<T> => {
    try {
        const answer = await press();
        if (changes) {
            publishRuntimeChange("apps");
        }
        return answer;
    } catch (error) {
        if (error instanceof AppRefusal) {
            throw new ORPCError(ERROR_CODE[error.kind], { message: error.message });
        }
        throw error;
    }
};

const MOVING: ReadonlySet<AppJobPhase> = new Set(["queued", "download", "setup", "install", "waiting"]);
const FOLLOW_MS = 1500;
let following: ReturnType<typeof setTimeout> | undefined;

const followMoving = (state: AppsState): AppsState => {
    if (following === undefined && state.jobs.some((job) => MOVING.has(job.phase))) {
        following = setTimeout(() => {
            following = undefined;
            publishRuntimeChange("apps");
        }, FOLLOW_MS);
        following.unref();
    }
    return state;
};

// Installing, removing and lifting change what this sandbox is made of (an Install press approves the environment
// change itself) or act on a computer: a person's own press, as for /environment/approve and the devices routes. Every
// machine credential (panel, agent, extension, control) is refused, whoever's session it rides.
const PRESS_REFUSAL = "Only someone signed in with Full access may install or remove apps.";

const refusedWithout = (what: string): never => {
    throw new AppRefusal("invalid", `This source cannot ${what}.`);
};

export const createNativeAppsRoutes = (services: Services, apps: NativeApps = nativeAppsOf(services)) => {
    const i = implement(nativeAppsContract).$context<OrpcContext>();
    const files = fileInstallsOf(services, apps);
    const putAgentOn = pressedFix(services);
    // The agent a Fix press puts on a failure, or the one already on it.
    const fixStarter =
        (context: OrpcContext, press: AppFixPress): FixStarter =>
        async (failure) => {
            const attempt = await putAgentOn(context, failure, FIX_JOB, press);
            if (attempt.kind === "refused") {
                throw new AppRefusal("failed", attempt.reason);
            }
            return { conversation: attempt.conversationId };
        };
    return {
        state: i.state.handler(async () => followMoving(files.over(await apps.state()))),
        install: i.install.handler(({ input, context }) =>
            answering(async () => {
                await requireMaintainer(services, context.headers, PRESS_REFUSAL);
                return (await apps.source(input.source)).install(input);
            }),
        ),
        file: i.file.handler(({ input }) => answering(() => files.read(input.path), false)),
        installFile: i.installFile.handler(({ input, context }) =>
            answering(async () => {
                await requireMaintainer(services, context.headers, PRESS_REFUSAL);
                return await files.install(input, await callerEmail(services, context.headers));
            }),
        ),
        open: i.open.handler(({ input }) => answering(async () => (await apps.sourceOfKey(input)).open(input))),
        stop: i.stop.handler(({ input }) =>
            answering(async () => {
                if ("window" in input) {
                    return stopWindow(input);
                }
                const source = await apps.sourceOfKey(input);
                return source.stop === undefined ? refusedWithout("quit an app") : source.stop(input);
            }),
        ),
        remove: i.remove.handler(({ input, context }) =>
            answering(async () => {
                await requireMaintainer(services, context.headers, PRESS_REFUSAL);
                return (await apps.sourceOfKey(input)).remove(input);
            }),
        ),
        cancel: i.cancel.handler(({ input, context }) =>
            answering(async () => {
                await requireMaintainer(services, context.headers, PRESS_REFUSAL);
                if (!(await files.cancel(input))) {
                    await (await apps.source(input.source)).cancel(input);
                }
                return { ok: true } as const;
            }),
        ),
        lift: i.lift.handler(({ input, context }) =>
            answering(async () => {
                await requireMaintainer(services, context.headers, PRESS_REFUSAL);
                const source = await apps.source(input.source);
                // A source that asks for nothing itself leaves it to the view, which opens where the lift's kind is
                // granted (Environment, Devices, a capability's card).
                return source.lift === undefined ? {} : source.lift(input);
            }),
        ),
        archive: i.archive.handler(({ input }) =>
            answering(async () => {
                const source = await apps.source("debian");
                if (source.archive === undefined) {
                    throw new AppRefusal("invalid", "This sandbox has no Debian app list.");
                }
                return source.archive(input);
            }, false),
        ),
        fix: i.fix.handler(({ input, context }) =>
            answering(async () => {
                const job = "job" in input ? files.behind(input.job) : undefined;
                const asked = "job" in input && job !== undefined ? { ...input, job } : input;
                const source = "job" in asked ? await apps.source(asked.job.source) : await apps.sourceOfKey(asked);
                return source.fix === undefined ? refusedWithout("start an agent on this") : source.fix(asked, fixStarter(context, input), (extension) => assertionOfRequest(services, extension, context));
            }, false),
        ),
    };
};
