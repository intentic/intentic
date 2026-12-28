import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";

/** A person with Full access, or a refusal in words; a program's credential is none, whatever its tier. */
export const assertPerson = (services: Pick<Services, "auth">, context: OrpcContext): void => {
    if (services.auth === undefined) {
        return;
    }
    if (context.identity === undefined) {
        throw new ORPCError("FORBIDDEN", { message: "A computer's files are looked through by a person, not a program." });
    }
    if (!tierAtLeast(context.identity.tier, "maintainer")) {
        throw new ORPCError("FORBIDDEN", { message: "A computer's files need Full access to this sandbox." });
    }
};
