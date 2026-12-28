# Let an agent use your browser

For sites where it has to be you: your passkeys, your work sign-in, your bank.

1. Open **Connections**, **Add a connection**, and add **Your Chrome** or **Your Edge**.
2. Press **Connect** on its card to get a one-time code. It expires in about ten minutes.
3. Install the Intentic extension in Chrome, Edge, Brave or Opera and paste the code into its popup. In the browser
   you are already using for intentic, the popup offers **Connect** and there is nothing to paste.
4. Allow a site. In the popup, open **Sites** and choose **Read** or **Read & act**. When an agent asks for a site, the
   popup shows why.

The card has switches for what the agent may do:

| Switch | Starts |
| --- | --- |
| Read the page | On |
| Click and type | On |
| Take screenshots | Off |
| Hand sessions to the sandbox | Off |
| Run scripts it writes | Off |

The card also sets when you are asked on the page first: for passwords, payment and deleting (the default), before
every action, or never.

## Good to know

- The agent works in a browser window of its own, behind yours. You can watch it.
- On a site you set to **Read & act**, the agent can also attach files from its sandbox.
- **Pause** in the popup refuses everything until you resume.
- A site you did not allow is closed to the agent, its address included.
- It only works while your browser is open. For work without you, **Hand sessions to the sandbox** copies one site's
  sign-in into the sandbox's own browser, after you confirm on the page.
- **Revoke** on the card cuts the connection.

For the browser built into the desktop app or Intentic OS, read [Use Intentic Browser](intentic-browser.md).
