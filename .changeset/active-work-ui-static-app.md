---
"@titan-design/active-work": patch
---

Serve `/ui` through the daemon's `mountStaticApp`. A missing asset is now a 404 and an unbuilt dashboard a 503 instead of a 200; `/ui` redirects to `/ui/`; responses carry `nosniff` and cache headers; dotfiles and symlinks that leave the build directory are refused.
