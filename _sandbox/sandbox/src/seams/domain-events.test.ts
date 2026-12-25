import { createDomainEvents, type DomainEventName } from "./domain-events.js";

test("delivers before publish returns, in the order subscribed, and a throwing or rejecting subscriber is reported and costs nobody else", async () => {
    const seen: [DomainEventName, unknown][] = [];
    const events = createDomainEvents((name, error) => void seen.push([name, error]));
    const heard: string[] = [];
    const thrown = new Error("sync");
    const rejected = new Error("async");
    events.subscribe("tree.changed", () => {
        throw thrown;
    });
    events.subscribe("tree.changed", async () => {
        throw rejected;
    });
    events.subscribe("tree.changed", (event) => void heard.push(`first:${event.label}`));
    events.subscribe("tree.changed", (event) => void heard.push(`second:${event.label}`));

    events.publish("tree.changed", { label: "ship it" });
    expect(heard).toEqual(["first:ship it", "second:ship it"]);
    await Promise.resolve();
    expect(seen).toEqual([
        ["tree.changed", thrown],
        ["tree.changed", rejected],
    ]);
});

test("an unsubscribed listener hears nothing more, and one subscribed mid-delivery waits for the next event", () => {
    const events = createDomainEvents(() => undefined);
    const heard: string[] = [];
    const late = (event: { readonly label: string }): void => void heard.push(`late:${event.label}`);
    const unsubscribe = events.subscribe("tree.changed", (event) => {
        heard.push(`first:${event.label}`);
        events.subscribe("tree.changed", late);
    });
    events.publish("tree.changed", { label: "one" });
    unsubscribe();
    events.publish("tree.changed", { label: "two" });
    expect(heard).toEqual(["first:one", "late:two"]);
});
