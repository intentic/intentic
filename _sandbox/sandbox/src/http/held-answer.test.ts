import { HELD_STATUS_FIELD } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { Hono } from "hono";
import { compressResponses } from "./compress-responses.js";
import { heldAnswer } from "./held-answer.js";

const BEAT_MS = 5;

const json = (body: object, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-own": "1" } });

test("an answer ready within a beat leaves as the route wrote it, its status and headers its own", async () => {
    const answer = await heldAnswer(Promise.resolve(json({ ok: false }, 409)));
    expect(answer.status).toBe(409);
    expect(answer.headers.get("x-own")).toBe("1");
    expect(await answer.text()).toBe('{"ok":false}');
});

test("a late answer starts before it is known, past the compressor too, and its body still parses", async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    const app = new Hono().use("*", compressResponses()).get("/", () => heldAnswer(promise, BEAT_MS));
    // The answer waits on this test, so a response in hand at all left before it.
    const response = await app.request("/", { headers: { "accept-encoding": "gzip, br" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBeNull();
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = (await reader.read()).value ?? "";
    text += (await reader.read()).value ?? "";
    expect(text).toBe("  ");
    resolve(json({ ok: true, outcome: "finished" }));
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
        text += read.value;
    }
    expect(JSON.parse(text)).toEqual({ ok: true, outcome: "finished" });
});

test("a late refusal says in its body the status it can no longer have", async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    const response = await heldAnswer(promise, BEAT_MS);
    resolve(json({ ok: false, message: "no" }, 403));
    expect(await response.json()).toEqual({ ok: false, message: "no", [HELD_STATUS_FIELD]: 403 });
});

test("work that fails is a failed request in time, and a body cut short once the answer has begun", async () => {
    await expect(heldAnswer(Promise.reject(new Error("broke")))).rejects.toThrow("broke");
    const { promise, reject } = Promise.withResolvers<Response>();
    const response = await heldAnswer(promise, BEAT_MS);
    reject(new Error("broke late"));
    await expect(response.text()).rejects.toThrow("broke late");
});
