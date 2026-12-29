// WHAT SOMEBODY TYPED AND HAS NOT SENT, for whatever would throw it away: a page that reloads itself loses every field on
// it but the few that are kept. A field with text in it proves nothing by itself, since most are drawn filled in, so the
// ones a person typed into are remembered as they type.

// Kept somewhere a reload finds them, or nothing to lose: the composer's draft and the editor's buffers are stored as they
// are written (models/conversations/drafts, models/workspace/files), a terminal's field is only its keyboard, and a
// filter is typed again in a second.
const KEPT = `textarea[name="draft"], [role="searchbox"], [type="search"], .monaco-editor *, .xterm *`;

const typedInto = new WeakSet<EventTarget>();

const isField = (target: EventTarget | undefined): target is HTMLInputElement | HTMLTextAreaElement =>
    target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && ![`checkbox`, `radio`, `range`, `color`, `file`].includes(target.type));

if (typeof window !== `undefined`) {
    window.addEventListener(
        `input`,
        (event) => {
            const [target] = event.composedPath();
            if (isField(target)) {
                typedInto.add(target);
            }
        },
        { capture: true, passive: true },
    );
}

/** Whether a field on the page holds words somebody typed there that a reload would lose. */
export const holdsTypedWords = (): boolean =>
    [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(`input, textarea`)].some(
        (field) => typedInto.has(field) && field.value.trim() !== `` && !field.matches(KEPT),
    );
