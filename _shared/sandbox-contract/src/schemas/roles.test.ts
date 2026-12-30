import { MODEL_ROLE_ID_MAX } from "@intentic/extension-manifest";
import type { ModelSource } from "../models/model-pins.js";
import { ModelRoleSchema } from "../models/model-roles.js";
import type { ModelPin } from "./agent.js";
import { automationJob } from "./automations.js";
import { answeringRole, matchableRoles, namedRoles, type Role, roleJob, roleModels, STARTING_ROLE } from "./roles.js";

// What a role runs on is where its job stands on the model ladder. The job's id is stored in settings, so how it is made is
// pinned here, and a role on no rung has to answer "nothing", never "no models".

const opus: ModelPin = { provider: `claude`, model: `claude-opus-5-5` };
const swe: ModelPin = { provider: `devin`, model: `swe-2-flash-medium` };
const CLAUDE: ModelSource = { provider: `claude`, ready: true, models: [opus.model] };
const DEVIN: ModelSource = { provider: `devin`, ready: true, models: [swe.model] };

describe(`the job a role is`, () => {
    test(`carries the role's id, apart from an automation's of the same name`, () => {
        expect(roleJob(`x-grow`)).toBe(`role-x-grow`);
        expect(roleJob(`x-grow`)).not.toBe(automationJob(`x-grow`));
    });

    test(`is a job's id whatever the role's id holds, and stays each role's own`, () => {
        const ids = [`X_Growth`, `x-growth`, `x_growth`, `r`.repeat(60), `${`r`.repeat(59)}s`];
        const jobs = ids.map(roleJob);
        expect(new Set(jobs).size).toBe(ids.length);
        for (const job of jobs) {
            expect(ModelRoleSchema.parse(job)).toBe(job);
            expect(job.length).toBeLessThanOrEqual(MODEL_ROLE_ID_MAX);
        }
    });
});

describe(`what a role runs on`, () => {
    const settings = { modelSetups: [{ id: `setup-1`, name: `X growth`, pins: [swe, opus] }], roleSetups: { "role-x-grow": `setup-1` } };

    test(`is its rung's list, less what is not connected`, () => {
        expect(roleModels({ id: `x-grow` }, settings, [CLAUDE, DEVIN])).toEqual([swe, opus]);
        expect(roleModels({ id: `x-grow` }, settings, [CLAUDE])).toEqual([opus]);
    });

    test(`is nothing on no rung, which leaves it to the chat or the job it is worn in`, () => {
        expect(roleModels({ id: `x-studio` }, settings, [CLAUDE, DEVIN])).toEqual([]);
        expect(roleModels({ id: `x-studio` }, { modelSetups: [] }, [CLAUDE, DEVIN])).toEqual([]);
    });

    test(`is the list its card still holds, where one could not be moved`, () => {
        expect(roleModels({ id: `x-grow`, models: [opus] }, settings, [CLAUDE, DEVIN])).toEqual([opus]);
    });
});

describe(`the names there are to call`, () => {
    const card = (id: string, wakeWord?: string) => ({ id, ...(wakeWord === undefined ? {} : { wakeWord }) });
    const ids = (roles: readonly { readonly id: string }[]) => roles.map(({ id }) => id);

    test(`are the first four, in the order of the file, and one role's each`, () => {
        const roles = [card(`quiet`), card(`max`, `Max`), card(`other-max`, `max`), card(`teni`, `Teni`), card(`kira`, `Kira`), card(`oskar`, `Oskar`), card(`late`, `Bruno`)];
        expect(ids(namedRoles(roles))).toEqual([`max`, `teni`, `kira`, `oskar`]);
    });

    test(`a conversation answers to its own role's, else to the first`, () => {
        const roles = [card(`quiet`), card(`teni`, `Teni`), card(`max`, `Max`)];
        expect(answeringRole(roles, `max`)?.wakeWord).toBe(`Max`);
        expect(answeringRole(roles, `quiet`)?.wakeWord).toBe(`Teni`);
        expect(answeringRole(roles, undefined)?.wakeWord).toBe(`Teni`);
        expect(answeringRole([card(`quiet`)], `quiet`)).toBeUndefined();
    });

    test(`a role with nothing but a name is matched to no chat; one that says what it is for still is`, () => {
        const briefed = { ...STARTING_ROLE, id: `max`, brief: `Reviews pull requests.` };
        const homed = { ...STARTING_ROLE, id: `docs`, workspace: { startIn: `docs` } };
        const roles: readonly Role[] = [STARTING_ROLE, briefed, homed, { id: `quiet`, capabilities: [] }];
        expect(ids(matchableRoles(roles))).toEqual([`max`, `docs`, `quiet`]);
    });
});
