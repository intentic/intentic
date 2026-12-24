import type { ExtensionServerApi } from "@intentic/extension-api";
import { jobOnLadder } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import { CURATOR_JOB } from "./curator.js";
import type { NetworkStore } from "./store.js";

/* WHETHER A SCHEDULED READ STARTS THE CURATOR (2026-12-24): its job, `network-curator`, being on a rung of the model
   ladder (Sandbox ▸ Agent ▸ Jobs), as every other job a sandbox starts unasked is switched. Until then this extension's
   own `autoCurate` setting, off as shipped, said so whatever the job's rung, and taking the job off the ladder stopped
   nothing. Curate now is a press, and runs either way.

   What a sandbox had is carried onto the job once, before the switch first answers: only a setting stored on leaves the
   job on the rung it is on. Stored off, or never touched, the job goes off the ladder, so no run starts that the owner
   had not asked for. The mark that it was carried is in the store; until it is, nothing starts. */

// The setting the manifest no longer declares; a value stored under it is still in the settings read.
const AUTO_CURATE = `autoCurate`;
const CARRIED = `auto-curate-carried`;

type SwitchApi = Pick<ExtensionServerApi, `daemon` | `settings`>;

/** Carries the `autoCurate` setting onto the curator's job, once per store. Rejects, unmarked, when it could not. */
export const carryAutoCurate = async (api: SwitchApi, store: NetworkStore): Promise<void> => {
    if (store.flag(CARRIED)) {
        return;
    }
    if ((await api.settings.get())[AUTO_CURATE] !== true) {
        await api.daemon.rpc.settings.ownJob({ job: CURATOR_JOB });
    }
    store.setFlag(CARRIED);
};

/** Whether the curator starts by itself now, read from the ladder at each ask: nothing announces that a job moved. */
export const curatesUnasked = async (api: SwitchApi, store: NetworkStore): Promise<boolean> => {
    await carryAutoCurate(api, store);
    return jobOnLadder((await api.daemon.rpc.settings.modelRoles()).roles, CURATOR_JOB);
};
