import { RAW_ROUTE_LIST } from "../../protocol/raw/raw-routes.js";
import { SANDBOX_ROUTES, sandboxRouteFor } from "../../index.js";
import {
    ORG_SECTIONS,
    orgAskAnswers,
    orgNextClose,
    type OrgPolicy,
    orgPolicyAt,
    OrgPolicySchema,
    type OrgSection,
    orgPinnedGroups,
    orgUnknownPins,
} from "../../schemas/organisation.js";
import { ORG_BOUND_ROUTES, ORG_SECTION_ROUTES, orgLockRefusal, orgNeedRefusal, orgSectionOfRoute, orgTerminalRefusal } from "../org-locks.js";

const policy = (sections: OrgPolicy["sections"]): OrgPolicy => ({ orgId: "org-1", orgName: "Urząd Gminy", version: 3, sections });

describe("org locks", () => {
    it("names only routes that exist, and never a read as a change", () => {
        const known = new Map([...SANDBOX_ROUTES, ...RAW_ROUTE_LIST].map((route) => [route.name, route.method]));
        for (const [section, routes] of Object.entries({ ...ORG_SECTION_ROUTES, bound: { changes: ORG_BOUND_ROUTES } })) {
            for (const name of routes.changes) {
                expect({ section, name, method: known.get(name) }).toEqual({ section, name, method: expect.not.stringMatching(/^(GET|HEAD)$/) });
            }
            for (const name of "reveals" in routes ? routes.reveals : []) {
                expect({ section, name, known: known.has(name) }).toEqual({ section, name, known: true });
            }
        }
    });

    it("lets everything through for a personal sandbox", () => {
        expect(orgLockRefusal(undefined, "settings.set")).toBeUndefined();
        expect(orgLockRefusal(undefined, "secrets.reveal")).toBeUndefined();
    });

    it("refuses a change to a locked section and names the organisation", () => {
        const refused = orgLockRefusal(policy({ agent: "locked" }), "settings.set");
        expect(refused).toMatchObject({ reason: "org-locked", section: "agent", org: "Urząd Gminy" });
        expect(orgLockRefusal(policy({ agent: "locked" }), "secrets.set")).toBeUndefined();
    });

    it("covers the other ways to make the change a section's page makes", () => {
        const twins: Partial<Record<OrgSection, readonly string[]>> = {
            models: ["translator.connect", "translator.complete", "translator.disconnect", "arrivals.applyKeys"],
            agent: ["skills.switch", "settings.adoptRepoChecks", "privacy.applyProposal"],
            secrets: ["secrets.importValue", "secrets.regenerate", "secrets.setPrograms", "capabilities.mcpSignIn", "capabilities.deviceSignIn"],
            access: ["controlTokens.mint"],
        };
        for (const section of ORG_SECTIONS) {
            for (const route of twins[section] ?? []) {
                expect({ route, section: orgLockRefusal(policy({ [section]: "locked" }), route)?.section }).toEqual({ route, section });
            }
        }
        // A person's own name on their commits is no setting of the sandbox, and taking a token back only closes a door.
        expect(orgLockRefusal(policy({ agent: "locked" }), "settings.setCommitIdentity")).toBeUndefined();
        expect(orgLockRefusal(policy({ access: "locked" }), "controlTokens.revoke")).toBeUndefined();
    });

    it("holds the needs whose yes changes a section, and only while it is held", () => {
        expect(orgNeedRefusal(policy({ environment: "locked" }), "environment")).toMatchObject({ section: "environment", org: "Urząd Gminy" });
        expect(orgNeedRefusal(policy({ secrets: "hidden" }), "secret")).toMatchObject({ section: "secrets" });
        expect(orgNeedRefusal(policy({ environment: "locked" }), "automation")).toBeUndefined();
        expect(orgNeedRefusal(policy({}), "environment")).toBeUndefined();
        expect(orgNeedRefusal(undefined, "environment")).toBeUndefined();
    });

    it("keeps reveals open while locked and refuses them once hidden", () => {
        expect(orgLockRefusal(policy({ secrets: "locked" }), "secrets.reveal")).toBeUndefined();
        expect(orgLockRefusal(policy({ secrets: "locked" }), "secrets.set")).toMatchObject({ section: "secrets" });
        expect(orgLockRefusal(policy({ secrets: "hidden" }), "secrets.reveal")).toMatchObject({ section: "secrets" });
    });

    it("leaves a person's own exits open whatever the policy", () => {
        const everything = policy({ access: "hidden", agent: "hidden" });
        expect(orgLockRefusal(everything, "members.leave")).toBeUndefined();
        expect(orgLockRefusal(everything, "settings.confirmAiLiteracy")).toBeUndefined();
        expect(orgLockRefusal(everything, "secrets.request")).toBeUndefined();
    });

    it("resolves a concrete request to its section through the route table", () => {
        expect(orgSectionOfRoute(sandboxRouteFor("POST", "/members")?.name ?? "")).toBe("access");
        expect(orgSectionOfRoute(sandboxRouteFor("DELETE", "/members/self")?.name ?? "")).toBeUndefined();
        expect(orgSectionOfRoute(sandboxRouteFor("PUT", "/secrets/gates/OPENAI_KEY")?.name ?? "")).toBe("secrets");
        expect(orgSectionOfRoute(sandboxRouteFor("POST", "/system/update/auto")?.name ?? "")).toBe("updates");
    });

    it("refuses closing the sandbox to every browser on any bound sandbox, an all-open policy included", () => {
        expect(orgLockRefusal(policy({}), "POST /system/access/disable")).toMatchObject({ reason: "org-locked", section: "access", org: "Urząd Gminy" });
        expect(orgLockRefusal(policy({ access: "open" }), "POST /system/access/disable")).toMatchObject({ section: "access" });
        expect(orgLockRefusal(undefined, "POST /system/access/disable")).toBeUndefined();
    });

    it("reads pinned preset groups it knows in the contract's order, and reports the ones it does not", () => {
        const pinned = OrgPolicySchema.parse({ orgId: "o", orgName: "O", version: 1, preset: ["judge", "telepathy", "privacy"] });
        expect(orgPinnedGroups(pinned)).toEqual(["privacy", "judge"]);
        expect(orgUnknownPins(pinned)).toEqual(["telepathy"]);
        expect(orgPinnedGroups(OrgPolicySchema.parse({ orgId: "o", orgName: "O", version: 1 }))).toEqual([]);
        expect(orgPinnedGroups(undefined)).toEqual([]);
    });

    it("holds nobody who administers the organisation, except from closing its sandbox", () => {
        const held = { ...policy({ secrets: "hidden", agent: "locked" }), admins: ["Anna@gmina.test"] };
        expect(orgLockRefusal(held, "secrets.reveal", "anna@gmina.test")).toBeUndefined();
        expect(orgLockRefusal(held, "settings.set", "anna@gmina.test")).toBeUndefined();
        expect(orgLockRefusal(held, "settings.set", "piotr@gmina.test")).toMatchObject({ section: "agent" });
        // An agent, a panel or a token names nobody, whoever it works for.
        expect(orgLockRefusal(held, "settings.set")).toMatchObject({ section: "agent" });
        expect(orgLockRefusal(held, "POST /system/access/disable", "anna@gmina.test")).toMatchObject({ section: "access" });
    });

    it("keeps terminals to the admins only where the policy says so", () => {
        const admins = ["anna@gmina.test"];
        expect(orgTerminalRefusal({ ...policy({}), admins, terminal: "admins" }, "piotr@gmina.test")).toContain("Urząd Gminy");
        expect(orgTerminalRefusal({ ...policy({}), admins, terminal: "admins" }, undefined)).toContain("Urząd Gminy");
        expect(orgTerminalRefusal({ ...policy({}), admins, terminal: "admins" }, "anna@gmina.test")).toBeUndefined();
        expect(orgTerminalRefusal({ ...policy({}), admins, terminal: "full-access" }, "piotr@gmina.test")).toBeUndefined();
        expect(orgTerminalRefusal({ ...policy({}), admins }, "piotr@gmina.test")).toBeUndefined();
        expect(orgTerminalRefusal(undefined, "piotr@gmina.test")).toBeUndefined();
    });

    it("reads what an admin opened off the clock, and says when the next of it closes", () => {
        const noon = Date.parse("2026-12-26T12:00:00Z");
        const held: OrgPolicy = {
            ...policy({ models: "locked", secrets: "hidden", agent: "locked" }),
            allowed: [{ section: "models", until: "2026-12-26T13:00:00Z" }, { section: "secrets", until: "2026-12-26T11:00:00Z" }, { section: "agent" }],
        };
        expect(orgPolicyAt(held, noon).sections).toEqual({ models: "open", secrets: "hidden", agent: "open" });
        expect(orgPolicyAt(held, noon + 3_600_000).sections).toEqual({ models: "locked", secrets: "hidden", agent: "open" });
        expect(orgNextClose(held, noon)).toBe(noon + 3_600_000);
        expect(orgNextClose(held, noon + 3_600_000)).toBeUndefined();
        expect(orgNextClose(undefined, noon)).toBeUndefined();
    });

    it("offers to allow once only for one thing, never for a section a person wants open", () => {
        expect(orgAskAnswers({})).toEqual(["hour", "sandbox", "everyone", "declined"]);
        expect(orgAskAnswers({ need: "need-1" })).toEqual(["once", "sandbox", "everyone", "declined"]);
    });

    it("takes the people list only as sha256 digests", () => {
        const base = { orgId: "o", orgName: "O", version: 1, membersOnly: true };
        expect(OrgPolicySchema.safeParse({ ...base, people: ["a".repeat(64)] }).success).toBe(true);
        expect(OrgPolicySchema.safeParse({ ...base, people: ["clerk@gmina.test"] }).success).toBe(false);
    });
});
