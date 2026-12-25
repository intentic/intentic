# Use your own domain

Open a sandbox and its apps at a domain of yours, such as `dev.example.com`, besides the address it already has.

You must own the sandbox and be able to edit the domain's DNS.

1. Open **Sandbox ▸ Overview**, switch it to **Advanced** and press **Add a domain** under **Own domain**.
2. Type the domain. A subdomain such as `dev.example.com` leaves the rest of your site alone.
3. Add the three records it lists where you manage the domain's DNS: one for the sandbox, one for its apps (`*`), one for the certificate.
4. Wait. The records are looked for every minute, then the certificate is ordered. You can close the page.

When it says **Live**:

- `https://dev.example.com` opens the sandbox.
- `https://web.dev.example.com` opens the app named `web`.
- The addresses you copy in Intentic use the domain.

## Good to know

- Keep all three records. The certificate is renewed through them.
- On Cloudflare, set the records to **DNS only**. With the proxy on, the sandbox can't be reached at them.
- If the domain lists who may issue its certificates (a CAA record), that list must allow `letsencrypt.org`.
- The old address keeps working, and Intentic itself still uses it. A mistake in your DNS can't lock you out.
- A dev server that checks the address it was opened at must allow yours. In Vite: `server.allowedHosts: [".dev.example.com"]`.
- A sandbox has one domain. Give each sandbox its own subdomain.
- To move a domain to another sandbox, add it there and change the records to the ones listed there.
- Certificates are public record, so anyone can find out that the domain exists. The sandbox still asks for a sign-in.
