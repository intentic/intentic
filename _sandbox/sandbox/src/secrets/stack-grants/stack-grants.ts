import type { StackGrant, StackGrantRef } from "@intentic/sandbox-contract/schemas/stack-grants";
import { ORPCError } from "@orpc/server";
import type { Services } from "../../composition.js";
import { type Grant, type Grants, grantId } from "../../grants/grants.js";
import { opt } from "../../opt.js";

// WHICH SECRETS EACH MANAGED STACK MAY RECEIVE (schemas/stack-grants.ts): the owner's yes, in the ledger no turn or
// extension writes (grants/grants.ts), since a grant under `.intentic/` would be a turn granting itself. A grant names a
// repository, a stack AND the computer by its device card's id, so moving a stack to another computer asks again; it
// covers exactly the names it lists, so a stack that starts reading one more secret is refused until the owner grants
// that one too. Read by the managed deploy (hosts/stacks/managed-deploy.ts), written by the owner's routes
// (stack-grants.routes.ts) and the `deploy` need's press (needs/kinds/deploy-need.ts).

/** The id of the yes a stack's secrets are granted under. */
export const stackGrantId = ({ repo, stack, device }: StackGrantRef): string => grantId({ kind: "stack", repo, stack, device });

/** The yes as Deployments reads it. */
export const stackGrantOf = ({ repo, stack, device, secrets, by, at }: Grant & { readonly kind: "stack" }): StackGrant => ({
    repo,
    stack,
    device,
    secrets,
    ...opt("grantedBy", by),
    grantedAt: new Date(at).toISOString(),
});

/** Every grant; throws when they cannot be read, which must never read as "nothing granted" to a writer, nor as "everything" to anybody. */
export const stackGrants = async (ledger: Pick<Grants, "read">): Promise<StackGrant[]> => {
    const { grants, unreadable } = await ledger.read();
    if (unreadable) {
        throw new Error("the stack grants could not be read");
    }
    return grants.flatMap((grant) => (grant.kind === "stack" ? [stackGrantOf(grant)] : []));
};

export const stackGrantFor = async (ledger: Pick<Grants, "read">, ref: StackGrantRef): Promise<StackGrant | undefined> =>
    (await stackGrants(ledger)).find((grant) => stackGrantId(grant) === stackGrantId(ref));

/** Adds `secrets` to what the stack holds on that computer, sorted and once each, stamped with who added them and when. */
export const addStackSecrets = async (ledger: Pick<Grants, "change">, ref: StackGrantRef, secrets: readonly string[], by: string | undefined): Promise<void> => {
    const { repo, stack, device } = ref;
    const id = stackGrantId(ref);
    await ledger.change((current) => {
        const held = current.flatMap((grant) => (grant.id === id && grant.kind === "stack" ? grant.secrets : []));
        const next = { kind: "stack" as const, id, repo, stack, device, secrets: [...new Set([...held, ...secrets])].toSorted(), at: Date.now(), by };
        return [...current.filter((grant) => grant.id !== id), next];
    });
};

// The device card a grant names, or the refusal: a grant is for a computer this sandbox is paired with, by its card's id
// (the name Devices shows it under).
export const refuseUnpaired = async (services: Pick<Services, "capabilities">, device: string): Promise<void> => {
    const paired = (await services.capabilities.list()).some((capability) => capability.kind === "device" && capability.id === device);
    if (!paired) {
        throw new ORPCError("BAD_REQUEST", { message: `"${device}" is not a computer paired with this sandbox: name one by its device card's id, as Devices lists it.` });
    }
};

// The same, answering what the computer calls itself when its agent has said, for a card to show beside the id.
export const pairedDevice = async (services: Pick<Services, "capabilities" | "hostHub">, device: string): Promise<{ readonly hostname: string | undefined }> => {
    await refuseUnpaired(services, device);
    const hostname = services.hostHub.state(device).facts?.hostname;
    return { hostname: hostname === device ? undefined : hostname };
};
