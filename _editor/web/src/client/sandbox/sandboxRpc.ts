import { GitViewQuerySchema, type GitView } from "@intentic/sandbox-contract/schemas/git/git-view";
import { errorMessage } from "@intentic/base/errors";
import { REQUEST_ID_HEADER, UNDERTAKING_HEADER } from "@intentic/sandbox-contract/protocol/headers";
import type { sandboxContract } from "@intentic/sandbox-contract";
import { type ClientContext, type ClientLink, createORPCClient, type InferClientInputs, type InferClientOutputs, ORPCError } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { OpenAPILink, type OpenAPILinkOptions } from "@orpc/openapi-client/fetch";
import { trackPerf } from "../../app/perf/perf";
import { answerParseOptions } from "./daemon/answerParse";
import { uuid } from "../../lib/uuid";
import { whenIdle } from "../../lib/whenIdle";
import { folderRefusal } from "./daemon/folderRefusal";
import { type DaemonSurfaceRecord, routeRefusalText, routeSurfaceOf, staleDaemonReason, supportsRouteAt } from "./useDaemonRoutes";
import { useSandbox } from "./useSandbox";
import { sandboxAuthenticatedFetch, SandboxUnaddressedError } from "./sandboxAuthFetch";
import { RefusalDataSchema, refusalText, SandboxHttpError, wordsOf } from "./sandboxHttpError";
import { currentSandboxTarget, type SandboxTarget, targetFor } from "./sandboxTarget";
import { type ContractModule, loadContract } from "./daemon/contract";
import { reasonOfAnswer } from "./access/accessReason";
import { accessWords } from "./access/accessWords";
import { refusedUnforeseen } from "./access/forecast";
import { connection } from "./wake/sandboxAway";

// The typed oRPC client for the sandbox daemons, the one way the app calls a contract procedure. A call's context
// aims and paces it; a refusal reads as a SandboxHttpError in the daemon's words, and an answer arrives parsed by the
// procedure's output schema. The raw sandboxClient remains for what the contract does not carry: bytes and uploads.

// How one call reaches its daemon, beside its input.
export interface SandboxCallContext {
    // Another sandbox by id; absent, or the active one's own id, means the active one, the same call either way. Only the active daemon's refusals get a route-drift reading:
    // this browser's fingerprint of its own daemon says nothing about another box's build.
    readonly at?: string | undefined;
    readonly gitView?: GitView | undefined;
    // Nobody is waiting (a fleet-wide poll): never raises a sign-in, and with no credential in hand fails the way an
    // unreachable box does.
    readonly background?: boolean;
    // `false` lifts the headers deadline for an answer that takes as long as the work it asks for (a land).
    readonly deadline?: false;
    // Told of every chunk of a streamed answer as it arrives, the daemon's keep-alives included. Those keep-alives are
    // comments the event iterator swallows, so a stream's frames alone cannot tell a quiet turn from a dead connection;
    // the bytes can.
    readonly heard?: () => void;
    // The record this call does the work of (a run's `OperationReport.undertaking`): the daemon holds it while it serves
    // the call and settles it with the call's end, where the route serves records; any other route leaves it unread.
    // Such a call is long work by its own word, so it waits for its answer as `deadline: false` does: the record, pushed
    // to every window, says whether it still goes.
    readonly undertaking?: string | undefined;
}

export type SandboxRpc = ContractRouterClient<typeof sandboxContract, SandboxCallContext>;

// A procedure by its route name (`git.log`), the name the daemon advertises and drift messages speak.
export type ProcedureName = { [G in keyof SandboxRpc & string]: `${G}.${keyof SandboxRpc[G] & string}` }[keyof SandboxRpc & string];
type ProcedureNamed<N extends ProcedureName> = N extends `${infer G extends keyof SandboxRpc}.${infer P}`
    ? P extends keyof SandboxRpc[G]
        ? SandboxRpc[G][P]
        : never
    : never;
