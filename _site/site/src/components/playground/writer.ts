// The site builder always works without this. Offer a rewrite only when the browser already has a model.
interface Model {
    prompt(text: string): Promise<string>;
    destroy(): void;
}
const options = { expectedOutputs: [{ type: "text", languages: ["en"] }] };
interface BrowserModel {
    availability(settings: typeof options): Promise<string>;
    create(settings: typeof options): Promise<Model>;
}

export async function offerWriter(panel: HTMLElement): Promise<void> {
    // SAFETY: LanguageModel is optional. We check both methods before calling the experimental API.
    const api = (window as Window & { LanguageModel?: BrowserModel }).LanguageModel;
    if (!api?.availability || !api.create) {
        return;
    }
    try {
        if ((await api.availability(options)) !== "available") {
            return;
        }
    } catch {
        return;
    }

    const writer = panel.querySelector<HTMLElement>("[data-writer]")!;
    const suggest = writer.querySelector<HTMLButtonElement>("[data-suggest]")!;
    const suggestion = writer.querySelector<HTMLElement>("[data-suggestion]")!;
    const result = suggestion.querySelector("p")!;
    const apply = writer.querySelector<HTMLButtonElement>("[data-apply]")!;
    const headline = panel.querySelector<HTMLInputElement>("[data-headline]")!;
    let revision = 0;
    const invalidate = () => {
        revision++;
        suggestion.hidden = true;
        result.textContent = "";
    };
    panel.addEventListener("input", invalidate);
    panel.querySelector(".play-reset")!.addEventListener("click", invalidate);
    writer.hidden = false;
    suggest.addEventListener("click", async () => {
        invalidate();
        const current = revision;
        suggest.disabled = true;
        suggest.textContent = "Writing on this device…";
        let session: Model | undefined;
        try {
            const description = panel.querySelector<HTMLTextAreaElement>("[data-description]")!.value;
            const prompt = writer.querySelector<HTMLInputElement>("[data-prompt]")!.value;
            session = await api.create(options);
            const text = await session.prompt(
                `Rewrite this website headline in English. Return just one short headline.\nHeadline: ${headline.value}\nBackground: ${description}\nDirection: ${prompt}`,
            );
            if (!text.trim()) {
                throw new Error("Empty suggestion");
            }
            if (current === revision) {
                result.textContent = text.trim();
                suggestion.hidden = false;
                apply.hidden = false;
            }
        } catch {
            if (current === revision) {
                result.textContent = "On-device writing is unavailable. Edit the headline above.";
                suggestion.hidden = false;
                apply.hidden = true;
            }
        } finally {
            session?.destroy();
            suggest.disabled = false;
            suggest.textContent = "Suggest a headline";
        }
    });
    apply.addEventListener("click", () => {
        headline.value = result.textContent ?? "";
        headline.dispatchEvent(new Event("input", { bubbles: true }));
        headline.focus();
    });
}
