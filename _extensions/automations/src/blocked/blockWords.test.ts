import type { BlockView } from "@intentic/sandbox-contract/schemas/blocks";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { blockMatches, whatOf, whoOf } from "./blockWords";

await registerExtensionMessages(extensionIdOf(manifest), messages);

const block = (over: Partial<BlockView> = {}): BlockView => ({
    id: `b1`,
    all: [{ name: `github.account`, value: `7`, what: `GitHub account`, shown: `mallory`, size: `one` }],
    kind: `spam`,
    why: `Three advertising pull requests.`,
    by: { kind: `agent`, conversationId: `c1` },
    at: 1,
    stopped: 0,
    ...over,
});

test(`a block goes by the name a person knows the sender by, and says where it holds alone`, () => {
    expect(whoOf(block())).toBe(`mallory`);
    expect(whatOf(block())).toBe(`GitHub account`);
    const here = block({ all: [{ name: `github.repository`, value: `acme/web`, what: `GitHub repository`, size: `place` }, ...block().all] });
    expect(whoOf(here)).toBe(`mallory`);
    expect(whatOf(here)).toBe(`GitHub account, only in acme/web`);
});

test(`a whole place, and everybody new on a service, are said as what they are`, () => {
    const place = block({ all: [{ name: `github.repository`, value: `acme/web`, what: `GitHub repository`, size: `place` }] });
    expect([whoOf(place), whatOf(place)]).toEqual([`acme/web`, `GitHub repository`]);
    expect(whoOf(block({ all: [], newcomers: { service: `github`, since: 1 } }))).toBe(`New senders on GitHub`);
});

test(`the filter reads who, why and what it was flagged on`, () => {
    const flagged = block({ on: { title: `Buy followers now` } });
    expect([`MALLORY`, `advertising`, `followers`, ``].map((search) => blockMatches(flagged, search))).toEqual([true, true, true, true]);
    expect(blockMatches(flagged, `alice`)).toBe(false);
});
