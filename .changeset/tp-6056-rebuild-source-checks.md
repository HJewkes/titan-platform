---
"@titan-design/explainer": patch
---

A custom-layer rebuild is now checked against the rules of its own gate and every earlier one before it is accepted, so a later rebuild that brings back an own font or a literal-second cue fails instead of being cached.
