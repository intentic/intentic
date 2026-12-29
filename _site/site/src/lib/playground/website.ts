import { documentOf, escapeText } from "./documents";

export interface Website {
    template: string;
    name: string;
    headline: string;
    description: string;
    email: string;
}

const styles = `
main{max-width:84rem;margin:auto;padding:6vw;min-height:100vh;display:flex;flex-direction:column;justify-content:center;gap:2rem}
header{display:flex;align-items:center;gap:.7em;font-weight:650;font-size:1.1rem}
header:before{content:"";width:1em;height:1em;background:currentColor;border-radius:100% 0}
h1{font-size:clamp(2.4rem,7.4vw,7.4rem);line-height:1;letter-spacing:-.055em;max-width:19ch;text-wrap:balance}
p{font-size:clamp(1rem,2.2vw,1.4rem);max-width:48ch;white-space:pre-wrap}
a{display:inline-block;font-weight:600;color:inherit;text-underline-offset:.36em}
section{display:grid;gap:1.4rem;align-content:center;min-width:0}
svg{display:block;width:100%;height:auto}
.studio{color:midnightblue;background:lavender}
.studio main{display:grid;grid-template-columns:1.4fr 1fr;align-content:center;align-items:center}
.studio header{grid-column:1/-1}
.studio svg{color:mediumslateblue}
.poster{color:lemonchiffon;background:darkslategray}
.poster h1{text-transform:uppercase;font-size:clamp(2.4rem,9vw,10rem);font-weight:900}
.poster svg{height:clamp(5rem,15vw,12rem);color:lightsalmon}
.poster section{border-top:2px solid;padding-top:1.4rem}
.profile{color:maroon;background:linen;text-align:center}
.profile main,.profile section{align-items:center;justify-items:center}
.profile svg{width:clamp(6rem,18vw,12rem);color:coral;order:-1}
.profile h1{font:normal clamp(2.3rem,7vw,7rem)/1 Georgia,serif;letter-spacing:-.045em}
@media(max-width:540px){.studio main{display:flex;align-items:start}.studio svg{width:36%;order:-1}main{gap:1.4rem}}
`;

function artwork(template: "studio" | "poster" | "profile"): string {
    const paths = Array.from({ length: 14 }, (_, i) =>
        template === "poster"
            ? `<path d="M${i * 22} 0l-18 96h12l18-96z"/>`
            : `<ellipse cx="80" cy="48" rx="17" ry="43" transform="rotate(${(i * 360) / 14} 80 80)"/>`,
    );
    return `<svg aria-hidden="true" viewBox="${template === "poster" ? "0 0 270 96" : "0 0 160 160"}" preserveAspectRatio="none" fill="currentColor">${paths.join("")}</svg>`;
}

export function website(site: Website): string {
    const { name, headline, description, email } = site;
    const template = site.template === "poster" || site.template === "profile" ? site.template : "studio";
    const contact = email.trim() ? `<a href="mailto:${encodeURIComponent(email.trim()).replace("%40", "@")}">${escapeText(email.trim())}</a>` : "";
    const art = artwork(template);
    return documentOf(
        name,
        styles,
        `<div class="${template}">
<main>
<header>${escapeText(name)}</header>
${template === "poster" ? art : ""}
<section>
<h1>${escapeText(headline)}</h1>
<p>${escapeText(description)}</p>
<footer>${contact}</footer>
</section>
${template === "poster" ? "" : art}
</main>
</div>`,
    );
}
