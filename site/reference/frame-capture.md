# frame-capture

**Tier 1.** No titan dependencies. `playwright-core` is a peer dependency; the encoder needs
`ffmpeg` on `PATH`.

```sh
npm install @titan-design/frame-capture playwright-core
pnpm exec playwright-core install --only-shell chromium
```

## The problem it solves

A video made from a web page has to be captured frame by frame, and a screenshot loop over a
live page is not deterministic: timers, `Date.now`, `requestAnimationFrame`, CSS
animations and `Math.random` all read real time, fonts load lazily, and a render that throws leaves a blank
page that still screenshots. This package is the capture loop that removes each of those. It
installs a virtual clock before any page script runs, seeks the page through one small
protocol, waits for it to be ready, and fails the capture on a page error or a font face that
did not load.

## When to reach for it

- You render an MP4 or stills from any page that publishes `window.__titanMotion`, such as a
  titan-design `MotionProvider` on a `seekClock`.
- You need two captures of the same page to be byte-identical, for a seek diff or a review
  clip.

Not for deciding what is on the page: timelines, beats and their schemas belong to the
product that builds the page. Not for judging the frames: layout and legibility checks are
render-qa's job.

## The `__titanMotion` protocol

| Member | Contract |
|---|---|
| `seek(t)` | Shows the frame at `t` seconds, committed synchronously |
| `ready()` | Resolves once that frame has nothing left to load |
| `duration` | The timeline length in seconds |

The type is `TitanMotionApi` and the global's name is `TITAN_MOTION_GLOBAL`. The shape
matches titan-design's `TitanMotionApi` in react-ui `/motion`; the two are pinned by
contract, not by an import.

## Example

Written against the 0.1.0 API. The package's tests drive `captureFrames` the same way against
a fixture page; the encoder half is not covered by a test yet.

```ts
import { captureFrames, mixAudio, startEncoder } from "@titan-design/frame-capture";

await mixAudio([{ id: "intro", durationS: 4 }], (id) => `audio/${id}.wav`, "mix.wav");
const encoder = startEncoder("out.mp4", 30, "mix.wav");
const result = await captureFrames(
  { url: "http://127.0.0.1:4173/", fps: 30, width: 1920, height: 1080, workers: 8, spillDir: "out" },
  (_, png) => encoder.write(png),
);
await encoder.finish();
console.log(result.frames, result.pageDurationS);
```

## Checking a capture for pops

`checkPops` seeks a grid of `t` with step `h`. Where a step's change, measured by your `delta`,
reaches `threshold`, it re-measures that step at h/2, h/4 and h/8 and reports a pop only when
the change does not halve: each finer measure keeps more than 0.6 of the coarser one and the
eighth still changes by at least 2. Fast smooth motion halves its change as the step halves; a
mount, a colour cut or a camera jump does not. `changedPixels` is a `delta` for raw RGBA frames.
The halving test is adapted from anatomy (MIT); see the package NOTICE.

```ts
import { changedPixels, checkPops } from "@titan-design/frame-capture";

const { findings } = await checkPops({
  seek: (t) => renderRgbaAt(t),
  delta: (a, b) => changedPixels(a, b, 8),
  start: 0, end: 4, step: 1 / 30, threshold: 64,
});
```

## What it deliberately does not do

- It imports no React and nothing from titan-design.
- It knows beats only as the optional `FramesOptions.beatStartsS`, the seconds at which the
  page lays out a fresh scene; it has no notion of timelines, captions or chapters.
- It does not serve or build the page; pass it a URL.

## Gotchas

- `captureFrames` gives each worker its own browser, because screenshots encode in the
  browser process. A fixed worker count renders byte-identically run to run. Pass
  `FramesOptions.beatStartsS` and chunks start only on beat boundaries: on the synthetic
  fixture a 16-worker render then differs from a sequential one on 0 frames (real-render
  confirmation pending). Without it, a chunk can start mid-beat and its first frames can
  differ by a few levels of anti-aliasing.
- `FramesOptions.spillDir` is required with `workers` above 1. Chunks are contiguous, so frames
  after the head chunk wait in one append-only file per chunk, not in memory. Give it real disk:
  a tmpfs `/tmp` would hold the video in RAM.
- `openCapturePage` listens for page errors before it navigates, so a page that throws while it
  loads fails the open instead of answering every seek with a blank frame. The same list,
  `CapturePage.errors`, fails a later frame. A `duration` that is missing, NaN or not positive
  also fails the open, rather than resolving with zero frames.
- Headless Chromium under load now and then answers "Unable to capture screenshot".
  `screenshotFrame` asks once more after a short wait; a caller taking its own
  `page.screenshot` gets the same from `retryScreenshot(() => page.screenshot(...))`.
- `launch()` passes `--disable-partial-raster`. Without it, Chromium can keep tiles from the
  previous frame, so a frame reached by a jump can differ from the same frame in a sweep on
  fractional edges. Launch your own browser with the same flag if you pass one in.
- Virtual time only moves forward: capture frames in increasing order on one page, and open a
  fresh page to go back.
- `seek` must commit synchronously. A page that commits on a later timer is captured one
  frame late, because virtual time only moves when the capture advances it.
- `preloadFonts: false` turns off both the explicit font load and the unloaded-face check. It
  exists to measure what the load prevents, not for production renders.
- The virtual clock starts at 2026-01-01T00:00:00Z, and `Math.random` is seeded. `Date()`
  without `new` and `document.timeline.currentTime` read it too.
- CSS animations, transitions and Web Animations are paused and set to virtual time after
  each timer, frame and seek. One the page pauses or seeks itself is left to the page, and a
  transition a seek triggers starts at that seek, so it can differ between a jump and a sweep.

## Where it came from

Ported from the motion-spike capture loop (`capture/src`), which rendered the spike's
explainer videos. The spike's page fixtures, its timeline rule and its render scripts stayed
behind: they are product policy.
