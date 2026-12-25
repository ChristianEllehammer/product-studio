# Product Studio

Open-source, buyer-first product comparison across brands and retailers.

## Alpha scope
Discover alternatives, import source-backed product facts, compare differences, and evaluate incremental utility against products already owned. Private ownership and purchase data must never be committed.

## Acceptance scenario
Compare outdoor trousers across retailers and brands, including replacement cost after a return. Unknown facts remain unknown. Distinguish product identity, variants and retailer offers.

## Architecture
Start with a dependency-free local-first web interface; introduce server-side discovery only with safe URL handling, source attribution, rate limits and explicit provider configuration. No paid ranking.

## Run
Serve the repository with `python3 -m http.server 8000` and open localhost:8000 once the application is present.

## Status
Early development; live discovery and production readiness are not yet established.
