import type { BlockView } from "@intentic/sandbox-contract/schemas/blocks";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { whatOf, whoOf } from "./blockWords";

await registerExtensionMessages(extensionIdOf(manifest), messages);

const account = { name: `github.account`, value: `7`, what: `GitHub account`, shown: `mallory`, size: `one` } as const;
const repository = { name: `github.repository`, value: `acme/web`, what: `GitHub repository`, size: `place` } as const;

// Lifting the wrong one lets a spammer start agents again: a block says whom it holds and where.
it.each<[string, Pick<BlockView, `all` | `newcomers`>, string, string]>([
    [`an account everywhere`, { all: [account] }, `mallory`, `GitHub account`],
    [`an account in one place`, { all: [repository, account] }, `mallory`, `GitHub account, only in acme/web`],
    [`a whole place`, { all: [repository] }, `acme/web`, `GitHub repository`],
    [`everybody new on a service`, { all: [], newcomers: { service: `github`, since: 1 } }, `New senders on GitHub`, ``],
])(`names %s`, (_name, block, who, what) => {
    expect([whoOf(block), whatOf(block)]).toEqual([who, what]);
});
