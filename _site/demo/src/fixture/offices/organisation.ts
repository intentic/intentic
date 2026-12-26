import type { OrgDetail, OrgList } from "@intentic/api-contract";

// Fictional policy console: its read routes stay entirely inside the demo transport.
export const officeOrganisation: OrgDetail = {
    id: `transport-office`,
    name: `Transport office demo`,
    role: `admin`,
    policyVersion: 2,
    policy: {
        sections: { models: `locked`, environment: `locked`, extensions: `locked`, secrets: `hidden`, access: `locked` },
        terminal: `admins`,
        preset: [`privacy`, `audit`, `actions`],
        membersOnly: true,
        phoneRules: [{
            id: `driving-hours`, kind: `hours`, enabled: true, act: `stop`, from: `08:00`, to: `16:00`, days: [1, 2, 3, 4, 5],
            apps: { only: [`com.google.android.youtube`, `com.zhiliaoapp.musically`] },
        }],
    },
    members: [{ email: `admin@example.test`, role: `admin`, addedAt: `2026-10-15T09:00:00.000Z` }],
    sandboxes: [
        {
            id: `office-team`, name: `Transport office team`, ownerEmail: `admin@example.test`, cloud: true, joined: true,
            policyApplied: 2, policyResetAt: `2026-10-15T09:00:00.000Z`,
            opened: [{ askId: `ask-extensions`, section: `extensions` }],
        },
        { id: `office-front-desk`, name: `Front desk 3`, ownerEmail: `admin@example.test`, joined: true, policyApplied: 2 },
        { id: `office-depot`, name: `Depot laptop`, ownerEmail: `marek@example.test`, joined: false, policyApplied: 1 },
    ],
    asks: [
        {
            id: `ask-models`, section: `models`, title: `Change models`, by: `ewa@example.test`, at: `2026-10-16T07:20:00.000Z`,
            why: `The timetable letters need a model that writes Polish well`, sandboxId: `office-front-desk`, sandboxName: `Front desk 3`,
        },
        {
            id: `ask-poppler`, section: `environment`, need: `need-poppler`, title: `Install poppler-utils`, by: `marek@example.test`, at: `2026-10-16T08:05:00.000Z`,
            why: `The scanned permits are PDFs, and reading their text needs pdftotext`, sandboxId: `office-front-desk`, sandboxName: `Front desk 3`,
        },
        {
            id: `ask-extensions`, section: `extensions`, title: `Change extensions`, by: `ewa@example.test`, at: `2026-10-15T12:00:00.000Z`, sandboxId: `office-team`,
            sandboxName: `Transport office team`, answer: `sandbox`, answeredBy: `admin@example.test`, answeredAt: `2026-10-15T12:10:00.000Z`,
        },
    ],
    installKeys: [{ id: `front-desks`, madeBy: `admin@example.test`, createdAt: `2026-10-15T10:20:00.000Z`, lastUsedAt: `2026-10-16T07:45:00.000Z`, computers: 12 }],
};

export const officeOrganisations: OrgList = {
    orgs: [{ id: officeOrganisation.id, name: officeOrganisation.name, role: `admin`, sandboxCount: 3 }],
    canCreate: true,
};
