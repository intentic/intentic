import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type NoticeCode, SandboxNoticeSchema } from "@intentic/sandbox-contract/events/sandbox-notice";
import { setLocale } from "@intentic/ui/i18n";
import { noticeFailure, noticeLine } from "./sandboxNotice";

// The phone app words the same notices in its own core, twice (`_editor/mobile-core/src/conversation/notices.rs` and
// `.blood`). `fixtures/notices.json` there holds what the web says of each, which both are tested against: a code added
// here with no case there fails below, and a case the core has no words for fails over there.
interface Case {
    readonly row: { readonly text: string; readonly noticeCode: NoticeCode };
    readonly plain?: true;
    readonly said: Readonly<Record<"en" | "pl", string>>;
    // The provider's own words behind the line's press, where it has one.
    readonly details?: string;
}

const FILE = resolve(import.meta.dirname, `../../../../../mobile-core/fixtures/notices.json`);
const { cases } = JSON.parse(readFileSync(FILE, `utf8`)) as { readonly cases: readonly Case[] };

describe(`the phone's notices`, () => {
    afterEach(() => setLocale(`en`));

    it(`are said as the web says them`, async () => {
        for (const locale of [`en`, `pl`] as const) {
            await setLocale(locale);
            expect(cases.map(({ row, plain }) => noticeLine(row, plain === true ? `maker` : `developer`))).toEqual(cases.map(({ said }) => said[locale]));
        }
        expect(cases.map(({ row }) => noticeFailure(row)?.said)).toEqual(cases.map(({ details }) => details));
    });

    it(`are every one the sandbox can write`, () => {
        const written = SandboxNoticeSchema.options.map((option) => option.shape.code.value);
        expect([...new Set(cases.map(({ row }) => row.noticeCode.code))].toSorted()).toEqual([...written].toSorted());
    });
});
