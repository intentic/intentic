import "@intentic/testing/dom";
import { describeRef, pressKeyOnPage } from "./describing.js";
import { clickRef, collectPage } from "./page-actions.js";

// What an agent is told of a page and what the person is asked about it, against real DOM via jsdom, which cannot lay out
// elements or run a page's own JavaScript.

// jsdom lays out nothing (0×0 elements); stub a non-zero box so the visibility filter doesn't drop everything.
beforeEach(() => {
    Element.prototype.getBoundingClientRect = () => ({ width: 100, height: 20, top: 0, left: 0, right: 100, bottom: 20, x: 0, y: 0, toJSON: () => ({}) });
    document.body.innerHTML = "";
});

test("a form whose password field was turned into text is still asked about", () => {
    document.body.innerHTML = `<form><input id="pw" type="password" /><button>Continue</button></form>`;
    collectPage();
    document.getElementById("pw")?.setAttribute("type", "text");
    collectPage();
    expect(describeRef("e1").sensitive).toBe(true);
});

test("a payment or deletion button is flagged, so the person is asked before it is clicked", () => {
    document.body.innerHTML = `<button>Pay £240 now</button><button>Save draft</button><form><input type="password" /><button>Continue</button></form>`;
    collectPage();
    expect(describeRef("e0").sensitive).toBe(true);
    expect(describeRef("e1").sensitive).toBe(false);
    // Not because of its own words, but because of the form it is in.
    expect(describeRef("e3").sensitive).toBe(true);
});

// The owner's own pages are Polish, and a word ending in "ć" or "ń" once had no edge an ASCII `\b` could see. Judged by
// the function re-parsed alone, as the page runs it, so the word lists can't lean on anything outside it.
const judged = (labels: readonly string[]): boolean[] => {
    const alone = new Function(`return (${describeRef.toString()})`)() as typeof describeRef;
    document.body.innerHTML = labels.map((label) => `<button>${label}</button>`).join("");
    collectPage();
    return labels.map((_, index) => alone(`e${index}`).sensitive);
};

test("a Polish payment or deletion button is flagged, in every inflection a page words it in", () => {
    const money = [`Zapłać`, `Zapłać 240 zł`, `Zapłacić teraz`, `Płatność`, `Przejdź do płatności`, `Opłać zamówienie`, `Kup teraz`, `KUP TERAZ`];
    const more = [
        `Kupuję i płacę`,
        `Potwierdź zakup`,
        `Zamów`,
        `Zamawiam z obowiązkiem zapłaty`,
        `Złóż zamówienie`,
        `Wykonaj przelew`,
        `Przelej środki`,
    ];
    const still = [`Wpłać`, `Wypłać środki`, `Wypłata`, `Subskrybuj`, `Wykup subskrypcję`, `Przekaż darowiznę`, `Wesprzyj nas`, `Doładuj konto`];
    const destructive = [
        `Usuń`,
        `Usuń konto`,
        `Usunąć?`,
        `Usuwam`,
        `Skasuj`,
        `Dezaktywuj konto`,
        `Zamknij konto`,
        `Unieważnij token`,
        `Cofnij dostęp`,
    ];
    const gone = [`Wyczyść dane`, `Wymaż`, `Odinstaluj`, `Opróżnij kosz`, `Anuluj subskrypcję`, `Zakończ umowę`, `Usun konto`];
    for (const labels of [money, more, still, destructive, gone]) {
        expect(judged(labels)).toEqual(labels.map(() => true));
    }
});

test("the everyday words around them are not, nor a stem met inside another word", () => {
    const everyday = [`Zapisz szkic`, `Dalej`, `Wstecz`, `Zamknij`, `Anuluj`, `Cofnij`, `Zakończ`, `Szukaj`, `Kontakt`, `Pokaż więcej`];
    const inside = [`Bezpłatny`, `Kupon rabatowy`, `Skup złomu`, `Usługi`, `Wymagane`, `Display settings`, `Reorder list`, `Orders`];
    expect(judged([...everyday, ...inside])).toEqual([...everyday, ...inside].map(() => false));
});

test("a German, Spanish or French payment or deletion button is flagged like an English one", () => {
    const german = [
        `Bezahlen`,
        `Jetzt kaufen`,
        `Zahlungspflichtig bestellen`,
        `Kostenpflichtig abonnieren`,
        `Zur Kasse`,
        `Geld senden`,
        `Überweisen`,
        `Bestellung abschließen`,
        `Löschen`,
        `Konto löschen`,
        `Entfernen`,
        `Konto schließen`,
        `Abo kündigen`,
    ];
    const spanish = [
        `Pagar`,
        `Pagar 24,00 €`,
        `Comprar ahora`,
        `Finalizar compra`,
        `Tramitar pedido`,
        `Enviar dinero`,
        `Suscribirse`,
        `Suscríbete`,
        `Eliminar`,
        `Eliminar cuenta`,
        `Borrar`,
        `Cerrar mi cuenta`,
        `Cancelar suscripción`,
    ];
    const french = [
        `Payer`,
        `Payer 24,00 €`,
        `Acheter maintenant`,
        `Commander`,
        `Passer commande`,
        `Procéder au paiement`,
        `S’abonner`,
        `Envoyer de l’argent`,
        `Supprimer`,
        `Supprimer le compte`,
        `Effacer`,
        `Résilier`,
        `Fermer mon compte`,
    ];
    for (const labels of [german, spanish, french]) {
        expect(judged(labels)).toEqual(labels.map(() => true));
    }
});

