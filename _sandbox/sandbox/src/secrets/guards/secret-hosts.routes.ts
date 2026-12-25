import { errorMessage } from "@intentic/base/errors";
import type { CredentialGateKind, SecretHostGuard } from "@intentic/sandbox-contract/schemas/secrets";
import { type HostGuardSetting, tightensHostGuard } from "@intentic/sandbox-contract/policy/secret-hosts";
import { secretsContract } from "@intentic/sandbox-contract/contracts/secrets.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { holdsRightBearer } from "../../auth/owner-gates.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { approveLoosening } from "../gates/loosen-guard.js";

// Each secret's host guard: the read every exit's check answers from, and the one edit. Who may make an edit turns on
// what it does rather than on a role: anybody this route admits (a person who runs secrets, the agent's CLI) may turn a
// guard on or take hosts off it, since that only asks more often; turning one off or adding a host is a person's who runs
// secrets (the owner, Full access, or a member given Secrets), asked of the owner on a card when the agent's CLI wants
// it and refused to everybody else. Where a guard asks at all is the owner's guardrails' `secrets.newHost`,
// never a setting here.

export type SecretHostRoutesDeps = Pick<Services, "auth" | "capabilities" | "deviceSecrets" | "hostGuardGate" | "hostGuards" | "secretHostGuards" | "secretRegistry">;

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
    return {
        // Unreadable is an error here, not an empty list: empty would say every guard is off.
        hosts: i.hosts.handler(async () => {
            try {
                return { guards: [...(await services.hostGuards())] };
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
                    : await approveLoosening(
                          context,
                          {
                              conversationId: input.conversationId,
                              signal,
                              notTheirs: `Only someone who runs secrets can loosen "${target.subject}"'s host guard: turn it off, or add a host to it.`,
                          },
                          (asked) => services.hostGuardGate.widen({ subject: target.subject, from, to: next, ...asked }),
                      );
            await store(target, next);
            return { guard: next.guard, hosts: [...next.hosts], ...opt("approvedBy", approvedBy) };
        }),
    };
};
