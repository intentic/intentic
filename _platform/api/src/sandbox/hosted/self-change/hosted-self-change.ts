import type { HostedSelfChangeBody, HostedSelfChanged } from "@intentic/api-contract/ingress";
import type { HostedMachine, PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Logger } from "pino";
import type { Config } from "../../../config.js";
import { ingressServer } from "../../../ingress.js";
import { openStretchOrStop, restartOrRebuild, stopForChange } from "../../hosted-changes.js";
import { hoursSpent } from "../../hosted-refusals.js";
import { assertHostedStanding, HostedSuspended } from "../abuse/hosted-standing.js";
import { rebuildOnNewBase } from "../build/base-rebuild.js";
import { HostedBuildRefused, type HostedBuildRefusal, hostedBuildStatus, requestHostedBuild } from "../build/hosted-build.js";
import { digestIn, resolveHostedImage } from "../build/hosted-image.js";
import { HostedImageKept, runningImageOf } from "../gate/state-gate.js";
import { hostedEnabled } from "../hosted.js";
import { type HostedBudget, hostedBudgetOf } from "../hosted-usage.js";

/* A HOSTED SANDBOX CHANGING ITSELF ONCE IT IS IDLE (2026-12-19), the counterpart of what a connected device does for a
 * sandbox on its owner's own computer: the daemon waits for the quiet moment (its update when quiet, its rebuild when
 * idle), then asks here under its connect token. Every limit the owner's press meets holds: the owner's standing, their
 * hours, their build allowance and the state gate. A sandbox can only change itself, never another, and only onto what
 * the platform offers (the image it serves today) or a recipe it re-hashes and lints as for the owner's press.
 * - `update` on a stock machine: answered first, then the machine is stopped and started on today's image, as the
 *   owner's Restart and update. Refused before anything is stopped when it already runs that image (or the owner went
 *   back from it), so a daemon that reads a newer release than this platform serves never restarts for nothing.
 * - `update` on a machine with an environment: that environment rebuilt on today's base (a build, then the swap), as
 *   the owner's restart starts in the background; refused when the base has not moved.
 * - `rebuild`: the approved environment built and swapped in, as the owner's Rebuild now.
 * `hostedSelfBuild` is the build's state, for the daemon to follow it to its end. */

// A beat between the answer and the stop, so the answer is on its way down the tunnel before the machine goes.
const STOP_AFTER_MS = 2_000;

// Each build refusal as this route answers it (hosted-refusals.ts maps the same codes for the owner's press).
const BUILD_STATUS = {
    off: 404,
    "no-machine": 404,
    mismatch: 409,
    invalid: 400,
    busy: 429,
    daily: 429,
    ceiling: 429,
    budget: 402,
    capacity: 503,
} as const satisfies Record<HostedBuildRefusal, ContentfulStatusCode>;

// What a change comes to: the answer the daemon follows, or a refusal in words with the status it is sent with.
type SelfChangeOutcome = { readonly changed: HostedSelfChanged } | { readonly status: ContentfulStatusCode; readonly refusal: string };

const refusal = (status: ContentfulStatusCode, words: string): SelfChangeOutcome => ({ status, refusal: words });

interface SelfSandbox {
    readonly id: string;
    readonly ownerId: string;
    readonly token: string;
    readonly owner: { readonly id: string; readonly email: string };
    readonly hosted: HostedMachine;
}

export interface HostedSelfChangeDeps {
    readonly prisma: PrismaClient;
    readonly config: Config;
    readonly logger: Logger;
    // The steps, each the one the owner's press takes; replaced in tests.
    readonly build?: typeof requestHostedBuild;
    readonly rebuildOnBase?: typeof rebuildOnNewBase;
    // The owner's standing (throws HostedSuspended) and the hours this machine spends.
    readonly standing?: (ownerId: string) => Promise<void>;
    readonly budget?: (sandbox: { sandboxId: string; ownerId: string }) => Promise<HostedBudget>;
    // Whether a stock machine already runs the image the platform offers today (or the owner went back from it).
    readonly onNewest?: (hosted: HostedMachine) => Promise<boolean>;
    // The restart itself, after the answer; never awaited by the request.
    readonly restart?: (sandbox: SelfSandbox) => Promise<void>;
    // Schedules the restart once the answer is on its way.
    readonly later?: (task: () => void) => void;
}

