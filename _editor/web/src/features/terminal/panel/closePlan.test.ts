import type { TerminalTab } from "../useTerminal";
import { hasWork, sessionsIn } from "./closePlan";

// Pins what a close names: busy is a command on a session that is not a process's log view, a log view is no session
// to bring back, and the receipt says what the one terminal ran (else its name) or how many went.

const shell = (name: string, over: Partial<TerminalTab> = {}): TerminalTab => ({ name, kind: `shell`, running: true, activityAt: 0, ...over });
const idle = shell(`idle`);
const build = shell(`build`, { command: `pnpm run build --filter @intentic/web-and-more` });
const logs = shell(`logs`, { kind: `process`, command: `tail -f` });

it(`calls busy only a session with a command that is not a process view`, () => {
    expect([idle, build, logs, undefined].map(hasWork)).toEqual([false, true, false, false]);
});

it(`counts the sessions a close ends, in strip order, leaving log views out`, () => {
    expect(sessionsIn([idle, build, logs], [`logs`, `build`, `idle`])).toEqual([idle, build]);
});