export type ProcedureInput<N extends ProcedureName> = InferClientInputs<ProcedureNamed<N>>;
export type ProcedureOutput<N extends ProcedureName> = InferClientOutputs<ProcedureNamed<N>>;

// The sandbox a call is aimed elsewhere than the active one, or undefined for the active one: named by id or not at all,
// a call to the active sandbox is the same call (its target, its request id, its drift reading).
const elsewhere = ({ at }: SandboxCallContext): string | undefined => (at === undefined || at === useSandbox().activeSandboxId.value ? undefined : at);

// The daemon a call is aimed at, resolved per request so a sandbox switch or a relocated daemon applies to the very
// next call.
const targetOf = (context: SandboxCallContext): SandboxTarget => {
    const at = elsewhere(context);
    const target = at === undefined ? currentSandboxTarget() : targetFor(at);
    if (target === undefined) {
        throw new SandboxUnaddressedError();
    }
    return target;
};

// The body a refusal came with: a hand-written route's, arriving undecoded under `data.body`, or an oRPC handler's error,
// whose word for the reader is its message, with the fields its schema refused when that is what it refused.
const refusalBody = (error: ORPCError<string, unknown>): unknown => {
    const data = error.data as { readonly body?: unknown } | undefined;
    return data !== undefined && typeof data === `object` && `body` in data ? data.body : { message: error.message, data: error.data };
};

// An HTTP refusal as a SandboxHttpError, in the daemon's own words with what the active daemon's routes add to them
// (routeRefusalText), or, for an access refusal, the person's access in the app's words wherever its message is drawn,
// not the daemon's "maintainer access required" (access/accessWords.ts).
const daemonRefusal = (error: ORPCError<string, unknown>, route: string | undefined): SandboxHttpError => {
    const body = refusalBody(error);
    const said = wordsOf(body);
    const access = reasonOfAnswer(error.status, said);
    if (access !== undefined) {
        // The active daemon refused what the editor thought the person could do: its record of their access is stale.
        if (route !== undefined && said.predicted !== true) {
            refusedUnforeseen();
        }
        return new SandboxHttpError(error.status, accessWords(access).note, said);
    }
    const routes = route === undefined ? undefined : routeRefusalText(route, error.status, said);
    return new SandboxHttpError(error.status, routes ?? refusalText(error.status, said), said, RefusalDataSchema.safeParse(body).data?.data);
};

// What a failed call throws: a refusal (above), and anything that never got an answer (a dead tunnel, an abort) as it was.
const refusalOf = (error: unknown, route: string | undefined) => (error instanceof ORPCError ? daemonRefusal(error, route) : error);

/** The same answer, its body reporting each chunk to `heard` on the way through (SandboxCallContext.heard). */
const overheard = (response: Response, heard: () => void): Response => {
    if (response.body === null) {
        return response;
    }
    const body = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform: (chunk, stream) => {
                heard();
                stream.enqueue(chunk);
            },
        }),
    );
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
};

// Reaching the daemon, independent of caller: base, credentials, clock; shared by both clients below.
const linkOptions: OpenAPILinkOptions<SandboxCallContext> = {
    url: ({ context }) => targetOf(context).base,
    // Resolved per request, not captured at construction, so a fetch replaced later (a test stub, instrumentation)
    // still applies. Timed on the same rpc.request span as the raw client, session renewal included.
    fetch: (request, _init, { context }) => {
        // Correlates this call with the daemon's own http.request line; this sandbox's only, whose CORS accepts the header.
        const requestId = elsewhere(context) === undefined ? uuid() : undefined;
        const headers = new Headers(request.headers);
        if (requestId !== undefined) {
            headers.set(REQUEST_ID_HEADER, requestId);
        }
        if (context.undertaking !== undefined) {
            headers.set(UNDERTAKING_HEADER, context.undertaking);
        }
        const answer = trackPerf(`rpc.request`, { path: new URL(request.url).pathname, method: request.method, requestId }, () =>
            sandboxAuthenticatedFetch(new Request(request, { headers }), targetOf(context), {
                deadline: context.deadline !== false && context.undertaking === undefined,
                background: context.background === true,
            }),
        );
        const { heard } = context;
        return heard === undefined ? answer : answer.then((response) => overheard(response, heard));
    },
};

