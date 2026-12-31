import { refuse } from "@intentic/contract-serve";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { demoState } from "../../states";
import { demoExtensions } from "./extensionList";
import { okAfter } from "../doors";

// What the sandbox did about two extensions that failed the others (`?faults=extensions`): one runs apart from them and
// needs nobody, one failed there as well and waits to be started again. In the words the extension host uses.

const APART = `intentic.slack`;
const STOPPED = `intentic.telegram`;

let started = false;

/** The rows with what became of the two, as the list sends them. */
export const withFaults = (rows: ExtensionSummary[]): ExtensionSummary[] => {
    if (demoState(`faults`) !== `extensions`) {
        return rows;
    }
    const at = new Date(Date.now() - 40 * 60_000).toISOString();
    const movedOut = { at, why: `it kept its thread busy for 2 seconds without letting anything else run` };
    const why = `it ran out of memory (it may use 512 MB)`;
    return rows.map((row): ExtensionSummary => {
        if (row.id === APART) {
            return { ...row, processes: [{ name: `gateway`, state: `running`, runsIn: `thread`, movedOut }] };
        }
        if (row.id !== STOPPED) {
            return row;
        }
        return {
            ...row,
            processes: [
                started
                    ? { name: `gateway`, state: `running`, runsIn: `thread`, movedOut: { at, why } }
                    : { name: `gateway`, state: `error`, detail: why, runsIn: `thread`, movedOut: { at, why }, switchedOff: { at, why } },
            ],
        };
    });
};

export const startAgain = (id: string) => {
    if (id !== STOPPED || started || !demoExtensions().some((extension) => extension.id === id)) {
        return refuse(`nothing of ${id} is switched off`, 409);
    }
    return okAfter(() => {
        started = true;
    });
};
