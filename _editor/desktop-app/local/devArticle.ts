/* AN ARTICLE TO READ ON A DEV SERVER, with one of each part a document has (web, local/browser/reading/). */

const words = (many: number): string =>
    `The tide comes in twice a day, and twice a day the harbour is another place. Boats that lay on their sides at noon are afloat by six, and whoever forgot a rope finds out about it. `.repeat(many);

export const articleHtml = (url: string): string => `<!doctype html><html lang="en"><head><title>How a harbour keeps time | Bright Harbor</title>
<meta name="author" content="Mia Harbor"><meta property="og:site_name" content="Bright Harbor Review"><meta property="article:published_time" content="2026-11-03T08:00:00Z"></head>
<body><nav><a href="/">Home</a><a href="/about">About</a></nav><main><article>
<h1>How a harbour keeps time</h1>
<p>${words(2)}<a href="${new URL(`/tides`, url).href}">A table of tides</a> is worth more here than a clock.</p>
<p>${words(1)}<strong>Nobody argues with it.</strong> ${words(1)}<em>Not even the ferry.</em></p>
<figure><img src="https://pictures.example/harbour.jpg" width="1200" height="640" alt="The harbour at low tide"><figcaption>The harbour at low tide, seen from the north wall.</figcaption></figure>
<h2 id="reading-it">Reading the table</h2>
<p>${words(1)}</p>
<ul><li>High water is written first.</li><li>Heights are in metres, above <a href="#datum">the datum</a>.</li><li>Times are the port's own:<ul><li>in winter, as the sun has them;</li><li>in summer, an hour more.</li></ul></li></ul>
<blockquote><p>You do not wait for the tide. You are early, or you are late.</p></blockquote>
<h3>In a script</h3>
<p>The table is a file like any other, and <code>next()</code> is all it takes:</p>
<pre><code class="language-js">const next = (tides, now) =&gt; tides.find(({ at }) =&gt; at &gt; now);

console.log(next(table, Date.now()));</code></pre>
<table><thead><tr><th>Port</th><th>High water</th><th>Height</th></tr></thead><tbody><tr><td>North wall</td><td>06:12</td><td>4.1 m</td></tr><tr><td>Old quay</td><td>06:25</td><td>3.9 m</td></tr></tbody></table>
<h2 id="datum">The datum</h2>
<p>${words(3)}</p>
<iframe src="https://www.youtube.com/embed/abc123" title="A day in the harbour, in one minute"></iframe>
<ol><li>${words(1)}</li><li>${words(1)}</li></ol>
<hr><p>${words(4)}</p><p>${words(5)}</p>
</article></main><footer>© Bright Harbor</footer></body></html>`;

const PICTURE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 640"><rect width="1200" height="640" fill="#cfe0ea"/><rect y="380" width="1200" height="260" fill="#6f95a8"/><path d="M160 400h280l-50 70H210z" fill="#43566b"/><path d="M300 400V180l120 200z" fill="#f4efe6"/><circle cx="980" cy="140" r="56" fill="#f2c879"/></svg>`;
export const articlePicture = `data:image/svg+xml,${encodeURIComponent(PICTURE)}`;
