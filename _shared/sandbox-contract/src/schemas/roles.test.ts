import { MODEL_ROLE_ID_MAX } from "@intentic/extension-manifest";
import type { ModelSource } from "../models/model-pins.js";
import { ModelRoleSchema } from "../models/model-roles.js";
import type { ModelPin } from "./agent.js";
import { automationJob } from "./automations.js";
import { roleJob, roleModels } from "./roles.js";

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
