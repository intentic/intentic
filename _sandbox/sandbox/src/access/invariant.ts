import { fenceHoldsRole } from "@intentic/sandbox-contract/policy/role-home";
import { accessFence } from "@intentic/sandbox-contract/policy/fence-paths";
import { memberAccess } from "@intentic/sandbox-contract/schemas/members";
import type { InvariantCheck } from "../invariants/invariants.js";
import type { MembersStore } from "../auth/auth.js";
import type { AccessProfiles } from "../auth/principals/access-profiles-store.js";
import type { ServicesStore } from "../auth/principals/services-store.js";
import type { RolesStore } from "../roles/roles-store.js";
import { stewardOf } from "./steward.js";

// Who a turn acts for is spread over files that have to agree: roster rows and services
// name access profiles, services name stewards on the roster, and a chat's folders hold the cards it talks to. All are
// hand-editable, and each broken link fails SHUT, a holder of a missing profile, a service whose steward left or a guest
// whose card moved reaching nothing, which is the safe direction and therefore the silent one. The routes refuse every shape below; this catches the files being
// edited, or a steward removed, around them.

export interface AccessRosterDeps {
    readonly accessProfiles: AccessProfiles;
    readonly services: ServicesStore;
    readonly members: MembersStore;
    readonly roles: Pick<RolesStore, "list">;
    readonly ownerEmail: () => Promise<string | undefined>;
}

export const owner = "access";

export const checks = ({ accessProfiles, services, members, roles, ownerEmail }: AccessRosterDeps): readonly InvariantCheck[] => [
    {
        name: "every-held-profile-exists",
        // Boot and sweep: the files change out of band (by hand, by a restore, by an organisation dropping a profile).
        on: ["boot", "sweep"],
        run: async ({ fail }) => {
            const [profiles, roster, held] = await Promise.all([accessProfiles.list(), members.list(), services.list()]);
            const known = new Set(profiles.map((profile) => profile.id));
            const orphans = [
                ...roster
                    .filter((member) => member.profile !== undefined && !known.has(member.profile))
                    .map((member) => `${member.email} → ${member.profile}`),
                ...held
                    .filter((service) => service.profile !== undefined && !known.has(service.profile))
                    .map((service) => `service ${service.id} → ${service.profile}`),
            ];
            if (orphans.length > 0) {
                fail(
                    `${orphans.join(", ")}: these name an access profile this sandbox no longer has, so each reaches nothing until it is given another`,
                );
            }
        },
    },
    {
        name: "every-steward-runs-agents",
        on: ["boot", "sweep"],
        run: async ({ fail }) => {
            const [held, roster, bound] = await Promise.all([services.list(), members.list(), ownerEmail()]);
            const stranded = held.filter((service) => !stewardOf(service.steward, bound, roster).runs);
            if (stranded.length > 0) {
                fail(
                    `${stranded.map((service) => `${service.id} (${service.steward})`).join(", ")}: each acts for a steward who no longer runs agents here, so every automation, link and token running as it is skipped; give it a new steward on Access ▸ People`,
                );
            }
        },
    },
    {
        name: "every-named-folder-is-one",
        on: ["boot", "sweep"],
        run: async ({ fail }) => {
            // An area id the update could not turn into folders (areas-to-folders-step.ts), or a name typed by hand.
            const strays = (await members.list()).flatMap((member) =>
                (member.areas ?? []).filter((entry) => !entry.endsWith("/")).map((entry) => `${member.email} → ${entry}`),
            );
            if (strays.length > 0) {
                fail(`${strays.join(", ")}: these are no folders of the workspace, so each admits nothing while Access still shows them as given; pick the folders again on Access ▸ People`);
            }
        },
    },
    {
        name: "every-guest-reaches-an-assistant",
        on: ["boot", "sweep"],
        run: async ({ fail }) => {
            // A guest reaches nothing but the cards its folders hold, so a guest whose folders no card works in signs in
            // to a chat that answers nothing. The grant route refuses this; it comes back when a card's starting
            // folder is edited, or the card deleted, long after the grant was made, which is why it is swept for.
            const [cards, roster] = await Promise.all([roles.list(), members.list()]);
            const stranded = roster
                // A home-only guest talks to its own home conversation, which needs no card.
                .filter((member) => member.tier === "guest" && memberAccess(member).agents === "chat")
                .filter(
                    (member) =>
                        !cards.some(
                            (card) => (member.assistants === undefined || member.assistants.includes(card.id)) && fenceHoldsRole(accessFence(member.areas), card),
                        ),
                )
                .map((member) => member.email);
            if (stranded.length > 0) {
                fail(
                    `${stranded.join(", ")}: each is a guest kept to folders none of their assistants works in, so they can sign in and then talk to nobody; give an assistant a starting folder inside one of those, list one that works there, or give the guest a folder that has one`,
                );
            }
        },
    },
    {
        name: "no-maintainer-is-fenced",
        on: ["boot", "sweep"],
        run: async ({ fail }) => {
            // The tier holds the owner's operating authority and reads every credential, so a folder fence over it
            // would be a line on a screen rather than a boundary, and a roster that carries one is telling whoever
            // reads it something untrue about what that person can see.
            const fenced = (await members.list()).filter((member) => member.tier === "maintainer" && member.areas !== undefined);
            if (fenced.length > 0) {
                fail(
                    `${fenced.map((member) => member.email).join(", ")}: a maintainer row names folders, which enforce nothing at that tier; the roster is claiming a fence that is not there`,
                );
            }
        },
    },
];

/** The invariant's deps off the daemon's services: the stores it reads. */
export const accessRosterOf = (services: AccessRosterDeps): AccessRosterDeps => ({
    accessProfiles: services.accessProfiles,
    services: services.services,
    members: services.members,
    roles: services.roles,
    ownerEmail: services.ownerEmail,
});
