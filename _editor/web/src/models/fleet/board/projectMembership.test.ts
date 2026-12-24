import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { agentInProject, heldWakeInProject, runInProject } from "./projectMembership";

const ROLES = [
    { id: `writer`, workspace: { startIn: `shop/content` } },
    { id: `ops`, context: { repos: [`shop`, `apps`] } },
    { id: `blank` },
] as unknown as Role[];

it.each<[string, Parameters<typeof agentInProject>[0], string, boolean]>([
    [`opened in it`, { startIn: `shop` }, `shop`, true],
    [`opened in a folder of it`, { startIn: `shop/docs` }, `shop`, true],
    [`opened in a folder whose name it starts`, { startIn: `shop2` }, `shop`, false],
    [`opened at the root`, { startIn: `` }, `shop`, false],
    [`acting as a role that starts in it`, { actsAs: `writer` }, `shop`, true],
    [`acting as a role that carries it`, { actsAs: `ops` }, `shop`, true],
    [`acting as a role that carries what is around it`, { actsAs: `ops` }, `apps/web`, true],
    [`acting as a role that says nothing of it`, { actsAs: `blank` }, `shop`, false],
    [`acting as a role that is gone`, { actsAs: `gone` }, `shop`, false],
])(`files a conversation %s`, (_name, agent, project, belongs) => {
    expect(agentInProject(agent, project, ROLES)).toBe(belongs);
});

it(`files a held wake by the thread it continues or the role it speaks as, and a run by any step`, () => {
    const step = (id: string, startIn: string) => ({ id, startIn, workflow: { runId: `r1`, name: `Ship`, step: `Test`, index: 1, total: 2 } });
    const fleet = [step(`t1`, `shop`), step(`t2`, `api`)];
    const wakes = [{ conversationId: `t1` }, { conversationId: `t2` }, { actsAs: `writer` }, { conversationId: `gone`, actsAs: `writer` }, {}];
    expect(wakes.map((wake) => heldWakeInProject(wake, `shop`, ROLES, fleet))).toEqual([true, false, true, true, false]);
    expect([runInProject({ runId: `r1` }, `api`, [], fleet), runInProject({ runId: `r1` }, `docs`, [], fleet), runInProject({ runId: `r2` }, `shop`, [], fleet)]).toEqual([true, false, false]);
});
