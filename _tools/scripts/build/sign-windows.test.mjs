// Pins how sign-windows.sh comes by its Azure token: a server that is away for a moment is asked again, one that says no
// ends the signing there, and what is signed with is the token that came. curl is the real one, sent to a server here.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./sign-windows.sh", import.meta.url));

// Signs a file while the job's token server and Azure's answer with these statuses, one a request. The last one stays.
const signs = async (statuses) => {
    const dir = mkdtempSync(join(tmpdir(), "sign-windows-"));
    const asked = { job: 0, azure: 0 };
    const server = createServer((request, response) => {
        const who = request.url.startsWith("/job") ? "job" : "azure";
        const status = statuses[who][Math.min(asked[who]++, statuses[who].length - 1)];
        response.writeHead(status, { "content-type": "application/json" });
        response.end(status === 200 ? JSON.stringify(who === "job" ? { value: "job-token" } : { access_token: "azure-token" }) : "{}");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const here = `http://127.0.0.1:${server.address().port}`;
    const curl = execFileSync("bash", ["-c", "command -v curl"], { encoding: "utf8" }).trim();
    writeFileSync(join(dir, "curl"), `#!/bin/bash\nexec ${curl} "\${@/#https:\\/\\/login.microsoftonline.com/${here.replaceAll("/", "\\/")}/azure}"\n`, { mode: 0o755 });
    writeFileSync(join(dir, "jsign"), `#!/bin/bash\nprintf %s "$WINDOWS_SIGN_STOREPASS" >${dir}/signed-with\n`, { mode: 0o755 });
    writeFileSync(join(dir, "a.exe"), "MZ");
    const env = {
        PATH: `${dir}${delimiter}${process.env.PATH}`,
        WINDOWS_SIGN_TOOL: "jsign",
        WINDOWS_SIGN_STORETYPE: "TRUSTEDSIGNING",
        WINDOWS_SIGN_STORE: "store",
        WINDOWS_SIGN_ALIAS: "alias",
        AZURE_TENANT_ID: "tenant",
        AZURE_CLIENT_ID: "client",
        ACTIONS_ID_TOKEN_REQUEST_URL: `${here}/job?v=1`,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
    };
    const failed = await new Promise((resolve) => execFile("bash", [SCRIPT, join(dir, "a.exe")], { env }, (error) => resolve(error !== null)));
    server.close();
    let token;
    try {
        token = readFileSync(join(dir, "signed-with"), "utf8");
    } catch {
        // nothing was signed, which is what a refusal is to end in.
    }
    return { failed, token, asked };
};

test("a token server that is away for a moment is asked again, and the file is signed with the token that comes", async () => {
    assert.deepEqual(await signs({ job: [503, 200], azure: [503, 200] }), { failed: false, token: "azure-token", asked: { job: 2, azure: 2 } });
});

test("a refusal is not asked twice, and signs nothing: without the job's token Azure is not asked at all", async () => {
    assert.deepEqual(await signs({ job: [401], azure: [200] }), { failed: true, token: undefined, asked: { job: 1, azure: 0 } });
    assert.deepEqual(await signs({ job: [200], azure: [401] }), { failed: true, token: undefined, asked: { job: 1, azure: 1 } });
});
