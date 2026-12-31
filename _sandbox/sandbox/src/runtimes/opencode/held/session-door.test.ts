import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client";
import { unstubbed } from "@intentic/testing";
import { realYield, waitFor } from "@intentic/testing/bun";
import { permissionAnswers, permissionAskOf, type SessionJudge } from "../opencode-permissions.js";
import { sessionDoor } from "./session-door.js";

// Who speaks for a session of a server that outlived a daemon: its turn, waited for while it may come, and nobody's yes ever.

const judge = unstubbed<SessionJudge>("judge", { gate: undefined as never });
const GRACE_MS = 30;

// What an ask came to within `ms`: its judge, `none`, or `waits`.
const within = (answer: Promise<SessionJudge | undefined>, ms: number): Promise<string> =>
    Promise.race([answer.then((found) => (found === undefined ? "none" : "judged")), new Promise<string>((resolve) => setTimeout(resolve, ms, "waits"))]);

const opened = () => {
    const judges = new Map<string, SessionJudge>();
    return { judges, door: sessionDoor(judges, GRACE_MS) };
};

test("a session with a turn is answered for at once, and one nobody comes for is not, after a moment", async () => {
    const { judges, door } = opened();
    judges.set("ses_1", judge);
    expect(await within(door.judgeOf("ses_1"), 20)).toBe("judged");
    expect(await within(door.judgeOf("ses_2"), 5)).toBe("waits");
    expect(await within(door.judgeOf("ses_2"), 500)).toBe("none");
});

test("a turn that registers late is found by whoever waits for it", async () => {
    const { judges, door } = opened();
    const asked = door.judgeOf("ses_1");
    judges.set("ses_1", judge);
    door.changed();
    expect(await within(asked, 20)).toBe("judged");
});

test("nothing is refused before the recovery has said which turns go on, and what it gives up on is", async () => {
    const { judges, door } = opened();
    door.expect(["ses_cut", "ses_lost"]);
    door.child("ses_below", "ses_cut");
    const [cut, below, lost, stranger] = ["ses_cut", "ses_below", "ses_lost", "ses_new"].map((session) => door.judgeOf(session));
    expect(await within(Promise.race([cut!, below!, lost!, stranger!]), 4 * GRACE_MS)).toBe("waits");
    expect([door.waiting(), door.expects("ses_new")]).toEqual([true, true]);

    // One turn is not gone on with. While the recovery runs, any session may still be somebody's.
    door.settle("ses_lost");
    door.recovered();
    expect(await Promise.all([within(lost!, 500), within(stranger!, 500)])).toEqual(["none", "none"]);
    expect([door.expects("ses_below"), door.waiting()]).toEqual([true, true]);
    expect(await within(Promise.race([cut!, below!]), 4 * GRACE_MS)).toBe("waits");

    judges.set("ses_cut", judge);
    judges.set("ses_below", judge);
    door.settle("ses_cut");
    expect(await Promise.all([within(cut!, 20), within(below!, 20)])).toEqual(["judged", "judged"]);
    expect(door.waiting()).toBe(false);
});

test("a call asked about with no turn to answer waits for one, and is refused where none comes", async () => {
    const { door, judges } = opened();
    const replies: { readonly requestID: string; readonly decision: string }[] = [];
    const client = unstubbed<OpenCodeClient>("client", {
        permission: unstubbed<OpenCodeClient["permission"]>("permission", {
            reply: async (input) => {
                replies.push({ requestID: input.requestID, decision: input.decision });
            },
        }),
    });
    const ask = permissionAskOf({ id: "evt_1", created: 0, type: "permission.asked", data: { id: "per_1", sessionID: "ses_cut", action: "shell", resources: ["rm -rf build"] } } as OpenCodeEvent)!;
    door.expect(["ses_cut"]);
    permissionAnswers(judges, door).answer(client, ask);
    await new Promise((resolve) => setTimeout(resolve, 3 * GRACE_MS));
    expect(replies).toEqual([]);
    door.settle("ses_cut");
    door.recovered();
    await waitFor(() => expect(replies).toEqual([{ requestID: "per_1", decision: "reject" }]));
    await realYield();
});
