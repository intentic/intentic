import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import { createAuthorizer, fileMembersStore, fileOwnerStore, membersDocument, ownerDocument } from "../auth/auth.js";
import { testConfig } from "../env.config.testing.js";
import { createLogger } from "../logger.js";
import { fileOrgJoined, followOwnership, orgOwnerStore } from "./org-ownership.js";
import { createOrgPolicyHolder } from "./org-policy.js";
import { fencedMembers } from "./org-roster.js";

/* WHO OPENS A SANDBOX AN ORGANISATION HAS, over the files the daemon keeps and the authorizer every request passes. The
 * platform names the admins; this side decides whether that is believed. */

const IT = "it@gmina.test";
const DEPUTY = "deputy@gmina.test";
const CLERK = "clerk@gmina.test";

const policyOf = (owner: string, admins: readonly string[], version = 1): OrgPolicy => ({
    orgId: "org-1",
    orgName: "Urząd Gminy",
    version,
    sections: {},
    owner,
    admins: [...admins],
});

const sandbox = (options: { readonly hosted?: boolean; readonly account?: string } = {}) => {
    const root = mkdtempSync(join(tmpdir(), "org-ownership-"));
    const logger = createLogger(testConfig);
    const joined = fileOrgJoined(root);
    const orgPolicy = createOrgPolicyHolder({ authRoot: root, logger, joined: joined.to });
    const ownerFile = fileOwnerStore(join(root, ownerDocument.path));
    const memberFile = fileMembersStore(join(root, membersDocument.path));
    const owner = orgOwnerStore(ownerFile, { policy: orgPolicy, joined });
    const members = fencedMembers(memberFile, orgPolicy, joined);
    const revoked: string[] = [];
    const recorded: AuditEvent[] = [];
    orgPolicy.onChange(
        followOwnership({
            joined,
            ownerFile,
            hosted: options.hosted === true,
            account: options.account,
            revoke: (email) => revoked.push(email),
            record: (event) => recorded.push(event),
            logger,
        }),
    );
    const { authorize } = createAuthorizer({
        verify: async (bearer) => ({ email: bearer }),
        owner,
        members,
        connectToken: "token",
        identityAssertion: async (bearer) => ({ email: bearer.replace(/^ia1\./u, "") }),
        assertionsForAnyone: options.hosted === true,
    });
    // What each person is let in as, or why not, signing in with Google (their own proof, the platform's word aside).
    const opens = (email: string) => authorize(email, undefined).then(({ tier }) => tier, (error: Error) => error.message);
    return { joined, orgPolicy, ownerFile, memberFile, owner, members, revoked, recorded, opens };
};

test("a person's own sandbox added to an organisation opens for nobody new until its owner lets the admins in", async () => {
    const { orgPolicy, ownerFile, joined, opens, members } = sandbox();
    await ownerFile.write(IT);
    await orgPolicy.accept(policyOf(IT, [IT, DEPUTY]));
    expect(await opens(DEPUTY)).toBe("not authorized for this sandbox");
    expect(await members.list()).toEqual([]);
    await joined.join("org-1", IT);
    expect(await opens(DEPUTY)).toBe("maintainer");
    expect(await opens(IT)).toBe("owner");
    expect(await members.list()).toEqual([{ email: DEPUTY, tier: "maintainer", emailSignIn: true, org: "Urząd Gminy" }]);
});

test("one nobody owned yet is the organisation's from its first policy, whoever signs in first", async () => {
    const { orgPolicy, ownerFile, joined, opens, recorded } = sandbox();
    await orgPolicy.accept(policyOf(IT, [IT, DEPUTY]));
    expect(await opens(CLERK)).toBe("not authorized for this sandbox");
    expect(await opens(DEPUTY)).toBe("maintainer");
    expect([await ownerFile.read(), await ownerFile.emailSignIn?.(), await joined.to("org-1")]).toEqual([IT, true, true]);
    expect(recorded.map(({ action, target }) => [action, target])).toEqual([
        ["org.join", "Urząd Gminy"],
        ["owner.change", IT],
    ]);
});

test("an admin who leaves loses it with the next policy, and the one who takes over owns it", async () => {
    const { orgPolicy, ownerFile, opens, revoked } = sandbox();
    await orgPolicy.accept(policyOf(IT, [IT, DEPUTY]));
    await orgPolicy.accept(policyOf(DEPUTY, [DEPUTY], 2));
    expect(await opens(IT)).toBe("not authorized for this sandbox");
    expect(await opens(DEPUTY)).toBe("owner");
    expect(await ownerFile.read()).toBe(DEPUTY);
    expect(new Set(revoked)).toEqual(new Set([IT]));
});

test("an admin who was a member here before keeps that row once they are no admin", async () => {
    const { orgPolicy, memberFile, opens } = sandbox();
    await memberFile.add(DEPUTY, { tier: "viewer" });
    await orgPolicy.accept(policyOf(IT, [IT, DEPUTY]));
    expect(await opens(DEPUTY)).toBe("maintainer");
    await orgPolicy.accept(policyOf(IT, [IT], 2));
    expect(await opens(DEPUTY)).toBe("viewer");
});

test("given up, it stays with the admin it was under, and a cloud one goes back to the account that pays for it", async () => {
    const mine = sandbox();
    await mine.orgPolicy.accept(policyOf(IT, [IT, DEPUTY]));
    await mine.orgPolicy.accept(null);
    expect([await mine.opens(IT), await mine.opens(DEPUTY)]).toEqual(["owner", "not authorized for this sandbox"]);
    expect(await mine.joined.to("org-1")).toBe(false);

    const cloud = sandbox({ hosted: true, account: CLERK });
    await cloud.ownerFile.write(CLERK);
    // Its payer stopped being an admin; the platform holds the machine, so nobody has to let the admins in.
    await cloud.orgPolicy.accept(policyOf(IT, [IT]));
    expect([await cloud.opens(IT), await cloud.opens(CLERK)]).toEqual(["owner", "not authorized for this sandbox"]);
    await cloud.orgPolicy.accept(null);
    expect([await cloud.opens(IT), await cloud.opens(CLERK)]).toEqual(["not authorized for this sandbox", "owner"]);
});

test("a platform that names no admins, or a held policy that does not read, changes nobody", async () => {
    const { orgPolicy, ownerFile, opens, joined } = sandbox();
    await ownerFile.write(IT);
    await joined.join("org-1", IT);
    await orgPolicy.accept({ orgId: "org-1", orgName: "Urząd Gminy", version: 1, sections: {} });
    expect(await opens(IT)).toBe("owner");
    expect(await joined.to("org-1")).toBe(true);
});

test("a sandbox moved to another organisation is not that one's until its owner says so again", async () => {
    const { orgPolicy, ownerFile, joined, opens } = sandbox();
    await ownerFile.write(IT);
    await joined.join("org-1", IT);
    await orgPolicy.accept({ ...policyOf("chief@other.test", ["chief@other.test"]), orgId: "org-2", orgName: "Other" });
    expect(await opens("chief@other.test")).toBe("not authorized for this sandbox");
    expect(await opens(IT)).toBe("owner");
});
