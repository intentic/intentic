import { appFault, maskFault, maskFaultMessage } from "./faults";

const HOST = `app.intentic.dev`;
const OWN = `https://${HOST}/assets/AgentsView-1a2b3c4d.js`;

const thrown = (error: Error, stack: string): Error => Object.assign(error, { stack });
const from = (file: string, error: Error = new TypeError(`x is not a function`)): Error => thrown(error, `${error.name}: ${error.message}\n    at load (${file}:12:34)\n    at ${OWN}:1:2`);

describe(`which errors are the app's`, () => {
    it.each([
        [`one thrown from its own file`, from(OWN), true],
        [`one with no stack to find it by`, thrown(new Error(`x`), ``), false],
        [`something that is no error`, `Failed`, false],
        [`the network, in each browser's words`, from(OWN, new TypeError(`Failed to fetch`)), false],
        [`Safari's`, from(OWN, new TypeError(`Load failed`)), false],
        [`an answer that refused`, Object.assign(from(OWN, new Error(`not yours`)), { status: 403 }), false],
        [`a call taken back`, from(OWN, new DOMException(`The call was cancelled.`, `AbortError`)), false],
        [`a file of a build that is gone`, from(OWN, new TypeError(`Failed to fetch dynamically imported module: ${OWN}`)), false],
        [`one from an extension's file on a sandbox`, from(`https://my-shop.sandbox.intentic.dev/x/acme.notes/index.js`), false],
        [`one from a browser extension`, from(`chrome-extension://abcdef/content.js`), false],
        [`one from code made in the page`, from(`blob:https://${HOST}/0f9c-11`), false],
        [`one from another site's assets`, from(`https://my-shop.sandbox.intentic.dev/assets/index-1a2b3c4d.js`), false],
    ])(`%s`, (_what, error, ours) => {
        expect(appFault(error, HOST)).toBe(ours);
    });

    it(`reads the stacks of browsers that write no "at"`, () => {
        expect(appFault(thrown(new Error(`x`), `load@${OWN}:12:34\n@blob:https://${HOST}/1:1:1`), HOST)).toBe(true);
        expect(appFault(thrown(new Error(`x`), `run@blob:https://${HOST}/1:1:1\nload@${OWN}:12:34`), HOST)).toBe(false);
    });
});

describe(`what is left of a message`, () => {
    it.each([
        [`Cannot read properties of undefined (reading 'acme-client')`, `Cannot read properties of undefined (reading '***')`],
        [`Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.`, `Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.`],
        [`payroll.salaries.map is not a function`, `*** is not a function`],
        [`ENOENT: src/clients/acme/invoice-2026.ts`, `***`],
        [`Unexpected token 'p', "password: hunter2" is not valid JSON`, `Unexpected token '***', "***" is not *** JSON`],
    ])(`%s`, (message, left) => {
        expect(maskFaultMessage(message)).toBe(left);
    });

    it(`never keeps what a message quotes, only that something was quoted`, () => {
        const said = maskFaultMessage(`Cannot access '/home/ann/Acme GmbH/kontrakt.pdf' before initialization`);
        expect(said).not.toMatch(/\b(?:home|ann|acme|gmbh|kontrakt|pdf)\b/i);
        expect(said).toContain(`before initialization`);
    });
});

describe(`an exception as it leaves`, () => {
    const frame = (filename: string, over = {}) => ({ platform: `web:javascript`, filename, function: `load`, lineno: 12, colno: 3, in_app: true, ...over });
    const exception = (frames: readonly object[], value = `Cannot read properties of undefined (reading 'invoices')`, page = `/agents/:id`) =>
        maskFault({ $pathname: page, $exception_list: [{ type: `TypeError`, value, stacktrace: { type: `raw`, frames: [...frames] } }] } as never, HOST) as unknown as {
            $exception_list: { stacktrace: { frames: object[] } }[];
            $exception_fingerprint: string;
        };

    it(`keeps its own frames, and of another's only that there was one`, () => {
        const [own, other] = [frame(OWN), frame(`https://my-shop.sandbox.intentic.dev/x/acme.notes/invoices.js`, { function: `sumAcmeInvoices` })];
        expect(exception([other, own]).$exception_list[0]?.stacktrace.frames).toEqual([{ platform: `web:javascript`, filename: `<outside>`, function: `?`, in_app: false }, own]);
    });

    it(`is the same issue in the next release, and another on another page or in another view`, () => {
        const known = exception([frame(OWN)]).$exception_fingerprint;
        const released = `https://${HOST}/assets/AgentsView-Zz_9-xYq.js`;
        expect(exception([frame(released, { lineno: 90, colno: 1, function: `t` })], `Cannot read properties of undefined (reading 'elsewhere')`).$exception_fingerprint).toBe(known);
        expect(exception([frame(OWN)], undefined, `/workspace/:path*`).$exception_fingerprint).not.toBe(known);
        expect(exception([frame(`https://${HOST}/assets/ChatView-1a2b3c4d.js`)]).$exception_fingerprint).not.toBe(known);
    });

    it(`leaves every other event alone`, () => {
        const properties = { $pathname: `/agents` };
        expect(maskFault(properties, HOST)).toBe(properties);
    });
});
