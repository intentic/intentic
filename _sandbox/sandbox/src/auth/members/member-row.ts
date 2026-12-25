import { opt } from "../../opt.js";
import type { Member, MemberGrant } from "../auth.js";

// What a grant leaves on the row for an answer it may be silent about: `all` lifts it, a value replaces it, and silence
// keeps the previous row's, so a re-grade that never mentions it can never widen what a person reaches.
const kept = <T>(granted: T | "all" | undefined, previous: T | undefined): T | undefined => (granted === "all" ? undefined : (granted ?? previous));

const distinct = <T>(list: readonly T[] | undefined): T[] | undefined => (list === undefined ? undefined : [...new Set(list)]);

// The rights a grant leaves on the row, never on a maintainer, who runs every part of the sandbox, and never on a guest,
// who sees none of it: rights kept from a row that worked another way are dropped there rather than written onto a row
// the store would then refuse whole.
const managesOfRow = (grant: MemberGrant, previous: Member | undefined): Member["manages"] => {
    const manages = grant.tier === "maintainer" || grant.tier === "guest" ? undefined : distinct(grant.manages ?? previous?.manages);
    return manages?.length === 0 ? undefined : manages;
};

// The row a grant writes. An area list is kept whatever the tier, and its absence is the whole workspace, so an omitted
// field can never read as an empty fence. A maintainer's connections, secrets and AI accounts may be narrowed like
// anyone's, but the tier already answers everything else, so a maintainer row carries none of it.
export const memberRow = (email: string, grant: MemberGrant, previous?: Member): Member => {
    const below = grant.tier !== "maintainer";
    // The assistants mean one thing for a person who chats and another for one who works through their assistant
    // (members.ts `assistantRoleOf`), so silence keeps them only while the way they work stays.
    const sameWay = (grant.agents === "home") === (previous?.agents === "home");
    return {
        email,
        tier: grant.tier,
        ...opt("areas", grant.areas),
        ...opt("agents", below ? grant.agents : undefined),
        ...opt("edit", below ? grant.edit : undefined),
        // Written only when on, and only where it means something: a grant that does not say takes it back.
        ...opt("lands", grant.lands === true && grant.agents === "home" ? (true as const) : undefined),
        ...opt("emailSignIn", (grant.emailSignIn ?? previous?.emailSignIn) === true ? true : undefined),
        ...opt("credentials", kept(grant.credentials, previous?.credentials)),
        ...opt("aiAccounts", distinct(kept(grant.aiAccounts, previous?.aiAccounts))),
        ...opt("tools", below ? kept(grant.tools, previous?.tools) : undefined),
        ...opt("assistants", below ? distinct(kept(grant.assistants, sameWay ? previous?.assistants : undefined)) : undefined),
        // Written as the grant said it, never kept: a grant that names no profile is answers of the row's own.
        ...opt("profile", below ? grant.profile : undefined),
        ...opt("manages", managesOfRow(grant, previous)),
    };
};
