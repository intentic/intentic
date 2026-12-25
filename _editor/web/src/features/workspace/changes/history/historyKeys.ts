// THE ARROWS THROUGH A HISTORY LIST, over whatever of it is on screen: up and down step line by line, and a file stepped
// onto opens as a press on it would, so a change is read file after file without leaving the keys; right and left open
// and shut a line that holds others. Every line says it is one with `data-line`, a file's as `file`.

const STEP: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };

export const walkLines = (event: KeyboardEvent): void => {
    const list = event.currentTarget;
    const from = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>(`[data-line]`) : null;
    if (!(list instanceof HTMLElement) || from === null || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
        return;
    }
    const step = STEP[event.key];
    if (step !== undefined) {
        const lines = [...list.querySelectorAll<HTMLElement>(`[data-line]`)];
        const next = lines[lines.indexOf(from) + step];
        event.preventDefault();
        next?.focus();
        if (next?.dataset[`line`] === `file`) {
            next.click();
        }
        return;
    }
    const open = from.getAttribute(`aria-expanded`);
    if ((event.key === `ArrowRight` && open === `false`) || (event.key === `ArrowLeft` && open === `true`)) {
        event.preventDefault();
        from.click();
    }
};
