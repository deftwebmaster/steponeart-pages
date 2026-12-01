# Publishing and deployment

## How publishing works

```
John edits in Pages CMS ──► commit to GitHub (main) ──► host builds `npm run build` ──► dist/ goes live
```

Pages CMS saves commit files to GitHub. The existing Cloudflare Pages project `steponeart-pages` builds `main` into production at `steponeart24.com`. Branch previews are enabled. GitHub Actions builds and verifies commits independently.

The Stripe integration uses Cloudflare Pages Functions and a D1 binding. See the [Stripe setup and approval checklist](STRIPE-SETUP.md). The static build can also be hosted elsewhere with email inquiries.

Build settings for any host:

| Setting | Value |
| --- | --- |
| Install command | `npm ci` |
| Build command | `npm run build` |
| Output folder | `dist` |
| Node version | 24 (from `.nvmrc`; at least 22.23.4) |

## Cloudflare Pages

The production branch is `main`, the build root is the repository root, and the output directory is `dist`. The project serves `404.html` for missing pages. Leave production payments off until the sandbox checklist passes and release is approved.

## Option B: Existing shared hosting (cPanel, Apache, SFTP)

The site is static, so shared hosting works. Upload the **contents** of `dist/` to the web root (e.g. `public_html/`). The included `.htaccess` sets the 404 page and long caching for `/assets/`.

To make it automatic:

1. Create an SSH key for deployments and add its public key on the host.
2. In GitHub → **Settings → Secrets and variables → Actions**, add `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_PATH`.
3. Copy `docs/deploy-templates/sftp-deploy.yml.example` to `.github/workflows/deploy-sftp.yml` and commit.

The template fails visibly if the upload fails. It never reports success without uploading. If the host only offers plain FTP, swap the rsync step for a maintained FTP deploy action using the same secrets.

## Option C: GitHub Pages

Possible too: set Pages → Source to "GitHub Actions" and add a workflow using `actions/upload-pages-artifact` + `actions/deploy-pages` after `npm run build`. Then point the domain at GitHub Pages.

## Manual deploy (any host, any time)

```bash
npm ci
npm run build
```

Upload everything inside `dist/` to the web root. Or download the `site-dist` artifact from the latest successful **Build check** run on GitHub (Actions tab), unzip it, and upload that.

## After connecting

- Make a small test edit in Pages CMS (e.g. change a price) and confirm it appears on the live site within a few minutes.
- If an edit doesn't appear, open GitHub → **Actions** (or the host's deploy log). A failed build shows the exact content problem, such as a duplicate slug, a missing photo description or an unsupported photo format.
