// AN ANSWER ITS ROUTE WRITES OUT ITSELF, a piece at a time, for one too long to be walked and serialised in one go on the
// thread everything else runs on. oRPC sends a stream as it stands and says nothing of what it holds, so the app names it
// (app.ts): whoever reads it, and what compresses it, meet the JSON the contract declares.

/** The JSON these pieces spell, as the answer it is: each is asked for once the one before it is taken. */
export const writtenJson = <Answer>(pieces: AsyncIterator<string>): Answer => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
        pull: async (controller) => {
            const { value, done } = await pieces.next();
            if (done === true) {
                controller.close();
            } else {
                controller.enqueue(encoder.encode(value));
            }
        },
        cancel: async () => {
            await pieces.return?.();
        },
    });
    // SAFETY: what is sent is the body's text, which the route spells as the answer's own shape; nothing on the way out
    // reads the value itself, since a stream is passed through and its route's output is not validated (app.ts).
    return body as unknown as Answer;
};

/** Names a stream the route wrote as the JSON it is, unless the route said what it sends. */
export const namedJson = (response: { readonly body: unknown; readonly headers: Record<string, unknown> }): void => {
    if (response.body instanceof ReadableStream && response.headers["content-type"] === undefined) {
        response.headers["content-type"] = "application/json";
    }
};
