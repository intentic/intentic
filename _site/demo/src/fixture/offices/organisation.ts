import type { OrgDetail, OrgList } from "@intentic/api-contract";

// Fictional policy console: its read routes stay entirely inside the demo transport.
export const officeOrganisation: OrgDetail = {
    id: `transport-office`,
    name: `Transport office demo`,
    role: `admin`,
    policyVersion: 2,
    policy: {
        sections: { secrets: `hidden`, access: `locked` },
        preset: [`privacy`, `audit`, `actions`],
        membersOnly: true,
        phoneRules: [{
            id: `driving-hours`, kind: `hours`, enabled: true, act: `stop`, from: `08:00`, to: `16:00`, days: [1, 2, 3, 4, 5],
            apps: { only: [`com.google.android.youtube`, `com.zhiliaoapp.musically`] },
        }],
    },
    members: [{ email: `admin@example.test`, role: `admin`, addedAt: `2026-10-15T09:00:00.000Z` }],
    sandboxes: [{
        id: `office-team`, name: `Transport office team`, ownerEmail: `admin@example.test`,
        policyApplied: 2, policyResetAt: `2026-10-15T09:00:00.000Z`,
    }],
    installKeys: [{ id: `front-desks`, madeBy: `admin@example.test`, createdAt: `2026-10-15T10:20:00.000Z`, lastUsedAt: `2026-10-16T07:45:00.000Z`, computers: 12 }],
};

export const officeOrganisations: OrgList = {
    orgs: [{ id: officeOrganisation.id, name: officeOrganisation.name, role: `admin`, sandboxCount: 1 }],
    canCreate: true,
};
