import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import {
    REACH_CHECK as CHECK,
    REACH_PLAN_TTL_MS,
    type HostReach,
    type ReachFixInput,
    type ReachFixResult,
    type ReachOutcome,
    type ReachPlan,
    type ReachPlanInput,
} from "@intentic/sandbox-contract/schemas/host-reach";
import { ORPCError } from "@orpc/server";
import { audit } from "../device/audit.js";
import type { ServiceLink } from "../device/remote/remoted-service.js";
import { freshHostSettings, markIdleLockManaged, readHostSettings } from "./host-reach.js";
import { turnOffGnomeLock } from "./linux-reach.js";
import { buildReachPlan, type ReachWork } from "./reach-plan.js";
import { runWindowsAdmin, runWindowsUser } from "./windows-run.js";

interface HeldPlan {
    readonly link: string;
    readonly work: ReachWork;
    readonly expires: number;
    readonly timer: NodeJS.Timeout;
}

const plans = new Map<string, HeldPlan>();
let fixing = false;

export const reachPlan = async (input: ReachPlanInput, link: ServiceLink): Promise<ReachPlan> => {
    const settings = await readHostSettings(link).catch((error: unknown) => {
        link.log(`Could not read the computer's reachability settings: ${errorMessage(error).split("\n")[0] ?? ""}`);
        return undefined;
    });
    const kind = settings?.here.kind;
    if (settings?.reach === undefined || (kind !== "windows" && kind !== "linux")) {
        throw new ORPCError("PRECONDITION_FAILED", { message: "This device agent could not read the computer's reachability settings." });
    }
    const plan = randomUUID();
    const userSid = settings.here.kind === "windows" ? settings.here.reading.reach?.settings.userSid : undefined;
    const work = buildReachPlan({
        id: plan,
        requested: input.checks,
        checks: settings.reach.checks,
        kind,
        folder: join(tmpdir(), `intentic-reach-${plan}`),
        userSid: userSid ?? null,
    });
    const timer = setTimeout(() => plans.delete(plan), REACH_PLAN_TTL_MS);
    timer.unref();
    plans.set(plan, { link: link.sandboxUrl, work, expires: Date.now() + REACH_PLAN_TTL_MS, timer });
    return work.answer;
};

const runUser = async (work: ReachWork, log: ServiceLink["log"]): Promise<ReachOutcome[]> => {
    if (work.kind === "windows") {
        return await runWindowsUser(work, log);
    }
    if (!work.user.includes(CHECK.wakeLock)) {
        return [];
    }
    return (await turnOffGnomeLock())
        ? [{ id: CHECK.wakeLock, done: true }]
        : [{ id: CHECK.wakeLock, done: false, error: "GNOME could not turn off screen lock in the user's session." }];
};

const reconcile = (outcomes: readonly ReachOutcome[], reach: HostReach | undefined): ReachOutcome[] =>
    outcomes.map((outcome) => {
        const check = reach?.checks.find(({ id }) => id === outcome.id);
        if (!outcome.done || check?.state !== "risk") {
            return outcome;
        }
        // Display configuration and the login providers can take effect only at a later session transition.
        if (outcome.id === CHECK.lidScreen || outcome.id === CHECK.autoSignIn || outcome.id === CHECK.helloOnly) {
            return outcome;
        }
        const error =
            outcome.id === CHECK.idleLock
                ? "A Windows policy still sets the machine inactivity limit. Change that policy to turn off idle lock."
                : "The setting still shows a reachability risk after the change.";
        return { id: outcome.id, done: false, error };
    });

export const reachFix = async (input: ReachFixInput, link: ServiceLink): Promise<ReachFixResult> => {
    const held = plans.get(input.plan);
    if (held === undefined || held.link !== link.sandboxUrl || held.expires <= Date.now()) {
        throw new ORPCError("NOT_FOUND", { message: "This reachability plan is unknown or has expired. Request a new plan." });
    }
    if (fixing) {
        throw new ORPCError("CONFLICT", { message: "A reachability fix is already running on this computer." });
    }
    const { work } = held;
    if (work.answer.needsPassword && (input.password === undefined || input.password.includes("\0"))) {
        throw new ORPCError("BAD_REQUEST", { message: "Enter the password of the Windows account being set up." });
    }
    plans.delete(input.plan);
    clearTimeout(held.timer);
    fixing = true;
    try {
        const user = await runUser(work, link.log);
        const admin = await runWindowsAdmin(work, link, input.grant, input.password);
        const readings = await freshHostSettings(link);
        let reach = readings?.reach;
        const outcomes = reconcile([...user, ...admin.outcomes], reach);
        const idlePolicy = outcomes.find(({ id }) => id === CHECK.idleLock)?.error?.startsWith("A Windows policy") === true;
        if (idlePolicy && reach !== undefined) {
            reach = markIdleLockManaged(reach);
        }
        const restartNeeded = outcomes.some(({ id, done }) => done && (id === CHECK.helloOnly || id === CHECK.autoSignIn));
        await audit({
            tool: "reachFix",
            ok: outcomes.every(({ done }) => done),
            detail: `${URL.parse(link.sandboxUrl)?.host ?? "Sandbox"} changed reachability settings (${admin.elevation ?? "none"}): ${outcomes.map(({ id, done }) => `${id}=${done ? "done" : "failed"}`).join(", ")}`,
        });
        return { ...admin, outcomes, restartNeeded, ...(reach === undefined ? {} : { reach }) };
    } finally {
        fixing = false;
    }
};
