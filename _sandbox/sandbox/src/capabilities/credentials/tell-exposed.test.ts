import { waitFor } from "@intentic/testing/bun";
import type { ActivityEvent } from "@intentic/sandbox-contract/schemas/activity";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import { OPERATORS } from "../../push/push-audience.js";
import { tellExposed } from "./tell-exposed.js";

test("a credential the sweep moved is written to Activity and sent to whoever runs the sandbox, by its connection's name", async () => {
    const rows: Omit<ActivityEvent, "id" | "at">[] = [];
    const sent: PushNotification[] = [];
    let open = (): void => {};
    const converged = new Promise<void>((resolve) => {
        open = resolve;
    });
    await tellExposed(
        {
            activity: { append: async (row) => void rows.push(row) },
            pushSender: {
                notify: async (notification, to) => {
                    expect(to).toEqual(OPERATORS);
                    sent.push(notification);
                    return { delivered: 1, failed: 0 };
                },
            },
            boot: { converged },
            logger: { warn: () => {} },
        },
        { id: "gw", held: ["the sign-in or key in its address", "its extra headers Authorization"] },
    );
    expect(rows).toEqual([
        {
            direction: "system",
            type: "connection.credential_exposed",
            content: expect.stringMatching(
                /^Connection gw: the sign-in or key in its address and its extra headers Authorization .*history.*[Rr]eplace/,
            ),
            extra: { connection: "gw" },
        },
    ]);
    // Nothing is sent while the sandbox is still starting.
    expect(sent).toEqual([]);
    open();
    await waitFor(() => expect(sent).toEqual([expect.objectContaining({ title: expect.stringContaining("gw"), tag: "credential-exposed-gw" })]));
});
