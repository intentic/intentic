import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cancelDevinLogin, devinLoginOpen, finishDevinLogin, startDevinLogin } from "./devin-login.js";

/* A sign-in through the real terminal and opener, Devin's CLI stood in by a shell script. */

let dir = "";
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "devin-login-test-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});
const cliOf = async (script: string): Promise<string> => {
    const cli = join(dir, "devin");
    await writeFile(cli, `#!/bin/sh\n${script}\n`);
    await chmod(cli, 0o755);
    return cli;
};

// Devin's CLI opens its page with `xdg-open` and never reads BROWSER, and a published image carries no xdg-open: there it
// printed no address and waited, and Connect failed with "did not offer a sign-in page in time". The stand-in answers
// the menu as the CLI does and opens its page with BROWSER cleared, so only an opener on its PATH can catch the page.
test("a browser sign-in catches the page the CLI opens through xdg-open, and takes no other sign-in's landing", async () => {
    const page = "https://app.devin.ai/auth/cli/continue?redirect_uri=http%3A%2F%2F127.0.0.1%3A45267%2Fcallback&state=s1&code_challenge=c1";
    const cli = await cliOf(`printf 'How would you like to log in?\\n'\nread -r _\nenv -u BROWSER xdg-open '${page}' || exit 3\nsleep 60`);

    const started = await startDevinLogin(cli, "browser");
    expect(started.url).toBe(page);
    expect(started.landing).toEqual({ host: "127.0.0.1", port: 45267, path: "/callback", state: "s1" });

    await expect(finishDevinLogin(started.handshake, "http://127.0.0.1:45267/callback?code=c&state=another")).rejects.toThrow("different sign-in");
    // Nothing was handed to the CLI, so the person can still paste the right one.
    expect(devinLoginOpen(started.handshake)).toBe(true);
    cancelDevinLogin(started.handshake);
}, 20_000);

test("a code pasted into the manual flow is redeemed by the CLI, and its key comes back with who it belongs to", async () => {
    // As `devin auth status` 3000.11 prints it.
    const status = "Logged in (via Devin).\\n\\nUser:\\n  Name:              Dev\\n  Email:             dev@example.com\\n\\nAccount:\\n  Plan:              Free\\n";
    const cli = await cliOf(`if [ "$2" = status ]; then printf '${status}'; exit 0; fi
printf 'Visit \\033]8;;https://app.devin.ai/continue?state=s1\\033\\\\https://app.devin.ai/continue?state=s1\\033]8;;\\033\\\\ to sign in.\\n'
read -r code
[ "$code" = good ] || { echo 'Error: Invalid code'; exit 1; }
mkdir -p "$XDG_DATA_HOME/devin"
echo 'windsurf_api_key = "devin-abc"' > "$XDG_DATA_HOME/devin/credentials.toml"`);

    const refused = await startDevinLogin(cli, "manual");
    await expect(finishDevinLogin(refused.handshake, "bad")).rejects.toThrow("Devin did not accept that sign-in: Error: Invalid code");

    const started = await startDevinLogin(cli, "manual");
    expect(started.url).toBe("https://app.devin.ai/continue?state=s1");
    expect(await finishDevinLogin(started.handshake, " good ")).toEqual({ apiKey: "devin-abc", email: "dev@example.com", plan: "Free" });
    expect(devinLoginOpen(started.handshake)).toBe(false);
});
