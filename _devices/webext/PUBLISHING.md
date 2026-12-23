# Publishing to the Chrome Web Store

Each release tag builds the extension and submits it to the store from CI, once the listing is set up by hand.

## One-time setup

1. Build a first copy: `pnpm turbo run build --filter=./_devices/webext && pnpm --filter @intentic/webext package`.
2. Create the item in the Chrome Web Store developer dashboard from `dist.zip`, fill the listing from
   [STORE-LISTING.md](STORE-LISTING.md), and choose the audience. The API cannot widen it later.
3. In Google Cloud, enable the Chrome Web Store API, create an OAuth client, and mint a refresh token for the
   publisher account.
4. In GitHub, add the secrets `CHROME_WEBSTORE_CLIENT_ID`, `CHROME_WEBSTORE_CLIENT_SECRET` and
   `CHROME_WEBSTORE_REFRESH_TOKEN`, and the variables `CHROME_WEBSTORE_PUBLISHER_ID` and `CHROME_WEBSTORE_ITEM_ID`.
   Until all five exist, the publish step warns and skips.

## When a release adds a permission

- Add its justification to [STORE-LISTING.md](STORE-LISTING.md). A test fails without it.
- Copy it by hand into the dashboard's **Privacy practices** tab, optional permissions too. The API cannot, and the
  store rejects the publish with HTTP 400 without naming the field. **Why can't I submit?** in the dashboard names it.
- Then rerun the failed publish job at the same tag. No new version is needed.

## Retrying a release

Run Actions, **webstore publish**, **Run workflow**, with the tag as the ref. It picks up a draft already uploaded.