// AN ANSWER THE DAEMON HAS PARSED BY THIS VERY SCHEMA IS NOT PARSED AGAIN (2026-12-29). The daemon puts every answer
// through the procedure's output schema before it sends it, and its hello says which schema that was, by its prints
// (sandbox-contract protocol/routes.ts). Where they are this build's own, parsing here changes nothing and holds the
// thread the page is drawn on: a third of a second a frame for long transcripts, read again as each turn settles. Any
// other daemon's answer is parsed as before: older, newer, one that has not said, another sandbox's.
//
// This build's print of a route is worked out in an idle moment once the route has answered a second time, and its answers
// are parsed until it is there. All 800 at once held a page for a second or more, for a page that calls a few dozen.
type RoutePrint = NonNullable<DaemonSurfaceRecord[`prints`]>[string];

// allow(module-state): facts of this build, the same for every sandbox the window shows
const ownPrints = new Map<string, RoutePrint>();
const answeredOnce = new Set<string>();
const printAsked = new Set<string>();

const workOutPrint = async (contract: ContractModule, path: readonly string[]): Promise<void> => {
    const { routePrintsOf } = await import(`@intentic/sandbox-contract/protocol/routes`);
    const [group = ``, name = ``] = path;
    // SAFETY: the contract is groups of procedures, read by name here as sandboxAnswerSchema reads it.
    const procedure = (contract.sandboxContract as Readonly<Record<string, Readonly<Record<string, unknown>>>>)[group]?.[name];
    const route = path.join(`.`);
    const print = routePrintsOf({ [group]: { [name]: procedure } }, {})[route];
    if (print !== undefined) {
        ownPrints.set(route, print);
    }
};

const ownPrintOf = (contract: ContractModule, path: readonly string[]): RoutePrint | undefined => {
    const route = path.join(`.`);
    if (!answeredOnce.has(route)) {
        answeredOnce.add(route);
    } else if (!printAsked.has(route)) {
        printAsked.add(route);
        // one that cannot be worked out (its chunk did not come) leaves the route's answers parsed.
        whenIdle(() => void workOutPrint(contract, path).catch(() => undefined));
    }
    return ownPrints.get(route);
};

// The print the active daemon gives a route while its stream is up; none for a call aimed at another sandbox. A daemon
// whose stream dropped may come back as another build, which its next hello says.
const printGiven = (path: readonly string[], context: SandboxCallContext): RoutePrint | undefined => {
    const active = useSandbox().activeSandboxId.value;
    return active === undefined || elsewhere(context) !== undefined || connection.value.phase !== `online`
        ? undefined
        : routeSurfaceOf(active)?.prints?.[path.join(`.`)];
};

// Every answer as the app reads it, for its own client and each extension's alike: a refusal becomes a
// SandboxHttpError in the daemon's words, and what arrived is parsed by the procedure's output schema, interpreted
// until the route turns out to be hot (daemon/answerParse.ts), unless the daemon has parsed it by that schema (above).
const answered: NonNullable<OpenAPILinkOptions<SandboxCallContext>[`interceptors`]>[number] = async ({ path, context, next }) => {
    const given = printGiven(path, context);
    const answer = await next().catch((error: unknown) => {
        throw refusalOf(error, elsewhere(context) === undefined ? path.join(`.`) : undefined);
    });
    const contract = await loadContract();
    const schema = contract.sandboxAnswerSchema(path);
    if (schema === undefined) {
        return answer;
    }
    // The very print given before the call: a switch or a new hello since then means another daemon may have answered.
    if (given !== undefined && given === printGiven(path, context)) {
        const own = ownPrintOf(contract, path);
        if (own?.[0] === given[0] && own[1] === given[1]) {
            return answer;
        }
    }
    return schema.parse(answer, answerParseOptions(path.join(`.`)));
};

