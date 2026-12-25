import { foundAt, placeOf } from "./places.js";

// WHAT A READER TYPED IN A PAGE AND HAS NOT SENT, and nothing they did not do themselves: a page fills fields of its own.
// Two kinds of it are told apart. A plain field's is kept, and typed again where the page comes back. The rest is only known
// to be there (a secret, a file, a rich text, a field in a shadow tree), and a page with any is not to be let go of.

export type Value = string | boolean | readonly number[];

export interface Field {
    readonly at: string;
    readonly value: Value;
}

type Plain = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const isPlain = (element: Element): element is Plain =>
    element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement;

const isTicked = (field: Plain): field is HTMLInputElement => field instanceof HTMLInputElement && (field.type === `checkbox` || field.type === `radio`);

const SECRET = /^(?:cc-.+|one-time-code|current-password|new-password|transaction-.+)$/;
const NAMED = /pass(?:word|code|phrase|wd)|pwd|cvv|cvc|csc|card.?(?:n|cv)|\botp\b|\bpin\b|secret|token|\bssn\b|iban|geheim|hasło|contrase|mot.?de.?passe/i;

/** A number that a payment card could have (Luhn), whatever its field is called. */
const isCard = (value: string): boolean => {
    const digits = value.replace(/[\s-]/g, ``);
    if (!/^\d{12,19}$/.test(digits)) {
        return false;
    }
    const sum = [...digits].toReversed().reduce((total, digit, at) => {
        const worth = Number(digit) * (at % 2 === 1 ? 2 : 1);
        return total + (worth > 9 ? worth - 9 : worth);
    }, 0);
    return sum % 10 === 0;
};

/** Longer than this altogether, it is not kept, and the page is. */
const LONGEST = 200_000;

const pickedOf = (list: HTMLSelectElement, is: (option: HTMLOptionElement) => boolean): readonly number[] =>
    [...list.options].flatMap((option, at) => (is(option) ? [at] : []));

/** What a list has picked as its page made it: the first it can where nothing says, in one that shows a single row. */
const firstPicked = (list: HTMLSelectElement): readonly number[] => {
    const said = pickedOf(list, (option) => option.defaultSelected);
    if (list.multiple) {
        return said;
    }
    const first = [...list.options].findIndex((option) => !option.disabled);
    return said.length > 0 ? said.slice(-1) : first === -1 || list.size > 1 ? [] : [first];
};

const valueOf = (field: Plain): Value => {
    if (field instanceof HTMLSelectElement) {
        return pickedOf(field, (option) => option.selected);
    }
    return isTicked(field) ? field.checked : field.value;
};

/** As the page made it, or emptied: a chat's box is once its words are sent. */
const isUntouched = (field: Plain): boolean => {
    if (field instanceof HTMLSelectElement) {
        return pickedOf(field, (option) => option.selected).join(`,`) === firstPicked(field).join(`,`);
    }
    return isTicked(field) ? field.checked === field.defaultChecked : field.value === field.defaultValue || field.value === ``;
};

const write = (field: Plain, value: Value): void => {
    if (field instanceof HTMLSelectElement) {
        const picked = new Set(Array.isArray(value) ? value : []);
        [...field.options].forEach((option, at) => (option.selected = picked.has(at)));
    } else if (isTicked(field)) {
        field.checked = value === true;
    } else if (typeof value === `string`) {
        // By the engine's own setter: a page that keeps its fields in state puts one of its own over it.
        const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, `value`)?.set?.call(field, value);
    }
    field.dispatchEvent(new Event(`input`, { bubbles: true, composed: true }));
    field.dispatchEvent(new Event(`change`, { bubbles: true }));
};

export class Typed {
    private readonly plain = new Set<Plain>();
    /** With something in them that cannot be put back. */
    private readonly held = new Set<Element>();
    /** Fields that were a password's once: a page that shows it makes it a plain one. */
    private readonly passwords = new WeakSet<Element>();

    private isSecret(field: Plain): boolean {
        if (field instanceof HTMLInputElement && field.type === `password`) {
            this.passwords.add(field);
        }
        const says = (field.getAttribute(`autocomplete`) ?? ``).toLowerCase().split(/\s+/);
        const names = [field.name, field.id, field.getAttribute(`aria-label`), field.getAttribute(`placeholder`)].join(` `);
        return this.passwords.has(field) || says.some((word) => SECRET.test(word)) || NAMED.test(names) || (`value` in field && isCard(field.value));
    }

    /** The keyboard came to a field, which may be a password's now and show it later. */
    entered(target: EventTarget | undefined): void {
        if (target instanceof HTMLInputElement && target.type === `password`) {
            this.passwords.add(target);
        }
    }

    /** The reader changed what is in `target`. */
    changed(target: EventTarget | undefined): void {
        if (!(target instanceof Element)) {
            return;
        }
        if (!isPlain(target)) {
            const text = target.closest(`[contenteditable]`) ?? target;
            this.hold(text, (text.textContent ?? ``).trim() !== ``);
            return;
        }
        const isOut = isUntouched(target);
        const isKept = !(target instanceof HTMLInputElement && target.type === `file`) && target.getRootNode() === document && !this.isSecret(target);
        this.hold(target, !isOut && !isKept);
        if (!isOut && isKept) {
            this.plain.add(target);
        } else {
            this.plain.delete(target);
        }
    }

    private hold(element: Element, is: boolean): void {
        if (is) {
            this.held.add(element);
        } else {
            this.held.delete(element);
        }
    }

    /** `form` was sent, and what was typed in it with it. */
    sent(form: EventTarget | null): void {
        if (form instanceof HTMLFormElement) {
            for (const set of [this.plain, this.held]) {
                for (const one of set) {
                    if (form.contains(one)) {
                        set.delete(one as Plain);
                    }
                }
            }
        }
    }

    /** What there is, and whether some of it could not be put back. */
    read(): { readonly fields: readonly Field[]; readonly isHeld: boolean } {
        for (const set of [this.plain, this.held]) {
            for (const one of set) {
                // The page took it away, a dialog closed most often, and what was in it with it.
                if (!one.isConnected) {
                    set.delete(one as Plain);
                }
            }
        }
        const fields = [...this.plain].flatMap((field) => {
            const at = placeOf(field);
            return at === undefined || isUntouched(field) ? [] : [{ at, value: valueOf(field) }];
        });
        const isLong = fields.reduce((total, { value }) => total + (typeof value === `string` ? value.length : 8), 0) > LONGEST;
        return { fields: isLong ? [] : fields, isHeld: this.held.size > 0 || isLong };
    }

    /** Types `field` again; whether it was there to type in. */
    put(field: Field): boolean {
        const found = foundAt(field.at);
        if (found === undefined || !isPlain(found)) {
            return false;
        }
        // Never over what its reader, or its page, has put there since.
        if (isUntouched(found) && !this.isSecret(found)) {
            write(found, field.value);
            this.plain.add(found);
        }
        return true;
    }
}
