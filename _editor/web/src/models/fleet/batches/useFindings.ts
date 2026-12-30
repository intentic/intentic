import type { Findings, FindingsStart } from "@intentic/sandbox-contract/schemas/findings";
import { computed } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { type ProcedureOutput, sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { optimisticUpdate } from "../../../lib/optimistic";
import { queryClient } from "../../../lib/queryPersistence";
import { rpcKey } from "../../../lib/queryKeys";

// What was found through the day and waits for tonight's agents (sandbox-contract schemas/findings.ts). Each press answers
// with the whole list as it then stands, which is what the board draws next.

const written = async (press: Promise<Findings>): Promise<void> => {
    queryClient.setQueryData(rpcKey(`findings.list`), await press);
};

export const timeFindings = (start: FindingsStart): Promise<void> => written(sandboxRpc.findings.time(start));

export const startFindingsNow = (): Promise<void> => written(sandboxRpc.findings.now());

/** Leaves one out, or takes it back in. Its row says so on the press. */
export const leaveFinding = (id: string, left: boolean): Promise<void> => {
    const marked =
        (value: boolean) =>
        (findings: ProcedureOutput<`findings.list`>): Findings => ({ ...findings, waiting: findings.waiting.map((one) => (one.id === id ? { ...one, left: value } : one)) });
    return optimisticUpdate(rpcKey(`findings.list`), marked(left), () => written(sandboxRpc.findings.leave({ id, left })), { undo: marked(!left) });
};

export const useFindings = () => {
    const { query } = useSandboxQuery({ ...rpcQuery(`findings.list`), enabled: () => supportsRoute(`findings.list`) });
    return { findings: computed(() => query.data.value) };
};