// Whether a restart would move this stock machine anywhere: undefined digests (a registry that will not say) read as
// "it may", and the restart's own gate decides.
const stockOnNewest = (config: Config, logger: Logger) => async (hosted: HostedMachine): Promise<boolean> => {
    const today = digestIn(await resolveHostedImage(config, logger));
    if (today === undefined) {
        return false;
    }
    if (today === (hosted.skippedDigest ?? null)) {
        return true;
    }
    return digestIn(await runningImageOf(config, hosted)) === today;
};

// The owner's Restart and update, for a sandbox that asked for it itself: stop, refresh onto today's image, start, the
// stretch metered. Its failures are logged: the daemon that asked is down by now, and a machine left stopped is woken by
// the next browser as after any stop.
const restartSelf = (deps: Pick<HostedSelfChangeDeps, "prisma" | "config" | "logger">) => async (sandbox: SelfSandbox): Promise<void> => {
    const context = { prisma: deps.prisma, config: deps.config, logger: deps.logger };
    const { hosted } = sandbox;
    try {
        const args = await stopForChange(context, { sandbox, hosted, user: { email: sandbox.owner.email } }, `self-update`);
        const rebuilt = await restartOrRebuild(context, args, hosted, sandbox.ownerId);
        if (!rebuilt) {
            await openStretchOrStop(context, hosted, sandbox.ownerId);
        }
        deps.logger.info({ app: hosted.appName, sandboxId: sandbox.id }, `hosted self-update: the sandbox restarted onto today's image`);
    } catch (error) {
        if (error instanceof HostedImageKept) {
            if (error.running) {
                await openStretchOrStop(context, hosted, sandbox.ownerId).catch((stretch: Error) =>
                    deps.logger.error({ err: stretch, app: hosted.appName }, `hosted self-update: metering the kept version failed`),
                );
            }
            deps.logger.warn({ app: hosted.appName, sandboxId: sandbox.id, reason: error.message }, `hosted self-update: the machine kept its version`);
            return;
        }
        deps.logger.error({ err: error, app: hosted.appName, sandboxId: sandbox.id }, `hosted self-update: the restart failed`);
    }
};

// The hosted sandbox a connect token is, with its owner; undefined for any other token.
const hostedSelfOf =
    (prisma: PrismaClient) =>
    async (token: string): Promise<SelfSandbox | undefined> => {
        const row = await prisma.sandbox.findFirst({
            where: { tokenDigest: sha256Hex(token), removedAt: null, hosted: { isNot: null } },
            include: { hosted: true, owner: { select: { id: true, email: true } } },
        });
        if (row === null || row.hosted === null) {
            return undefined;
        }
        return { id: row.id, ownerId: row.ownerId, token: row.token, owner: { id: row.owner.id, email: row.owner.email.toLowerCase() }, hosted: row.hosted };
    };

