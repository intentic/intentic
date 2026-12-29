import { summarize, type Sheet } from "./dashboard";
import { documentOf, escapeText } from "./documents";

// The exported report carries only the chosen group names and totals, never the source table.
const chartStyle = `
body{color:midnightblue;background:floralwhite;font-variant-numeric:tabular-nums}
main{width:min(100%,64rem);margin:auto;padding:clamp(18px,5vw,54px)}
header,section,li{display:flex;align-items:center;gap:12px}
header{justify-content:space-between;flex-wrap:wrap}
h1{font-size:clamp(22px,4vw,36px);line-height:1.2;letter-spacing:-.04em}
p,small{font-size:14px;color:slategray}
strong{font-size:clamp(24px,5vw,44px);letter-spacing:-.04em;font-weight:600;line-height:1.1}
section{margin:26px 0 18px;flex-wrap:wrap}
input,select{background:transparent;color:inherit;padding:7px 10px;border:1px solid silver;border-radius:6px;min-width:0;font:inherit;font-size:14px}
input{flex:1}
ol{list-style:none;padding:0;margin:0}
li{padding:9px 0;font-size:14px}
li span{width:24%;font-weight:500}
i{flex:1;background:lavender;border-radius:3px}
b{display:block;height:18px;border-radius:3px;background:teal}
.neg{background:indianred;margin-left:auto}
output{width:20%;text-align:right}
[hidden]{display:none}
@media (max-width:440px){header{display:grid}li{gap:6px}li span,output{width:28%}section{gap:6px}}
`;

const chartScript = `
const search = document.querySelector("input");
const sort = document.querySelector("select");
const list = document.querySelector("ol");
const rows = Array.from(list.children);
const label = row => row.firstElementChild.textContent;
function refresh() {
    const term = search.value.toLowerCase().trim();
    let matches = 0;
    for (const row of rows) {
        row.hidden = !label(row).toLowerCase().includes(term);
        if (!row.hidden) matches++;
    }
    document.querySelector("[role=status]").hidden = Boolean(matches);
}
search.oninput = refresh;
sort.onchange = () => {
    rows.sort((a,b) => sort.value === "name" ? label(a).localeCompare(label(b)) :
        (Number(a.dataset.value) - Number(b.dataset.value)) * (sort.value === "asc" ? 1 : -1));
    for (const row of rows) list.append(row);
};
`;

export function report(sheet: Sheet, group: number, measure: number): string {
    const groups = summarize(sheet, group, measure);
    const title = `${measure === -1 ? "Rows" : sheet.headers[measure]} by ${sheet.headers[group]}`;
    const peak = groups.reduce((max, row) => Math.max(max, Math.abs(row.value)), 0) || 1;
    const total = groups.reduce((sum, row) => sum + row.value, 0);
    if (!Number.isFinite(total)) {
        throw new Error("These numbers are too large to add.");
    }
    const format = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 14 });
    const bars = groups
        .map(
            ({ label, value }) =>
                `<li data-value="${value}"><span>${escapeText(label)}</span><i><b class="${value < 0 ? "neg" : ""}" style="width:${100 * (Math.abs(value) / peak)}%"></b></i><output>${format.format(value)}</output></li>`,
        )
        .join("\n");
    return documentOf(
        title,
        chartStyle,
        `<main>
<header>
<div><h1>${escapeText(title)}</h1><p>${format.format(sheet.rows.length)} rows · ${format.format(groups.length)} groups</p></div>
<div><small>Overall total</small><br><strong>${format.format(total)}</strong></div>
</header>
<section>
<input type="search" aria-label="Filter groups" placeholder="Filter groups">
<select aria-label="Sort groups"><option value="desc">Highest first</option><option value="asc">Lowest first</option><option value="name">Name A–Z</option></select>
</section>
<ol>${bars}</ol>
<p role="status" hidden>No matching groups</p>
</main>`,
        chartScript,
    );
}
