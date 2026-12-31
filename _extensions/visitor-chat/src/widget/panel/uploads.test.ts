import { stubGlobal } from "@intentic/testing/bun";
import { PART_BYTES_MAX } from "../../limits.js";
import { createUploads } from "./uploads.js";

const answer = (body: object, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": `application/json` } });

// A sandbox that takes parts, with what goes wrong named by the call it goes wrong on.
const sandbox = (wrong: Readonly<Record<number, `lost` | `forgot`>> = {}) => {
    const begun: string[] = [];
    const parts: number[] = [];
    let kept = 0;
    let calls = 0;
    stubGlobal(
        `fetch`,
        jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
            const url = new URL(input instanceof Request ? input.url : input);
            if (!url.pathname.includes(`/part/`)) {
                begun.push(`f${begun.length + 1}`);
                kept = 0;
                return answer({ id: begun.at(-1) });
            }
            calls += 1;
            const at = Number(url.searchParams.get(`at`));
            const size = init?.body instanceof Blob ? init.body.size : 0;
            if (wrong[calls] === `forgot`) {
                return answer({ code: `gone`, error: `gone` }, 404);
            }
            if (at !== kept) {
                return answer({ code: `resume`, error: `resume`, offset: kept }, 409);
            }
            kept += size;
            parts.push(size);
            return wrong[calls] === `lost` ? answer({ code: `resume`, error: `resume`, offset: kept }, 409) : answer({ offset: kept });
        }),
    );
    return { begun, parts, kept: () => kept };
};

const uploading = () => {
    const seen: number[] = [];
    const add = createUploads({
        endpoint: { base: `https://sandbox-abc.example`, automationId: `support` },
        thread: () => ({ conversationId: `c1`, key: `browser-key-0001` }),
        tokens: async () => ({}),
        refused: () => false,
        passed: () => undefined,
        changed: () => seen.push(upload?.progress ?? 0),
    });
    const upload = add(new File([new Uint8Array(3 * PART_BYTES_MAX)], `build.log`, { type: `text/plain` }));
    return { upload, seen };
};

test(`a large file goes in parts that grow on a quick network, none over what the door takes`, async () => {
    const door = sandbox();
    const { upload, seen } = uploading();
    expect(await upload.done).toBe(`f1`);
    expect(door.parts[0]).toBeLessThan(door.parts[1] ?? 0);
    expect(Math.max(...door.parts)).toBe(PART_BYTES_MAX);
    expect(door.kept()).toBe(3 * PART_BYTES_MAX);
    expect(seen).toEqual(seen.toSorted((a, b) => a - b));
    expect(upload.progress).toBe(1);
});

test(`a part whose answer was lost is not sent again`, async () => {
    const door = sandbox({ 2: `lost` });
    await uploading().upload.done;
    expect([door.begun, door.kept()]).toEqual([[`f1`], 3 * PART_BYTES_MAX]);
});

test(`a sandbox that forgot the file is sent all of it anew`, async () => {
    const door = sandbox({ 3: `forgot` });
    expect(await uploading().upload.done).toBe(`f2`);
    expect(door.kept()).toBe(3 * PART_BYTES_MAX);
});
