import { errorMessage } from "@intentic/base/errors";
import type { CredentialGateKind, SecretHostGuard } from "@intentic/sandbox-contract/schemas/secrets";
import { type HostGuardSetting, tightensHostGuard } from "@intentic/sandbox-contract/policy/secret-hosts";
import { secretsContract } from "@intentic/sandbox-contract/contracts/secrets.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { holdsRightBearer } from "../../auth/owner-gates.js";
import { provenTurnOrRefuse } from "../../auth/scope/proven-turn.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";

// Each secret's host guard: the read every exit's check answers from, and the one edit. Who may make an edit turns on
// what it does rather than on a role: anybody this route admits (a person who runs secrets, the agent's CLI) may turn a
// guard on or take hosts off it, since that only asks more often; turning one off or adding a host is a person's who runs
// secrets (the owner, Full access, or a member given Secrets), asked of the owner on a card when the agent's CLI wants
// it and refused to everybody else. The owner's mode over every guard at once is that loosening wholesale: its route
// admits no agent token, so only a person who runs secrets sets it.

export type SecretHostRoutesDeps = Pick<Services, "auth" | "capabilities" | "deviceSecrets" | "hostGuardGate" | "hostGuards" | "secretHostGuards" | "secretHostMode" | "secretRegistry">;

interface HostSubject {
    readonly subject: string;
    readonly kind: CredentialGateKind;
}

const sameSubject =
    (target: HostSubject) =>
    (guard: SecretHostGuard): boolean =>
        guard.subject === target.subject && guard.kind === target.kind;

export const createSecretHostRoutes = (services: SecretHostRoutesDeps) => {
    const i = implement(secretsContract).$context<OrpcContext>();
    // What an edit is about, by the gate's own rule: a name with a `/` is a capability's vault entry and answers to the
    // capability; otherwise a stored secret by that name, else a connected capability by that id.
    // A name only a computer's keyring holds keeps its hosts on that computer: its keyring's list is the one in force.
    const subjectOf = async (subject: string, kind: CredentialGateKind | undefined): Promise<HostSubject> => {
        const id = subject.split("/")[0] ?? subject;
        const asSecret = kind !== "capability" && !subject.includes("/");
        const named = asSecret && (await services.secretRegistry()).some((secret) => secret.name === subject && secret.source !== "device");
        if (named) {
            return { subject, kind: "secret" };
        }
        const kept = asSecret ? (await services.deviceSecrets.held()).find((entry) => entry.pointer.name === subject) : undefined;
        if (kept !== undefined) {
            throw new ORPCError("FORBIDDEN", {
                message: `${subject} is kept in the keyring on ${kept.machine}, which keeps its host list: change it on ${kept.machine}: intentic-machine keyring edit ${subject}`,
            });
        }
        if (kind !== "secret" && (await services.capabilities.get(id)) !== undefined) {
            return { subject: id, kind: "capability" };
        }
        throw new ORPCError("NOT_FOUND", { message: `no stored secret or connected account named "${subject}"` });
    };
    // Off with no hosts to keep is no setting at all, unless a connector's default would take its place: then the owner's
    // off has to be written down to hold.
    const store = async (target: HostSubject, next: HostGuardSetting): Promise<void> => {
        if (next.guard || next.hosts.length > 0) {
            await services.secretHostGuards.set({ ...target, ...next });
            return;
        }
        await services.secretHostGuards.remove(target.subject, target.kind);
        if ((await services.hostGuards()).some(sameSubject(target))) {
            await services.secretHostGuards.set({ ...target, ...next });
        }
    };
    // A loosening from somebody who does not run secrets: the agent's CLI asks the owner on a card and waits; anybody else
    // is told it is not theirs. Answers who approved it.
    const approveLoosening = async (
        context: OrpcContext,
        change: {
            readonly target: HostSubject;
            readonly from: HostGuardSetting;
            readonly to: HostGuardSetting;
            readonly conversationId?: string | undefined;
        },
        signal: AbortSignal | undefined,
    ): Promise<string | undefined> => {
        if (context.headers.get("x-intentic-agent") === null) {
            throw new ORPCError("FORBIDDEN", {
                message: `Only someone who runs secrets can loosen "${change.target.subject}"'s host guard: turn it off, or add a host to it.`,
            });
        }
        const verdict = await services.hostGuardGate.widen({
            subject: change.target.subject,
            from: change.from,
            to: change.to,
            // The card goes to the turn that proves it asks; a name without its proof is refused, never carded.
            conversationId: provenTurnOrRefuse(context.headers, change.conversationId),
            signal: signal ?? new AbortController().signal,
        });
        if ("refusal" in verdict) {
            throw new ORPCError("FORBIDDEN", { message: verdict.refusal });
        }
        return verdict.approvedBy;
    };
    return {
        // Unreadable is an error here, not an empty list: empty would say every guard is off.
        hosts: i.hosts.handler(async () => {
            try {
                const [guards, mode] = await Promise.all([services.hostGuards(), services.secretHostMode.get()]);
                return { guards: [...guards], mode };
            } catch (error) {
                throw new ORPCError("INTERNAL_SERVER_ERROR", { message: errorMessage(error), cause: error });
            }
        }),
        setHosts: i.setHosts.handler(async ({ input, context, signal }) => {
            const target = await subjectOf(input.subject, input.kind);
            const next: HostGuardSetting = { guard: input.guard, hosts: [...new Set(input.hosts)] };
            const current = (await services.hostGuards()).find(sameSubject(target));
            const from: HostGuardSetting = { guard: current?.guard ?? false, hosts: current?.hosts ?? [] };
            const approvedBy =
                tightensHostGuard(current, next) || (await holdsRightBearer(services, context.headers, "secrets"))
                    ? undefined
                    : await approveLoosening(context, { target, from, to: next, conversationId: input.conversationId }, signal);
            await store(target, next);
            return { guard: next.guard, hosts: [...next.hosts], ...opt("approvedBy", approvedBy) };
        }),
        setHostMode: i.setHostMode.handler(async ({ input }) => {
            await services.secretHostMode.set(input.mode);
            return { mode: input.mode };
        }),
    };
};
