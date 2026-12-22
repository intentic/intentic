import { ORPCError } from "@orpc/server";

// A procedure's refusal by the status it answers with. A module that refuses in its outcome names both, a status and its
// words (s2s/contacts ContactRefusal, s2s/identity IdentityRefusal, s2s/messages SendRefusal), and its procedure throws them.
const CODES = {
    400: "BAD_REQUEST",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    409: "CONFLICT",
    429: "TOO_MANY_REQUESTS",
    502: "BAD_GATEWAY",
    503: "SERVICE_UNAVAILABLE",
} as const;
type RefusedStatus = keyof typeof CODES;

type Refusal = { readonly status: RefusedStatus } & ({ readonly refused: string } | { readonly error: string });

const isRefusal = (outcome: object): outcome is Refusal => "status" in outcome && ("refused" in outcome || "error" in outcome);

export const refusedWith = (status: RefusedStatus, message: string) => new ORPCError(CODES[status], { message });

/** The outcome, its refusal thrown. */
export const unlessRefused = <T extends object>(outcome: T): Exclude<T, Refusal> => {
    if (isRefusal(outcome)) {
        throw refusedWith(outcome.status, "refused" in outcome ? outcome.refused : outcome.error);
    }
    // SAFETY: isRefusal just ruled every Refusal member of T out.
    return outcome as Exclude<T, Refusal>;
};
