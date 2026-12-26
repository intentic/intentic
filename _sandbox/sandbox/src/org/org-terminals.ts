import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";

/**
 * Ends the terminals already open when an organisation takes them away. The rule is asked where a terminal is opened
 * (terminal/terminal-plan.ts), so one open before it came would stay a shell for as long as its window did. `end` closes
 * everybody's connections, an admin's too: a page takes its own up again at once, and only a terminal is refused.
 */
export const closeTerminals = (end: () => void): ((policy: OrgPolicy | undefined) => void) => {
    // Whether the policy before this one kept terminals to the admins; unknown until the first, which finds nothing open.
    let kept: boolean | undefined;
    return (policy) => {
        const keeps = policy?.terminal === "admins";
        if (keeps && kept === false) {
            end();
        }
        kept = keeps;
    };
};