// A link over the contract that is still loading (daemon/contract.ts): each call waits for it, which at the start is the import
// main.ts already began and after that a settled promise, then goes through one OpenAPILink built from it, the link a
// static import of the contract would have built.
const onceLoaded = <T extends ClientContext>(build: (contract: ContractModule) => ClientLink<T>): ClientLink<T> => {
    let link: ClientLink<T> | undefined;
    return {
        call: async (path, input, options) => {
            link ??= build(await loadContract());
            // A folder window's sidecar serves the few routes its hello lists: any other is refused here, unsent
            // (daemon/folderRefusal.ts). Only for the active one: a call aimed at another sandbox is that sandbox's to answer.
            // SAFETY: every client built here carries a SandboxCallContext, as `gitView` below.
            const lacking = elsewhere(options.context as SandboxCallContext) === undefined ? folderRefusal(path.join(`.`)) : undefined;
            if (lacking !== undefined) {
                throw lacking;
            }
            if (path[0] !== `git`) { return link.call(path, input, options); }
            const scoped = GitViewQuerySchema.loose().parse(input ?? {});
            // SAFETY: every client built here carries a SandboxCallContext, whose gitView is a GitView or absent.
            scoped.view = (options.context[`gitView`] as GitView | undefined) ?? scoped.view;
            const view = scoped.view;
            // Asked of the daemon the call is aimed at, not the active one.
            // SAFETY: every client built here carries a SandboxCallContext, as `gitView` above.
            const aimedAt = elsewhere(options.context as SandboxCallContext);
            if ((view?.agent !== undefined || view?.branch !== undefined) && !supportsRouteAt(aimedAt, `git.viewChanges`)) {
                throw new Error(`This sandbox needs an update before Git can operate in a selected checkout.`);
            }
            return link.call(path, view === undefined ? input : scoped, options);
        },
    };
};

// The app's own client, ungated, since the app is the host itself.
export const sandboxRpc: SandboxRpc = createORPCClient(
    onceLoaded((contract) => new OpenAPILink(contract.sandboxContract, { ...linkOptions, interceptors: [answered] })),
);

// One client per extension, gated at the procedure rather than the request: the gate sees the named procedure
// and input directly, and throws to refuse before anything is sent. It is handed the contract the call is made against,
// which by then has loaded, to read the procedure's route off. A procedure the active daemon's hello says it lacks is
// refused here too, as the 404 it would answer, in the same words: a first-party extension is compiled into this build
// and activates on a sandbox whose image predates it (loader.ts, loadUnlisted), so its badge timer would otherwise ask
// an older daemon for a route it has never had on every tick.
export const gatedSandboxRpc = (
    gate: (procedure: readonly string[], input: unknown, contract: ContractModule) => void,
): ContractRouterClient<typeof sandboxContract> =>
    createORPCClient(
        onceLoaded(
            (contract) =>
                new OpenAPILink(contract.sandboxContract, {
                    ...linkOptions,
                    interceptors: [
                        ({ path, input, next }) => {
                            gate(path, input, contract);
                            const stale = staleDaemonReason(path.join(`.`));
                            if (stale !== undefined) {
                                throw new SandboxHttpError(404, stale);
                            }
                            return next();
                        },
                        answered,
                    ],
                }),
        ),
    );

// The HTTP status behind a failed call, or undefined when it never got an answer (DNS, TLS, a dead tunnel, an
// abort). A streamed answer's own failure arrives mid-stream as an ORPCError, past the refusal translation above.
export const daemonErrorStatus = (error: unknown): number | undefined => {
    if (error instanceof ORPCError) {
        return error.status;
    }
    if (typeof error === `object` && error !== null && `status` in error && typeof error.status === `number`) {
        return error.status;
    }
    return undefined;
};

// The daemon's user-facing text for a failed call: oRPC handlers put it on the error's own message; hand-written
// routes answer `{ error }`.
export const daemonErrorMessage = (error: unknown): string =>
    error instanceof ORPCError ? refusalText(error.status, wordsOf(refusalBody(error))) : errorMessage(error);
