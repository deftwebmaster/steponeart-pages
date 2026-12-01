# Step One Art payments

## What John does

John creates an artwork entry in Pages CMS, enters its USD price, marks it **Available**, and publishes it. Once the site build finishes, the piece can be bought through Stripe Checkout. Each listing represents one sale, including listings in the Prints category. For a second sellable piece, create a separate listing with its own filename.

After a purchase, find the successful payment in Stripe and use the buyer’s email there to arrange pickup in Dallas. Keep a listing’s filename for the lifetime of the artwork. If arranging an offline sale, set the piece to **Reserved** in Pages CMS, wait for the build, and confirm any previously opened Stripe checkout has expired or been canceled before accepting payment offline.

## How the integration fits

- Cloudflare Pages builds `deftwebmaster/steponeart-pages` with `npm run build` into `dist/`. GitHub `main` is production. GitHub Actions also runs checks and keeps a build artifact.
- Astro builds a catalog from the same published artwork records readers see on the site. A Pages Function reads that deployment’s catalog by its ASSETS binding. It uses the title, USD price in cents, image and stable artwork filename to create a single-item Stripe-hosted Checkout Session. John never creates a Stripe Product, Price or Payment Link for an artwork listing. [Stripe Checkout Sessions](https://docs.stripe.com/api/checkout/sessions/create) · [Pages Functions ASSETS binding](https://developers.cloudflare.com/pages/functions/api-reference/#envassetsfetch)
- D1 allows one active hold or sale per artwork, per Stripe mode. A hold lasts up to 45 minutes in Stripe. A signed webhook marks the artwork sold after confirmed payment and releases expired Sessions. The same buyer can resume an open checkout in the same tab. A cancellation releases stock once Stripe confirms that the Session expired. A new attempt can reconcile an expired hold with Stripe if a webhook is delayed. [D1 atomic queries](https://developers.cloudflare.com/d1/best-practices/query-d1/) · [Stripe fulfillment](https://docs.stripe.com/checkout/fulfillment.md?ui=full-page) · [Stripe Session expiration](https://docs.stripe.com/api/checkout/sessions/expire)
- The website reads live stock from D1. With CMS sync configured, a paid artwork also becomes **Sold** in Pages CMS. The function updates the artwork’s GitHub file using the current file SHA, so a concurrent price or title edit is preserved. A write-back failure leaves the artwork sold online, and Stripe can retry the webhook. Without CMS sync, John can record the sale in Pages CMS himself. [GitHub Contents API](https://docs.github.com/en/rest/repos/contents?apiVersion=2026-03-10#create-or-update-file-contents)
- Stripe stores the buyer’s payment and contact details. D1 holds reservation identifiers, checkout parameters and sale status. The confirmation page shows a result without displaying buyer information. Online checkout uses USD and card payments. The current implementation assumes Dallas pickup and has sales-tax calculation disabled. Confirm tax settings before a live release. [Stripe Tax with Checkout](https://docs.stripe.com/tax/checkout)

## 1. Prepare a Stripe sandbox

1. In Stripe, open a sandbox from the account picker. Obtain its test secret key. Keep it in a local ignored `.dev.vars` file or in the **Preview** environment’s encrypted Cloudflare settings. [Stripe sandboxes and test cards](https://docs.stripe.com/testing) · [Stripe API keys](https://docs.stripe.com/keys)
2. Create a **snapshot** webhook event destination for **Your account**. For a hosted preview, use the preview branch’s HTTPS origin followed by `/api/stripe-webhook`. Choose API version `2026-11-18.endive` when offered, which matches the pinned Stripe SDK. Subscribe to:
   - `checkout.session.completed`
   - `checkout.session.expired`
   - `checkout.session.async_payment_succeeded`
   - `checkout.session.async_payment_failed`

   Copy the destination’s signing secret to the encrypted `STRIPE_WEBHOOK_SECRET` binding. For local forwarding use the secret printed by Stripe CLI for that listener. [Stripe event destinations](https://docs.stripe.com/events/set-up-events) · [Stripe CLI forwarding](https://docs.stripe.com/stripe-cli/use-cli)
3. For monetary donations, create one reusable **Customers choose what to pay** Payment Link in the sandbox. Give it a clear title and choose any minimum, maximum or suggested amount. Keep it separate from the artwork catalog and use the Stripe-hosted `https://buy.stripe.com/test_…` URL. Keep donation wording free of tax-deductibility claims unless verified. [Create a custom-amount Payment Link](https://docs.stripe.com/payment-links/create#customers-choose-what-to-pay)
4. Review Stripe’s business details and receipt settings so buyers can identify the payment. Configure payment notifications for the person arranging pickups. Sandbox receipt behavior may differ from live behavior. [Stripe receipts](https://docs.stripe.com/receipts)

## 2. Run locally or configure a hosted preview

### Local

From the repository root:

```sh
npm ci
npm test
npm run build
cp .dev.vars.example .dev.vars
npx --yes wrangler@4.169.1 d1 migrations apply INVENTORY --local --config wrangler.local.jsonc
npx --yes wrangler@4.169.1 pages dev dist --d1 INVENTORY=00000000-0000-4000-8000-000000000001 --compatibility-date 2026-11-30 --port 8788
```

In a separate terminal, use a Stripe CLI session connected to the sandbox:

```sh
stripe listen --events checkout.session.completed,checkout.session.expired,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed --forward-to http://localhost:8788/api/stripe-webhook
```

Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` in `.dev.vars`, restart the local server, and open `http://localhost:8788`. The address must match `CHECKOUT_ORIGIN` exactly. Stripe uses production-hosted image URLs for local sessions, so verify new or changed photos from a hosted preview. The migration and dev server use the same synthetic D1 ID. [Local D1 development](https://developers.cloudflare.com/d1/best-practices/local-development/) · [Pages local CLI](https://developers.cloudflare.com/workers/wrangler/commands/pages/)

### Hosted preview

1. Select a dedicated non-production branch, such as `stripe-sandbox`. The Cloudflare project currently builds branch previews automatically. Use the stable branch preview URL for return links and Stripe’s webhook. A Stripe webhook and hosted product image must be reachable from Stripe. If the preview has an access gate, use local Stripe CLI forwarding for webhook testing or arrange preview access explicitly. [Cloudflare preview deployments](https://developers.cloudflare.com/pages/configuration/preview-deployments/)
2. In Cloudflare **Workers & Pages**, create a D1 test database, such as `steponeart-inventory-test`. Apply [the inventory migration](../migrations/0001_checkout.sql) once to that database. In the D1 Console, execute the two SQL statements in order. Alternatively use Wrangler with a separate configuration naming the actual test database ID. [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)
3. In the **Preview** settings of `steponeart-pages`, add a D1 binding named `INVENTORY` for the test database. Set the values below and rebuild the preview. Leave the build command, root and output directory as they are. [Pages bindings and secrets](https://developers.cloudflare.com/pages/functions/bindings/)

| Name | Preview value |
| --- | --- |
| `STRIPE_MODE` | `test` |
| `CHECKOUT_ORIGIN` | Exact branch preview origin, e.g. `https://stripe-sandbox.steponeart-pages.pages.dev` |
| `CHECKOUT_ENABLED` | `true` |
| `STRIPE_SECRET_KEY` | **Encrypted** Stripe sandbox secret key |
| `STRIPE_WEBHOOK_SECRET` | **Encrypted** signing secret for this sandbox destination |
| `DONATIONS_ENABLED`, `STRIPE_DONATION_LINK` | Optional `true` and the sandbox Payment Link |
| `CMS_GITHUB_TOKEN`, `CMS_SYNC_BRANCH` | Optional **encrypted** fine-grained GitHub token and the sandbox branch name |

For CMS sync, scope the fine-grained token to `deftwebmaster/steponeart-pages` with **Contents: Read and write**. Set a rotation date. Use a preview-only artwork record when testing write-back. The test integration rejects CMS write-back to `main`, and production write-back targets `main` only. Allow time for Pages CMS and the branch preview to reflect the GitHub commit. [GitHub fine-grained tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)

## 3. End-to-end sandbox checklist

- [ ] Run `npm test`, `npm run check` and `npm run build`.
- [ ] In the test branch, create a disposable **Available** listing using the normal Pages CMS form. Set a distinct price and image. Verify Stripe Checkout shows that listing’s title, price, image and Dallas pickup instructions. Verify the Stripe Session metadata contains its artwork identifier.
- [ ] Open Checkout for that piece and leave it open. In another browser profile, confirm the listing shows **Reserved** and a second buyer cannot create another Session. Return to the listing in the first tab and resume the same Session.
- [ ] Use a declining [test card](https://docs.stripe.com/testing#declined-payments). Confirm the piece stays held while Checkout still allows a retry. Cancel from Stripe, confirm the cancellation page and verify a different browser can then open a new Session.
- [ ] Leave a separate Checkout unattended for 45 minutes, or expire it directly in the sandbox. Check the signed expiration event, then verify the piece becomes available again.
- [ ] Complete a test purchase using a Stripe test card. Verify the return page says **Test payment confirmed**, the webhook has a successful delivery, and the piece is **Sold** in the gallery and on its detail page. Try purchasing it again from a separate browser.
- [ ] If CMS sync is enabled, verify the sandbox record becomes **Sold** and other fields are unchanged. Resend its paid event from Stripe and confirm there is no second sale or duplicate GitHub commit.
- [ ] With an unpriced, reserved, sold or draft CMS entry, confirm no purchase can start. Change the price of an available item in the test branch, let it rebuild, and verify a fresh Checkout session uses the new price.
- [ ] On **Donate art**, use the test donation button to complete a custom-amount test donation. Verify it appears separately in Stripe and leaves artwork inventory unchanged.
- [ ] Verify the public site still serves the existing production release during these checks.

## Production approval and operations

Wait for approval after the sandbox checklist. Confirm pickup instructions, applicable sales-tax treatment, Stripe account eligibility for monetary donations, and who receives payment notifications. Prepare a separate production D1 database with the migration. Set the production origin to `https://steponeart24.com`, use live-mode Stripe credentials and a separate live webhook destination, and use a live Payment Link only after approving donations. Deploy through the existing GitHub `main` workflow only as part of that approved release. The `www` host currently redirects to the canonical domain.

- **Pause new artwork checkouts:** set `CHECKOUT_ENABLED=false` in the target environment and redeploy. Keep the same Stripe mode, keys, webhook and D1 binding for outstanding Sessions. Pause money donations independently through `DONATIONS_ENABLED`; deactivate the Stripe Payment Link itself if its shared URL should stop accepting donations.
- **Paid order missing in Pages CMS:** verify the successful payment and its event in Stripe. A failed CMS update causes a retryable webhook response. Restore the GitHub token or permissions, then resend the paid event. The public D1 inventory already blocks resale when payment was recorded.
- **A reservation remains after its deadline:** the storefront holds it until Stripe confirms a terminal outcome. Find the reservation in D1 and look up the Session in Stripe by its Session ID or its reservation identifier in the Stripe request logs. Expire an open Session or resend its terminal event. If creation timed out and Stripe has no visible Session, have the site maintainer resolve the specific hold after confirming the create request’s outcome in Stripe. An uncertain result stays held.
- **Refunds and disputes:** review the Stripe payment and actual possession of the artwork before any inventory adjustment. Stripe refunds never automatically reopen a paid artwork.
- **Repeated abandoned holds:** monitor the Pages Function logs and apply a Cloudflare rate-limiting rule for `POST /api/checkout` if needed. Leave `/api/stripe-webhook` reachable by Stripe. [Cloudflare rate limiting](https://developers.cloudflare.com/waf/rate-limiting-rules/)