export const hostedSelfChangeRoutes = (deps: HostedSelfChangeDeps) => {
    const { prisma, config, logger } = deps;
    const build = deps.build ?? requestHostedBuild;
    const rebuildOnBase = deps.rebuildOnBase ?? rebuildOnNewBase;
    const standing = deps.standing ?? ((ownerId: string) => assertHostedStanding(prisma, config, ownerId));
    const budgetOf = deps.budget ?? ((machine: { sandboxId: string; ownerId: string }) => hostedBudgetOf(prisma, config, machine));
    const onNewest = deps.onNewest ?? stockOnNewest(config, logger);
    const restart = deps.restart ?? restartSelf(deps);
    const later = deps.later ?? ((task: () => void) => void setTimeout(task, STOP_AFTER_MS).unref());
    const app = new Hono<{ Variables: { logger: Logger } }>();
    const serve = ingressServer(app);

    const selfOf = hostedSelfOf(prisma);

    // An update: an environment is rebuilt on the new base rather than restarted on the old one, since a restart keeps
    // the overlay; a stock machine restarts onto today's image, once the answer is on its way.
    const update = async (sandbox: SelfSandbox): Promise<SelfChangeOutcome> => {
        if (sandbox.hosted.image !== null && sandbox.hosted.environmentHash !== null) {
            const started = await rebuildOnBase(prisma, config, logger, sandbox.hosted, sandbox.owner, `sandbox`);
            return started === undefined
                ? refusal(409, `this sandbox's environment is already built on the newest image intentic offers`)
                : { changed: { ok: true, change: `build`, build: started } };
        }
        if (await onNewest(sandbox.hosted)) {
            return refusal(409, `this sandbox already runs the newest image intentic offers`);
        }
        // Asked before the stop, so hours spent are said rather than leaving the machine stopped.
        const budget = await budgetOf({ sandboxId: sandbox.id, ownerId: sandbox.ownerId });
        if (budget.metered && budget.remainingMinutes === 0) {
            return refusal(402, hoursSpent(budget, `owner`));
        }
        logger.info({ sandboxId: sandbox.id, app: sandbox.hosted.appName }, `hosted self-change: the sandbox is idle and restarts onto today's image`);
        later(() => void restart(sandbox));
        return { changed: { ok: true, change: `restart` } };
    };

    const change = async (sandbox: SelfSandbox, body: HostedSelfChangeBody): Promise<SelfChangeOutcome> => {
        await standing(sandbox.ownerId);
        if (body.op === `update`) {
            return update(sandbox);
        }
        const request = { sandboxId: sandbox.id, ownerId: sandbox.owner.id, ownerEmail: sandbox.owner.email, requestedBy: `sandbox` };
        const started = await build(prisma, config, logger, { ...request, hash: body.hash, content: body.content });
        logger.info({ sandboxId: sandbox.id, hash: body.hash }, `hosted self-change: the sandbox asked for its approved environment once idle`);
        return { changed: { ok: true, change: `build`, build: started } };
    };

    // The owner's limits in the words their press meets; anything else is logged and said as it came.
    const failureOf = (sandbox: SelfSandbox, error: unknown): SelfChangeOutcome => {
        if (error instanceof HostedSuspended) {
            return refusal(403, error.message);
        }
        if (error instanceof HostedBuildRefused) {
            return refusal(BUILD_STATUS[error.code], error.message);
        }
        logger.error({ err: error, sandboxId: sandbox.id }, `hosted self-change: the change could not be started`);
        return refusal(502, error instanceof Error ? error.message : `the change could not be started`);
    };

    serve(`hostedSelfChange`, async (_c, kit) => {
        if (kit.connectToken === undefined) {
            return kit.refuse(400, `missing token`);
        }
        const body = await kit.body();
        if (body === undefined) {
            return kit.refuse(400, `expected { op: "update" } or { op: "rebuild", hash, content }`);
        }
        if (!hostedEnabled(config)) {
            return kit.refuse(503, `hosted sandboxes are not enabled on this platform`);
        }
        const sandbox = await selfOf(kit.connectToken);
        if (sandbox === undefined) {
            return kit.refuse(404, `unknown hosted sandbox`);
        }
        const outcome = await change(sandbox, body).catch((error: unknown) => failureOf(sandbox, error));
        return `changed` in outcome ? kit.answer(outcome.changed) : kit.refuse(outcome.status, outcome.refusal);
    });

    serve(`hostedSelfBuild`, async (_c, kit) => {
        if (kit.connectToken === undefined) {
            return kit.refuse(400, `missing token`);
        }
        const sandbox = await selfOf(kit.connectToken);
        if (sandbox === undefined) {
            return kit.refuse(404, `unknown hosted sandbox`);
        }
        return kit.answer(await hostedBuildStatus(prisma, sandbox.hosted.id));
    });

    return app;
};
