import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import bootSignInStack from "../signin/boot.js";
import { announceDaemons, SANDBOX_PACKAGE, type TwoDaemons } from "./copies-tier.js";

const token = (): string => randomBytes(16).toString(`base64url`);

// The sign-in tier whole, then the two daemons (the sandbox's src/copies/two-daemons.testing.ts) beside it.
export default async function globalSetup(): Promise<() => Promise<void>> {
    const stopStack = await bootSignInStack();
    const tokens = { from: token(), to: token() };
    const child = spawn(`bun`, [`--conditions=@intentic/src`, `src/copies/two-daemons.testing.ts`, tokens.from, tokens.to], {
        cwd: SANDBOX_PACKAGE,
        stdio: [`pipe`, `pipe`, `inherit`],
    });
    const teardown = async (): Promise<void> => {
        if (child.exitCode === null) {
            child.stdin.end();
            await once(child, `exit`);
        }
        await stopStack();
    };
    try {
        for await (const line of createInterface({ input: child.stdout })) {
            if (line.startsWith(`{"from"`)) {
                // SAFETY: the one line of that shape the script prints.
                const { from, to } = JSON.parse(line) as TwoDaemons;
                announceDaemons({ from: { ...from, connectToken: tokens.from }, to: { ...to, connectToken: tokens.to } });
                return teardown;
            }
        }
        throw new Error(`the daemons ended before they said where they are`);
    } catch (error) {
        await teardown();
        throw error;
    }
}
