import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import { assistantRoleOf, type Member } from "@intentic/sandbox-contract/schemas/members";
import { profilesHolding } from "../sandbox/roles/roleBounds";

// WHETHER THE AGENTS OF THE PERSON WHO CARRIES A PHONE MAY USE IT. A phone's rules belong to whoever manages it, but its
// card is a connection like any other, so an assistant whose access does not name it can neither read what the phone
// reports nor close an app on it. A phone connected after that access was written is the usual way to get here.

/** What keeps the phone from them: an access of the role their assistant wears, or their own; undefined when nothing does. */
export type PhoneKept<P> = { readonly by: `role`; readonly profile: P } | { readonly by: `person` };

const lacks = (held: Pick<AccessProfile, `credentials`>, phone: string): boolean => held.credentials !== undefined && !held.credentials.capabilities.includes(phone);

export const phoneKeptFrom = <P extends Pick<AccessProfile, `roles` | `credentials`>>(
    member: Pick<Member, `agents` | `assistants` | `credentials`>,
    profiles: readonly P[],
    phone: string,
): PhoneKept<P> | undefined => {
    const role = assistantRoleOf(member);
    const given = role === undefined ? [] : profilesHolding(profiles, role);
    if (given.length > 0) {
        const profile = given.find((each) => lacks(each, phone));
        return profile === undefined ? undefined : { by: `role`, profile };
    }
    return member.agents !== `off` && lacks(member, phone) ? { by: `person` } : undefined;
};

/** The same access with the phone in it. */
export const withPhone = <P extends Pick<AccessProfile, `credentials`>>(profile: P, phone: string): P =>
    profile.credentials === undefined ? profile : { ...profile, credentials: { ...profile.credentials, capabilities: [...profile.credentials.capabilities, phone] } };
