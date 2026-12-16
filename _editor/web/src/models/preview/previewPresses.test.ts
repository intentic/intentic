// A server of a fanned-out repo, forwarded from its app's Browsers tab, opens as a tab of its own. The tab used to open it
// with an emit after the forward answered, which reached nobody once the tab had closed or the view had gone: the
// forward went through and no tab ever opened. The forward's own work opens it now, with no view behind it at all.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { browsersFront, browsersPinned, showTab } from "../../workbench/browsers/browsersSurface";
import { forgetOperations, runOperation } from "../../workbench/operations/operations";
import { forwardPress, PREVIEW_FORWARD } from "./previewPresses";

const from = { id: `repo:shop` };
let answer: (id: string | undefined) => void = () => undefined;
const forward = (): Promise<string | undefined> => new Promise((resolve) => (answer = resolve));

beforeEach(() => {
    // The strip is kept per sandbox in storage, so each case starts from none.
    localStorage.clear();
    resetSandboxScope();
    showTab({ kind: `preview`, id: from.id });
});
afterEach(() => {
    forgetOperations();
});

it(`opens the target a server became, in front, when the tab that pressed is still in front`, async () => {
    const pressed = runOperation(PREVIEW_FORWARD(from.id), forwardPress(from, 5173, forward));
    answer(`port:5173`);
    await pressed;

    expect(browsersPinned.value).toContainEqual({ kind: `preview`, id: `port:5173` });
    expect(browsersFront.value).toEqual({ kind: `preview`, id: `port:5173` });
});

it(`puts it on the strip, behind the tab the reader went to, when the forward answers after they moved on`, async () => {
    const pressed = runOperation(PREVIEW_FORWARD(from.id), forwardPress(from, 5173, forward));
    showTab({ kind: `preview`, id: `repo:docs` });
    answer(`port:5173`);
    await pressed;

    expect(browsersPinned.value).toContainEqual({ kind: `preview`, id: `port:5173` });
    expect(browsersFront.value).toEqual({ kind: `preview`, id: `repo:docs` });
});

it(`opens nothing for a server that got no public address, and says so as the forward's failure`, async () => {
    const pressed = runOperation(PREVIEW_FORWARD(from.id), forwardPress(from, 5173, forward));
    answer(undefined);
    const ended = await pressed;

    expect(ended).toMatchObject({ kind: `ran`, run: { state: `failed` } });
    expect(browsersPinned.value).not.toContainEqual({ kind: `preview`, id: `port:5173` });
});
