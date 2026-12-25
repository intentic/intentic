import { remembersPrompt } from "./prompt-capture.js";

// Which hidden prompts are worth remembering. netd edits the line itself (its
// term/hidden.blood has those tests); the capture's way to the owner's computer is terminal-capture.test.ts.

describe("which prompts are remembered", () => {
    test.each(["Password:", "Password for npm:", "[sudo] password for radar:", "Enter passphrase for key '/root/.ssh/id_ed25519':", "Passwort:", "radar@build-01's password:"])(
        "%s is a password prompt",
        (prompt) => expect(remembersPrompt(prompt)).toBe(true),
    );
    test.each(["Enter OTP:", "Enter one-time password:", "Verification code:", "2FA code:", "Authenticator code:", "Enter the 6-digit code:", "One-time password (OTP):", "PIN:", "$ ", "Username:"])(
        "%s is not",
        (prompt) => expect(remembersPrompt(prompt)).toBe(false),
    );
});
