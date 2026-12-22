import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { fileWithInbox } from "./report-intake.js";

test("with no extension keeping the issues inbox, the hand-off is not now rather than lost", async () => {
    const root = mkdtempSync(join(tmpdir(), "account-inbox-"));
    const filing = await fileWithInbox(
        {
            workspace: { root },
            files: { read: async () => undefined },
            capabilities: { list: async () => [] },
            config: unstubbed<Services["config"]>("config", { extensionsDir: join(root, "extensions"), historyRoot: join(root, "history") }),
            extensionBackend: unstubbed<Services["extensionBackend"]>("extensionBackend", {}),
            automations: unstubbed<Services["automations"]>("automations", {}),
            logger: unstubbed<Services["logger"]>("logger", {}),
        },
        {
            report: { kind: "detection", message: "GET /api/orders answered 500 for order 81231" },
            times: 1,
            sender: { sandboxId: "aaaaaaaaaaaa", sandboxName: "ops", project: "github.com/acme/app" },
        },
        Date.now(),
    );
    expect(filing).toEqual({ kind: "later", why: "this sandbox has no issues inbox switched on (the Issues extension)" });
});
