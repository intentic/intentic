import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { resetSandboxScope } from "@intentic/extension-api";
import { computed } from "vue";
import * as agentActions from "../../../../models/fleet/agentActions";
import { type WayOut, wayOutOf } from "../../../../models/conversations/endings/wayOut";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { mounting } from "../../../../testing/mounting";
import ChatWayOutStrip from "./ChatWayOutStrip.vue";

const mount = mounting();
afterEach(() => resetSandboxScope());

const BROKEN = wayOutOf({ status: `error`, failureCode: `workspace-broken` })!;
const REPEATED = wayOutOf({ status: `error`, failureRepeats: 3 })!;
const ASKED: ChatMessage[] = [
    { id: 1, role: `user`, text: `add retries`, rewindIndex: 0 },
    { id: 2, role: `assistant`, text: `done` },
];

// Out of a wall a press would only hit again: the new chat starts above the words nothing answered, on the files the old
// one had, or carries all of it once the model answered. The held words go to its composer, never sent by themselves.
it.each<[string, WayOut, boolean, ChatMessage[], [number, `then` | `now`]]>([
    [
        `a copy of the workspace that can't be set up`,
        BROKEN,
        true,
        [...ASKED, { id: 3, role: `user`, text: `now test the timeout`, rewindIndex: 1 }, { id: 4, role: `notice`, text: `The copy could not be set up.` }],
        [2, `then`],
    ],
    [`a failure that keeps coming back`, REPEATED, false, [...ASKED, { id: 3, role: `notice`, text: `Exited with code 1.` }], [3, `now`]],
])(`continues in a new chat out of %s`, (_name, wayOut, isolated, rows, forked) => {
    const chat = new Conversation(`c1`);
    chat.isolated.value = isolated;
    chat.transcript.adopt(rows);
    chat.queue.hear({ items: [{ id: `m1`, text: `and fix the call sites`, voice: `person`, queuedAt: 1, revision: 1 }], revision: 1, paused: `refused` });
    const fork = new Conversation(`fork`);
    // Built before the strip mounts, so the fork spied on is the one the strip presses.
    const view = conversationView(computed(() => chat));
    const forkAt = jest.spyOn(view, `forkAt`).mockReturnValue(fork);
    const element = mount(ChatWayOutStrip, { wayOut }, { provides: [{ key: PANE_VIEW, value: view }] });
    [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Continue in a new chat`))!.click();
    expect(forkAt.mock.calls).toEqual([forked]);
    expect(fork.draft.value).toBe(`and fix the call sites`);
});

// The way off a runner that can't take the chat's turns was in a menu of the composer, while the failure offered Continue
// (breeze-4vhr, 2026-12-28).
it(`moves a chat off the runner that can't take it, and says there why it could not`, async () => {
    const chat = new Conversation(`c1`);
    chat.runner.value = `omen`;
    chat.transcript.adopt(ASKED);
    const move = jest.spyOn(agentActions, `moveAgentHere`).mockRejectedValue(new Error(`the runner "omen" is offline`));
    const view = conversationView(computed(() => chat));
    const element = mount(ChatWayOutStrip, { wayOut: wayOutOf({ status: `error`, failureCode: `runner-unfit`, runner: `omen` })! }, { provides: [{ key: PANE_VIEW, value: view }] });
    expect(element.textContent).toContain(`omen`);
    expect([...element.querySelectorAll(`button`)].map((button) => button.textContent?.trim())).toEqual([`Try again`, `Move here`]);
    [...element.querySelectorAll(`button`)].at(-1)!.click();
    await waitFor(() => expect(element.textContent).toContain(`is offline`));
    expect(move.mock.calls).toEqual([[`c1`]]);
});
