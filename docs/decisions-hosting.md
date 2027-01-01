# Hosting Decision: GitHub Pages + Offline Standalone Fallback

- **Date**: 2027-01-01
- **Status**: Accepted
- **Selected Option**: GitHub Pages (public repository serving static root `index.html`, `styles.css`, `app.js`, `data.js`, with `.nojekyll`) + optional zipped `wows_curve_lab_standalone.html` attached in NGA posts for offline/mobile fallback.

## Why
- The app is 100% client-side static HTML/CSS/JS (~2.4 MB raw, ~450 KB gzipped) with strict offline CSP (`connect-src 'none'`), zero backend, and zero secrets.
- GitHub Pages provides free hosting (1 GB site limit, 100 GB/month soft bandwidth limit), zero server maintenance, and direct source transparency (`build_dataset.py` + `verify_v2.mjs`) which builds trust in NGA data-analysis discussions.
- Primary audience (WoWS WG server players on NGA) generally has proxy/accelerator access; attaching the standalone HTML zip covers mainland direct-access edge cases.

## Alternatives Considered
- **Cloudflare Pages**: Unlimited static bandwidth, drag-and-drop upload; `*.pages.dev` can still experience mainland throttling without a custom domain.
- **Tencent Cloud EdgeOne Pages**: Best mainland mobile speed, but requires ICP filing (备案) for stable custom-domain mainland delivery.
