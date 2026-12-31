import type { AutoUpdateHold } from "@intentic/sandbox-contract/schemas/updates";
import type { Services } from "../../composition.js";
import { appOnScreen } from "../../desktop/on-screen-apps.js";
import { peopleAtEditor } from "../../system/presence.js";
import { type QuietActivity, quietHolds } from "../../seams/restart/quiet-holds.js";
import { lastTerminalActivity } from "../../system/sleep/idle-stop.js";
import { nextPromisedWake } from "../promised-wakes.js";
import { workingNames, workingNow } from "../working-now.js";

// IS THIS A GOOD MOMENT TO RESTART THE SANDBOX? What the automatic update, a rebuild asked to wait and a checkout
// rebuild's restart each read before they start it (seams/restart/quiet-holds.ts says what of it holds them).

/** Everything mid-flight that a restart would cut, by the name the board or the run shows it under, once each. */
export const restartWork = (services: Pick<Services, "agents" | "conversations">): Pick<QuietActivity, "working" | "jobs"> => {
    const items = workingNow(services, "restart");
    const named = (jobs: boolean): string[] => [...new Set(items.filter((item) => (item.kind === "job") === jobs).map((item) => item.name))];
    return { working: named(false), jobs: named(true) };
};

/** Everything a switch of the daemon's program would cut, by name: an install or a check it runs too, whose end only it hears. */
export const switchWork = (services: Pick<Services, "agents" | "conversations" | "processes">): string[] => [
    ...workingNames(services, "switch"),
    ...services.processes.jobKeys().map((key) => key.replaceAll("--", " ")),
];

/** What is going on here now; `except`, the person who asked for the restart (by email), is not counted among the people. */
export const quietActivity = async (services: Services, except?: string): Promise<QuietActivity> => {
    // The soonest moment the sandbox promised somebody (promised-wakes.ts): an automation's next run, a cron's too, unlike
    // idle-stop (a restart landing on its minute would fire it late for nothing), a scheduled message, a held turn booked
    // for its reset, an approved post and a held wake's countdown.
    const [terminalAt, dueAt, screenApp] = await Promise.all([lastTerminalActivity(), nextPromisedWake(services, "restart"), appOnScreen()]);
    return { ...restartWork(services), people: peopleAtEditor(except), screenApp, terminalAt, dueAt: dueAt ?? 0 };
};

/** What a restart asked for at `since` waits for now; empty means it may start. */
export const quietHoldsNow = async (services: Services, since: number, askedBy: string | undefined): Promise<AutoUpdateHold[]> =>
    quietHolds(await quietActivity(services, askedBy), since, Date.now());
