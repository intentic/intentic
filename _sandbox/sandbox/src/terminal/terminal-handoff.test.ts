import { endsAtPersonPrompt, terminalHandoff } from "./terminal-handoff.js";

test("an output tail reads as a person's prompt when it ends asking for a secret, a yes or no, a key or a touch", () => {
    for (const tail of [
        "[sudo] password for radar:",
        "Enter passphrase for key '/root/.ssh/id_ed25519': ",
        "This command requires a one-time password.\nEnter OTP:",
        "npm error code EOTP\nnpm error This operation requires a one-time password from your authenticator.",
        "Do you want to continue? [Y/n]",
        "Are you sure you want to continue connecting (yes/no/[fingerprint])?",
        "Proceed (y/N)? ",
        "Press Enter to continue",
        "Confirm user presence for key ED25519-SK SHA256:abc",
        "Touch your security key to authenticate",
        "\u001b[1mVerification code:\u001b[0m ",
        "Password: \n\n--- command still running in tmux window run · output so far: /tmp/x/out",
    ]) {
        expect([tail, endsAtPersonPrompt(tail)]).toEqual([tail, true]);
    }
});

test("a log that only mentions such words, or asked long before its end, is not a prompt", () => {
    for (const tail of [
        "✓ rejects a wrong password\n✓ hashes the passphrase\n12 pass",
        "I never saw the OTP arrive",
        "set PASSWORD in .env to change it\nServer listening on :3000",
        "Password: \nline 2\nline 3\nline 4\nline 5\nstill compiling…",
        "",
    ]) {
        expect([tail, endsAtPersonPrompt(tail)]).toEqual([tail, false]);
    }
});

test("the hand-off is named as the turn's tool list spells it", () => {
    expect(terminalHandoff(undefined, true)).toEqual({ tool: "mcp__terminal__request_help", deferred: true });
    expect(terminalHandoff("oc_", false)).toEqual({ tool: "oc_terminal_request_help", deferred: false });
});
