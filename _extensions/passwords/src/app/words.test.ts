import type { UnlockWay } from "./port.js";

// What Lock costs, in the way this vault unlocks, and when an unlock ends, as the lock chip says it.

const { registerExtensionMessages } = await import("@intentic/extension-ui/i18n");
const { messages, PASSWORDS_EXTENSION_ID } = await import("../i18n.js");
await registerExtensionMessages(PASSWORDS_EXTENSION_ID, messages);
const { lockChipLine, nextUnlockLine } = await import("./words.js");

describe(`the lock's words`, () => {
    it(`says what Lock costs, and when an unlock ends`, () => {
        const hello: readonly UnlockWay[] = [`hello`, `passphrase`];
        expect(nextUnlockLine(hello, `windows`)).toBe(`The next unlock asks for Windows Hello.`);
        expect(nextUnlockLine([`passphrase`], `windows`)).toBe(`The next unlock asks for your passphrase.`);
        expect(nextUnlockLine([`passphrase`], `linux`)).toBe(`The next unlock asks for your computer's password.`);
        const now = Date.UTC(2026, 11, 21, 12);
        expect(lockChipLine(undefined, now)).toBe(`Unlocked`);
        expect(lockChipLine(now + 3650 * 86_400_000, now)).toBe(`Unlocked`);
        expect(lockChipLine(now + 15 * 60_000, now)).toMatch(/^Unlocked · locks \d/u);
        expect(lockChipLine(now + 30 * 86_400_000, now)).toMatch(/^Unlocked · locks /u);
    });
});
