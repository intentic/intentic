import { refuse } from "@intentic/contract-serve";
import { roleSetupId, withJobsPlaced } from "@intentic/sandbox-contract/models/model-setups";
import { type Automation, automationJob, type AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { automationApprovals, automationCatalog, automationsList, checkDemoSource, deleteAutomation, resolveApproval, saveAutomation } from "../../fixture/automations";
import { addDemoBlock, demoBlocks, demoInputs, keepDemoBlock, liftDemoBlock } from "../../fixture/automations/blocks";
import { approveWake, rotateAutomationToken, runAutomation, sendersOf, setAutomationEnabled } from "./wakes";
import { type Doors, okAfter } from "../doors";
import { pushRuntime } from "../runtimePush";
import { currentLadder, currentSettings, writeSettings } from "../account/preferences";

// The rung each automation's job is on is the settings' to say, as the daemon's list reads it, so a job moved on the
// Jobs page, or on the page of the role it wears, moves here too.
const onItsRung = ({ setup: _seeded, ...automation }: AutomationSummary): AutomationSummary => {
    const setup = roleSetupId(currentLadder(), automationJob(automation.id));
    return setup === undefined ? automation : { ...automation, setup };
};
const save = (automation: Automation): void => {
    const { setup } = automation;
    if (setup !== undefined) {
        writeSettings({ ...currentSettings(), roleSetups: withJobsPlaced(currentLadder(), [], [automationJob(automation.id)], () => setup) });
    }
    saveAutomation(Date.now(), automation);
};

// The fixture is the store: saving, switching, deleting and clearing a held wake change the next read, and firing one
// (or approving a held fire) starts a conversation on the board whose run lands in the history when it ends
// (daemon/wakes.ts).
export const automationsDoors = {
    list: () => ({ automations: automationsList(Date.now()).map(onItsRung) }),
    // What can wake an agent and what it can start from, for the composer's source picker.
    catalog: () => automationCatalog(),
    // A source's check, answered from the fixture: the demo reaches no registry, GitHub or page.
    check: ({ source }) => checkDemoSource(source),
    pendingList: () => ({ approvals: automationApprovals(Date.now()), unreadable: [] }),
    upsert: (automation) => okAfter(() => save(automation)),
    setEnabled: ({ id, enabled }) => okAfter(() => setAutomationEnabled(id, enabled)),
    remove: ({ id }) => okAfter(() => deleteAutomation(Date.now(), id)),
    rotateToken: ({ id }) => rotateAutomationToken(id),
    run: ({ id }) => okAfter(() => runAutomation(id)),
    senders: ({ provider }) => ({ senders: sendersOf(provider, Date.now()) }),
    approve: ({ id }) => okAfter(() => approveWake(id)),
    reject: ({ id }) => okAfter(() => resolveApproval(Date.now(), id)),
} satisfies Doors<`automations`>;

// Whom no agent is started on by itself, over the fixture (fixture/automations/blocks.ts): kept and lifted for real, so the shelf in
// Automations moves. Nothing the demo's board shows came from a blocked sender, so a check stops nothing.
export const blocksDoors = {
    list: () => ({ blocks: demoBlocks(Date.now()) }),
    inputs: ({ block, limit }) => ({ inputs: demoInputs(Date.now(), block).slice(0, limit) }),
    add: (block) => {
        const added = addDemoBlock(Date.now(), block);
        pushRuntime(`blocks`);
        return added;
    },
    keep: ({ id }) => {
        const kept = keepDemoBlock(Date.now(), id) ?? refuse(`No standing block is named "${id}".`, 404);
        pushRuntime(`blocks`);
        return kept;
    },
    lift: ({ id, handOver }) => {
        const block = liftDemoBlock(Date.now(), id) ?? refuse(`No standing block is named "${id}".`, 404);
        pushRuntime(`blocks`);
        return { block, handedOver: handOver === true ? block.stopped : 0 };
    },
    check: () => ({ blocked: [] }),
} satisfies Doors<`blocks`>;
