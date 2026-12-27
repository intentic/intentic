import { memberAccess } from "@intentic/sandbox-contract/schemas/members";
import type { Member } from "../auth/auth.js";
import { sameEmail } from "../auth/members/member-caller.js";

// WHO A SERVICE ACTS FOR, asked as it is saved, as each of its runs starts and by the sweep: the owner, or somebody on
// the roster whose own access runs agents. Anyone else would hand unattended agents an authority they do not hold
// themselves, and a steward nobody can name makes a service that reaches nothing.
export type Steward =
    | { readonly runs: true; readonly see: readonly string[] | undefined }
    // Off the roster, or on it with agents off, chatting or home-only.
    | { readonly runs: false; readonly why: "gone" | "off" };

export const stewardOf = (email: string, owner: string | undefined, roster: readonly Member[]): Steward => {
    if (owner !== undefined && sameEmail(owner, email)) {
        return { runs: true, see: undefined };
    }
    const member = roster.find((row) => sameEmail(row.email, email));
    if (member === undefined) {
        return { runs: false, why: "gone" };
    }
    const access = memberAccess(member);
    return access.manage || access.agents === "run" ? { runs: true, see: access.see } : { runs: false, why: "off" };
};
