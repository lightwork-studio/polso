# Polso website

The landing page, privacy policy, support page and legal notice at https://polso.timweb.app.

`pnpm --filter @polso/site build` writes the site to `apps/site/dist/`: the four pages, the
stylesheet and the app icon. The pages open from disk as well. Each names its address on
polso.timweb.app as canonical, and Cloudflare Pages serves `privacy.html` at `/privacy`.

App Store Connect links to `privacy.html` and `support.html`, so keep their paths stable. Update the
privacy policy, and its date, before a version of the app or server that handles data differently
ships. The pages load nothing from other sites and set no cookies, as the policy says, and a test
checks that.

The **Site** workflow publishes `main` to the `polso` Cloudflare Pages project from the
`cloudflare-pages` environment, which holds the deploy token. Links to the source on GitHub point
at the published commit.
