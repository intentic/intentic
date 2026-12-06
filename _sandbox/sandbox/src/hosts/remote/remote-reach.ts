import { errorMessage } from "@intentic/base/errors";
import type { ReachFixRequest, ReachFixResult } from "@intentic/sandbox-contract/schemas/host-reach";
import { DEVICE_FEATURE_ADMIN_RUN, DEVICE_FEATURE_REACH, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import { ORPCError } from "@orpc/server";
import type { Services } from "../../composition.js";
import { DEVICE_CALL_CEILING_MS } from "../../peers/device-call-deadline.js";
import { grantForAdminCommand } from "../admin/host-admin-ask.js";
import { refreshFactsNow } from "../device-facts-refresh.js";
import type { RemoteCaller } from "./remote-access.js";

export type ReachServices = Pick<Services, "hostHub" | "sandboxKeyringKeys" | "audit" | "logger">;

const conflict = (message: string) => new ORPCError("CONFLICT", { message });

export const fixReach = async (services: ReachServices, input: ReachFixRequest, caller: RemoteCaller): Promise<ReachFixResult> => {
    if (!caller.full) {
        throw new ORPCError("FORBIDDEN", { message: "Only someone with Full access can change a computer's remote access settings." });
    }

    const { device, checks, password } = input;
    const record = (outcome: string, outcomes?: ReachFixResult["outcomes"]): void => {
        services.audit.record({
            actor: caller.actor,
            action: "device.remote.reach.fix",
            target: device,
            outcome: outcome === "done" ? "ok" : outcome === "declined" ? "refused" : "failed",
            details: { checks, outcome, outcomes: outcomes?.map(({ id, done }) => ({ id, done })) ?? [] },
        });
    };

    const { hostHub } = services;
    try {
        const client = hostHub.client(device);
        if (client === undefined) {
            throw conflict(hostHub.offline(device));
        }
        const facts = hostHub.state(device).facts;
        if (!deviceSupports(facts, DEVICE_FEATURE_REACH)) {
            throw conflict(`The agent on "${device}" cannot change its remote access settings. Update that device's agent, then try again.`);
        }

        const plan = await client.reachPlan({ checks }, { signal: AbortSignal.timeout(30_000) });
        if (plan.needsPassword && password === undefined) {
            throw new ORPCError("BAD_REQUEST", { message: "Enter the Windows account's password to set up automatic sign-in." });
        }
        const grant =
            plan.adminCommand !== undefined && deviceSupports(facts, DEVICE_FEATURE_ADMIN_RUN)
                ? await grantForAdminCommand(services, plan.adminCommand)
                : undefined;
        const requiredPassword = plan.needsPassword ? password : undefined;
        let answer: ReachFixResult;
        try {
            answer = await client.reachFix(
                { plan: plan.plan, grant, password: requiredPassword },
                { signal: AbortSignal.timeout(DEVICE_CALL_CEILING_MS) },
            );
        } catch (error) {
            // A transport failure can include its input. When it carried a password, keep the error at the device.
            throw conflict(
                requiredPassword === undefined
                    ? errorMessage(error)
                    : "The computer did not confirm the changes. Check its settings before trying again.",
            );
        } finally {
            refreshFactsNow(services, device);
        }
        const attempted = new Set(answer.outcomes.map(({ id }) => id));
        const skipped = plan.skipped.filter(({ id }) => !attempted.has(id)).map(({ id, why }) => ({ id, done: false, error: why }));
        const outcomes = [...answer.outcomes, ...skipped].map((outcome) =>
            requiredPassword !== undefined && outcome.error?.includes(requiredPassword)
                ? { ...outcome, error: "The computer could not apply this setting." }
                : outcome,
        );
        record(answer.declined === true ? "declined" : outcomes.every(({ done }) => done) ? "done" : "failed", outcomes);
        return { ...answer, outcomes };
    } catch (error) {
        record("failed");
        throw error instanceof ORPCError ? error : conflict(errorMessage(error));
    }
};
