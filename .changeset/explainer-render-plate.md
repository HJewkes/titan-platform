---
"@titan-design/explainer": patch
---

`renderVideo` takes an optional `plate`, one mp4 for the whole video or one per beat id. The plate is cut to the render's frames. The page is captured with alpha and composited over the plate before encode, so qa's encoded check scans the composite. The manifest records the plate track's sha. Without a plate the render is unchanged (TP-5715).
