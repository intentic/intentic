import { hostAllowed } from "@intentic/sandbox-contract/policy/secret-hosts";
import { CredentialGateScopeSchema, type CredentialGateKind } from "@intentic/sandbox-contract/schemas/secrets";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { NO_PROGRAMS } from "../../secrets/guards/program-guards.js";

/* THE LIMITS ONE SECRET OR CONNECTION IS UNDER, which travel with it: who has to say yes to a use, the hosts it may be sent
   to unasked, and the programs it may be typed into unasked. A new item arrives under exactly the source's; over one that
   is here already the stricter of the two holds, so no copy ever lets a credential go where it could not go before. */

export const BoundsSchema = z.object({
    gate: z.object({ approvers: z.array(z.string()).min(1), scope: CredentialGateScopeSchema }).optional(),
    hosts: z.object({ guard: z.boolean(), hosts: z.array(z.string()) }).optional(),
    programs: z.object({ programs: z.array(z.string()), packages: z.array(z.string()), anyField: z.boolean() }).optional(),
});
export type Bounds = z.infer<typeof BoundsSchema>;

export type BoundsDeps = Pick<Services, "credentialGates" | "secretHostGuards" | "secretProgramGuards">;

/** Every subject's limits, off one read of each store. */
export const boundsReader = async (deps: BoundsDeps): Promise<(kind: CredentialGateKind, subject: string) => Bounds> => {
    const [gates, hosts, programs] = await Promise.all([deps.credentialGates.list(), deps.secretHostGuards.list(), deps.secretProgramGuards.list()]);
    return (kind, subject) => {
        const gate = gates.find((entry) => entry.kind === kind && entry.subject === subject);
        const guard = hosts.find((entry) => entry.kind === kind && entry.subject === subject);
        // Only a stored secret has a list of programs; a name shared with a connection must not lend it one.
        const typed = kind === "secret" ? programs.find((entry) => entry.subject === subject) : undefined;
        return {
            ...(gate === undefined ? {} : { gate: { approvers: gate.approvers.toSorted(), scope: gate.scope } }),
            ...(guard === undefined ? {} : { hosts: { guard: guard.guard, hosts: guard.hosts.toSorted() } }),
            ...(typed === undefined
                ? {}
                : { programs: { programs: [...typed.programs].toSorted(), packages: [...typed.packages].toSorted(), anyField: typed.anyField } }),
        };
    };
};

const stricterGate = (theirs: Bounds["gate"], ours: Bounds["gate"]): Bounds["gate"] => {
    if (theirs === undefined || ours === undefined) {
        return theirs ?? ours;
    }
    const wanted = new Set(theirs.approvers.map((approver) => approver.toLowerCase()));
    const both = ours.approvers.filter((approver) => wanted.has(approver.toLowerCase()));
    // Nobody named on both sides would leave one nobody can ever say yes to: the approvers named here stay.
    return { approvers: both.length === 0 ? ours.approvers : both, scope: theirs.scope === "use" ? "use" : ours.scope };
};

const stricterHosts = (theirs: Bounds["hosts"], ours: Bounds["hosts"]): Bounds["hosts"] => {
    if (theirs?.guard !== true || ours?.guard !== true) {
        return theirs?.guard === true ? theirs : (ours ?? theirs);
    }
    const within = (patterns: readonly string[]) => (host: string) => patterns.includes(host) || hostAllowed(patterns, host);
    return { guard: true, hosts: [...new Set([...theirs.hosts.filter(within(ours.hosts)), ...ours.hosts.filter(within(theirs.hosts))])].toSorted() };
};

const stricterPrograms = (theirs: Bounds["programs"], ours: Bounds["programs"]): Bounds["programs"] => {
    // None written is the strictest there is: every typing asks.
    if (theirs === undefined || ours === undefined) {
        return undefined;
    }
    const held = new Set(ours.programs.map((program) => program.toLowerCase()));
    return {
        programs: theirs.programs.filter((program) => held.has(program.toLowerCase())),
        packages: theirs.packages.filter((name) => ours.packages.includes(name)),
        anyField: theirs.anyField && ours.anyField,
    };
};

/**
 * What holds once `theirs` arrives where `ours` stand. `here` is whether the item itself is: limits can outlive a secret that
 * was removed, and still hold for a new one of its name, while a list of programs nobody ever wrote then limits nothing.
 */
export const stricter = (theirs: Bounds, ours: Bounds, here: boolean): Bounds => {
    const gate = stricterGate(theirs.gate, ours.gate);
    const hosts = stricterHosts(theirs.hosts, ours.hosts);
    const programs = here || ours.programs !== undefined ? stricterPrograms(theirs.programs, ours.programs) : theirs.programs;
    return { ...(gate === undefined ? {} : { gate }), ...(hosts === undefined ? {} : { hosts }), ...(programs === undefined ? {} : { programs }) };
};

/** Makes these the subject's limits, taking away any it has beside them. */
export const writeBounds = async (deps: BoundsDeps, kind: CredentialGateKind, subject: string, bounds: Bounds): Promise<void> => {
    const { gate, hosts, programs } = bounds;
    if (gate !== undefined) {
        await deps.credentialGates.set({ subject, kind, approvers: gate.approvers, scope: gate.scope });
    } else if ((await deps.credentialGates.list()).some((entry) => entry.kind === kind && entry.subject === subject)) {
        await deps.credentialGates.remove(subject);
    }
    await (hosts === undefined ? deps.secretHostGuards.remove(subject, kind) : deps.secretHostGuards.set({ subject, kind, ...hosts }));
    if (kind === "secret") {
        await deps.secretProgramGuards.set(subject, programs ?? NO_PROGRAMS);
    }
};