test("their everyday words are not, nor a longer word that starts like one", () => {
    const german = [`Speichern`, `Weiter`, `Zurück`, `Abbrechen`, `Schließen`, `Beenden`, `Entfernung`, `Bestellungen`, `Anzahl`, `Gutschein`, `Kaufhaus`];
    const spanish = [`Guardar borrador`, `Siguiente`, `Atrás`, `Cancelar`, `Cerrar`, `Página 2`, `Pedidos`, `Compras`, `Buscar`, `Cuenta`];
    const french = [`Enregistrer`, `Suivant`, `Retour`, `Annuler`, `Fermer`, `Page 2`, `Commandes`, `Commentaires`, `Mon compte`, `Retirée`];
    for (const labels of [german, spanish, french]) {
        expect(judged(labels)).toEqual(labels.map(() => false));
    }
});

test("a button that says it only in its attributes, or names its form from outside, is judged by that", () => {
    document.body.innerHTML = `
        <input type="submit" value="Zapłać" />
        <button aria-label="Usuń"><svg></svg></button>
        <form id="card"><input autocomplete="cc-number" /></form><button form="card">Dalej</button>`;
    collectPage();
    expect([describeRef("e0").sensitive, describeRef("e1").sensitive, describeRef("e3").sensitive]).toEqual([true, true, true]);
});

// A snapshot taken while the person decides renumbers every ref; the yes was for the element they were shown.
test("the click after a question lands on the element asked about, though a snapshot renumbered the refs meanwhile", () => {
    document.body.innerHTML = `<button id="keep">Keep</button><button id="remove">Remove</button>`;
    collectPage();
    expect(describeRef("e1", "pin-1").name).toBe("Remove");
    document.body.insertAdjacentHTML("afterbegin", `<button id="new">Remove all</button>`);
    collectPage();
    const clicked: string[] = [];
    for (const button of Array.from(document.querySelectorAll("button"))) {
        button.addEventListener("click", () => clicked.push(button.id));
    }
    expect(clickRef("e1", "pin-1").ok).toBe(true);
    expect(clicked).toEqual(["remove"]);
    // A pin is spent by the click it was for.
    expect(clickRef("e1", "pin-1").ok).toBe(false);
});

test("a slotted shadow-DOM button is still named and flagged for destructive words or an enclosing password form", () => {
    document.body.innerHTML = `
        <fluent-button id="del">Delete draft</fluent-button>
        <form><input type="password" /><fluent-button id="go">Continue</fluent-button></form>`;
    document.getElementById("del")!.attachShadow({ mode: "open" }).innerHTML = `<button><slot></slot></button>`;
    document.getElementById("go")!.attachShadow({ mode: "open" }).innerHTML = `<button><slot></slot></button>`;
    collectPage();
    // SAFETY: re-parsing describeRef.toString() yields a function with describeRef's signature.
    const alone = new Function(`return (${describeRef.toString()})`)() as typeof describeRef;
    expect(alone("e0")).toMatchObject({ ok: true, name: "Delete draft", sensitive: true });
    expect(alone("e2")).toMatchObject({ ok: true, name: "Continue", sensitive: true });
});

test("an element that went away while the person was asked is reported as gone, not as a ref that never was", () => {
    document.body.innerHTML = `<ul role="menu"><li role="menuitem">Remove</li></ul>`;
    collectPage();
    describeRef("e1", "pin-2");
    document.body.innerHTML = ``;
    expect(clickRef("e1", "pin-2")).toMatchObject({ ok: false, gone: true });
    expect(clickRef("e99").gone).toBeUndefined();
});

test("a key goes to the focused element with the legacy codes pages still read for it", () => {
    document.body.innerHTML = `<input id="q" />`;
    const input = document.querySelector("input");
    input?.focus();
    const heard: string[] = [];
    for (const type of ["keydown", "keypress", "keyup"]) {
        input?.addEventListener(type, (key) => {
            if (!(key instanceof KeyboardEvent)) {
                return;
            }
            heard.push(`${type} ${key.key} ${key.code} ${key.keyCode} ${key.which}`);
        });
    }
    expect(pressKeyOnPage("Enter").ok).toBe(true);
    expect(heard).toEqual(["keydown Enter Enter 13 13", "keypress Enter Enter 13 13", "keyup Enter Enter 13 13"]);
    heard.length = 0;
    // Escape types nothing, so there is no keypress for it.
    pressKeyOnPage("Escape");
    expect(heard).toEqual(["keydown Escape Escape 27 27", "keyup Escape Escape 27 27"]);
    heard.length = 0;
    // "." must not read as Delete (keyCode 46) to a page that deletes on it.
    pressKeyOnPage(".");
    expect(heard[0]).toBe("keydown . . 0 0");
});
