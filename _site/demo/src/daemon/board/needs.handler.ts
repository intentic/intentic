import { answerDemoNeed, demoGrants, demoNeeds, provideDemoSecret, revokeDemoGrant } from "../../fixture/needs";
import { approveTool } from "../machine/environment";
import { replacePhoneRules } from "../machine/phoneRules.handler";
import { broadcastRoster } from "./roster";
import type { Doors } from "../doors";

// What the agents wait on people for, answered for real against the fixture store.
export const needsDoors = {
    list: ({ conversationId, open }) => ({
        needs: demoNeeds().filter(
            (need) =>
                (conversationId === undefined || need.conversationId === conversationId) &&
                (open !== true || need.status === `open` || need.status === `working`),
        ),
    }),
    answer: ({ id, answer }) => {
        const need = answerDemoNeed(id, answer);
        // An approved tool's steps join the image's recipe, waiting to go in (daemon/machine/environment.ts).
        if (answer.kind === `approve` && need.subject.kind === `environment` && need.subject.remove !== true && need.subject.replacedBy === undefined) {
            approveTool(need.subject.tool, need.subject.steps);
        }
        if (answer.kind === `approve` && need.subject.kind === `phone-rules`) {
            replacePhoneRules(need.subject.phone, need.subject.rules);
        }
        broadcastRoster();
        return need;
    },
    release: ({ id, answer }) => {
        const need = answerDemoNeed(id, { kind: answer });
        broadcastRoster();
        return need;
    },
    provideSecret: ({ id }) => {
        const need = provideDemoSecret(id);
        broadcastRoster();
        return need;
    },
    // A value typed as an answer, kept under a name of its own; the demo keeps nothing of it.
    keepSecret: () => ({ name: `DEMO_SECRET` }),
    grants: () => demoGrants(),
    revokeGrant: (grant) => {
        revokeDemoGrant(grant);
        return { ok: true };
    },
} satisfies Doors<`needs`>;
