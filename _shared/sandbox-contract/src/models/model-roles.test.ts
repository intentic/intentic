import { AgentTurnSchema } from "../schemas/agent.js";
import { CORE_MODEL_ROLES, EXTENSION_ROLES_BEFORE_CONTRIBUTIONS, jobFields, ModelRoleSchema, ROLES_BEFORE_CONTRIBUTIONS } from "./model-roles.js";

test("a job's id is any lowercase dashed word, so an extension's reads wherever a job is named", () => {
    expect(["pipeline-fix", "saldeo-reconcile", "Pipeline fix", ""].map((id) => ModelRoleSchema.safeParse(id).success)).toEqual([true, true, false, false]);
});

// (2026-11-26) Six jobs left the table for their extensions' manifests; the settings conversion and an older daemon's page
// still read the table as it stood.
test("no job is both the sandbox's own and an extension's, and the table of before still lists the moved ones", () => {
    const moved = new Set<string>(EXTENSION_ROLES_BEFORE_CONTRIBUTIONS.map((role) => role.id));
    expect(CORE_MODEL_ROLES.filter((role) => moved.has(role.id))).toEqual([]);
    expect(ROLES_BEFORE_CONTRIBUTIONS.filter((role) => moved.has(role.id))).toHaveLength(moved.size);
});

// `runRole` stays the closed list every daemon reads, so it never shrinks for a far end still reading it; an extension's
// job travels as `job`, which a daemon from before ignores.
test("a turn names a job every daemon knows as runRole, any other as job, and both read back", () => {
    expect(jobFields(`maintenance-chore`)).toEqual({ runRole: `maintenance-chore` });
    expect(jobFields(`nightly-audit`)).toEqual({ job: `nightly-audit` });
    for (const role of [...ROLES_BEFORE_CONTRIBUTIONS.map(({ id }) => id), `nightly-audit`]) {
        expect(AgentTurnSchema.parse({ prompt: `go`, ...jobFields(role) }), role).toMatchObject(jobFields(role));
    }
    expect(AgentTurnSchema.safeParse({ prompt: `go`, runRole: `nightly-audit` }).success).toBe(false);
});
