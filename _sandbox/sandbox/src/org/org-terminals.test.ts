import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import { closeTerminals } from "./org-terminals.js";

const policy = (terminal?: OrgPolicy["terminal"]): OrgPolicy => ({ orgId: "org-1", orgName: "Gmina", version: 1, sections: {}, ...(terminal !== undefined && { terminal }) });

test("open terminals end when the organisation keeps them to its admins, once, and not at boot", () => {
    let ended = 0;
    const follow = closeTerminals(() => ended++);
    // The policy boot read: nothing was opened under another one.
    follow(policy("admins"));
    expect(ended).toBe(0);
    follow(policy("full-access"));
    follow(policy("admins"));
    follow(policy("admins"));
    expect(ended).toBe(1);
    // Off, then on again; and a sandbox given to an organisation that has the rule.
    follow(policy());
    follow(policy("admins"));
    follow(undefined);
    follow(policy("admins"));
    expect(ended).toBe(3);
});
