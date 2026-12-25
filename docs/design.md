# paintscript design

paintscript turns code into paintings: opaque body color, glazes, and transparent washes, from impasto oil to ink. A **painting** holds one canvas. Each **run** executes one JavaScript passage against it in a sandbox and either lands whole or leaves no trace. The scripts are the record: replaying them on a fresh canvas with the same seed reproduces its pixels, which is how revert, the journal, and the timelapse all work.

## Layers

| Layer | Module | Holds |
|:---|:---|:---|
| Color | `src/color/` | sRGB ↔ 8-band reflectance spectra, OKLab, the `Color` values scripts receive |
| Paint | `src/paint/` | Kubelka–Munk absorption (K) and scattering (S) per paint kind, film layering, mixing by parts |
| Brush | `src/brush/` | Brush and stroke types, path resampling, the strand kernel |
| Canvas | `src/canvas/` | Weave, dry base (reflectance, height), one wet film (K, S, volume, cover) |
| Render | `src/render/` | Lit 8-bit render, views (color, squint, value, relief, wet, reference, difference) |
| Script | `src/script/` | The QuickJS sandbox, the guest prelude, the host vocabulary, its declarations |
| Painting | `src/painting/` | The session: runs, tile undo, checkpoints, run review |
| Reference | `src/reference/` | A reference image resampled to the canvas: color, edge direction, comparison |
| Journal, timelapse | `src/journal/`, `src/timelapse/` | JSON Lines record and replay; GIF frames spaced by brushwork |
| Random, math | `src/random/`, `src/math/` | The seeded generator; math that gives the same bits on every engine |

## Paint

Each color is an 8-band reflectance spectrum. sRGB decomposes into white plus secondary and primary basis spectra, and a band-to-RGB matrix maps spectra back. Paint carries K and S per band.

- **The matrix is physical, and the bases are fitted to it:** the matrix is the color-matching functions under D65, and each basis is the smoothest curve that lands on its corner of sRGB. *Why:* fitting the matrix to hand-picked bases leaned the green channel on one band, so any slight bump there read as green and burnt sienna plus ultramarine mixed to olive instead of grey. Yellow alone is set by hand, with a little violet and blue left in it, because its smoothest curve gives greenish tints.
- **Six corners, not more.** Bases between the corners improve orange tints but turn ultramarine plus cadmium yellow teal.
- **Flat scattering.** Opaque paint takes S = density / (1 + mean K/S) across all bands, with K = (K/S)·S per band. *Why:* setting K + S constant per band compresses a dark pigment's absorption contrast, and ultramarine plus cadmium yellow then mixes to olive grey; flat S keeps the green.
- **Density 120 for opaque.** One full-load pass of opaque paint hides a mid-grey ground (OKLab ΔE about 0.005); semi-opaque (24) and transparent (4) let it through. *Why:* "opaque" has to mean what a painter expects it to.
- **Glaze** is a pure filter (K from the color, almost no S); **medium** is clear. Mixing sums K and S by volume; a film composites over the base by Kubelka's layer formula.
- **Wet over dry.** One wet film per pixel. Strokes pick up and mix with wet paint and sit cleanly on dry paint; `dry()` composites the film into the base, fixing its color and keeping its height as relief.

## Brushes

A stroke is a footprint of strands swept along a centripetal Catmull-Rom spline resampled at 1 px (subdivided on sharp bends so wide outer bristles leave no gaps). Each strand has its own reservoir, tint, and wobble; it deposits by pressure, load, and contact with the weave, and picks up wet paint as it goes. Streaks, dry-brush breaks, ridges, and carried color come out of the sweep rather than being drawn.

- **Sub-pixel deposits.** Each sample splats bilinearly into four pixels. *Why:* thin and slanted strokes otherwise alias into dashes.
- **A mark finer than the pixel grid covers part of a pixel.** The wet film has a cover per pixel, and its color applies to that share only. Marks up to 2 px wide cover the area they sweep; from 4 px any deposit covers its pixel. *Why:* opaque paint hides at any thickness a brush can lay, so without cover every line under 2 px came out about 3 px wide. Laying less paint instead would make a hairline vanish into wet paint.
- **Where fine and broad paint share a wet pixel, the mixed film hides as much as the two did apart.** A pixel holds one film with one cover, so each touch solves for the cover at which that film hides what the old film and the new paint hide between them. A hairline stays fine in clear medium or a thin wash and spreads as the wet color under it gets stronger, a wide stroke widens a wet hairline only as far as it hides, and paint never bares the ground by landing. *Why:* giving every wet pixel full cover snapped a hairline from 1 px to 3 px at the invisible rim of a wash.
- **Fine brushes streak less** (streak scaled by ((width − 1) / 9)³). *Why:* a 3 px line has to hold together.
- **Round, soft, and filbert brushes thin to a point** as pressure falls, start and `lift`-end on their rounded footprint, and stamp a disc for a one-point dab; flat, fan, splayed, and knife keep their straight ends and dab as short press-and-lift sweeps.
- **A round, soft, or filbert stroke shorter than its footprint reaches past the ends of its path,** by less as the path lengthens and not at all once it is twice the footprint. *Why:* the rounded ends fit inside the path, so a 2 px touch painted a sliver where a dab painted a full disc.
- **Surface contact.** A dry brush thins evenly on a smooth panel. With `relief` above zero, light contact also responds to dried film height relative to four neighbors a brush radius away. This lets a brush catch a ridge while leaving a uniform coat alone. The default of zero preserves existing strokes. `fine_weave` and `coarse_weave` vary thread width, height, slubbing, and drift from the canvas seed so dry brush catches an irregular linen grain; `paper` uses isotropic multi-scale noise for cold-press tooth.
- **Every stroke is measured** (covered, gaps, mixed, picked up, length, changed bounds) through a per-pixel mark buffer whose base value only grows, so measurements stay unique across reverts.

## The sandbox

Scripts run in the QuickJS-ng WebAssembly module from `quickjs-wasi`. The engine compiles the module once, then instantiates it synchronously for each passage so `Painting.run()` stays synchronous. The adapter uses the module's typed exports directly, so the dependency is pinned.

- **Promises settle before commit.** The interpreter reports rejected promises and any handlers attached later. Only after draining queued jobs can the host tell which rejections remain unhandled. An unhandled rejection or a final promise still pending at that point fails the passage.

- **A fresh runtime and context per run**, with a heap cap, a stack cap, and an interrupt handler polled while the script runs. *Why:* nothing leaks between runs, and runaway loops stop without the host's cooperation. `node:vm` was rejected because it is not a security boundary; native isolates because they tie the package to a compiled addon.
- **The guest's stack ends before the host's.** The guest cap is 256 KiB, so runaway recursion reaches QuickJS's own limit and comes back as a script error. A caller already deep in its stack, or a vocabulary call handed deeply nested data, can still run out first; that overflow ends the run as the same script error, whether or not the script caught it. *Why:* WASM frames live on the host's stack, and at 512 KiB plain recursion overflowed Node's default one and threw out of `Painting.run()`.
- **The interrupt is armed after the prelude** and cannot be caught by the script. The time budget, the stroke cap, and the caller's `cancelled()` all stop a run through it.
- **A halt also holds outside the interpreter.** QuickJS polls the interrupt only every few thousand loop iterations and never during a host call, so the vocabulary asks whether the run has halted before every host call, and the stroke kernel asks every 50,000 px its bristles sweep (about 10 ms). A halted run does no more work, and its status is the halt whatever the script did afterwards. One long built-in call never polls, so the run checks once more when the script ends. *Why:* the interrupt cannot reach a host call, so on it alone the time limit and `cancelled()` would not hold while the vocabulary works.
- **What a script stores in the host is capped,** since the heap cap covers only the script's own memory: a painting keeps at most 1,000 names each for brushes, palette colors and helpers. Saved helper sources share a limit of 524,288 UTF-16 code units.
- **Host calls pass JSON strings.** *Why:* one marshaling path, nothing guest-owned crosses the boundary, and validation sees plain data. The prelude sends non-finite numbers as text so error messages can name them.
- **Errors point into the script:** the first `passage.js:line:column` frame of the stack is reported, so a vocabulary error names the script line that called it.
- **No clock, no `Math.random`, no `WeakRef`:** the prelude replaces `Math.random` and `Date` with functions that throw and point to `rand()`, and deletes `performance`, `WeakRef`, and `FinalizationRegistry`. *Why:* a run must replay exactly.

## Determinism

- **The engine carries its own math** (`src/math/portable.ts`): sine, cosine, arctangent, exponential, logarithm, powers, and vector length, built from `+ - * /` and `Math.sqrt` alone, whose results IEEE 754 fixes to the last bit. *Why:* JavaScript leaves the last bit of `Math.sin`, `Math.exp`, `**`, and the rest to the engine, and V8 and JavaScriptCore disagree. One such bit can move a sample across a pixel boundary or a threshold and change every later stroke that picks up its paint. Scripts run on QuickJS's own math inside the sandbox, which is the same everywhere.
- Stroke randomness comes from the canvas seed and a stroke counter; the counter is restored on rollback and revert.
- `rand()` is seeded by the canvas seed and the run's number, so each run has its own stream and a dry run predicts the real run exactly.
- `noise()` is one field per painting, seeded by the canvas seed alone, so passages can agree on it.
- The time budget decides only whether a run may finish; it never reaches the canvas.
- **Replaying a journal is held to the limits of the painting it replays onto** (time, strokes, script memory), and a run that passes one throws `budget_exceeded` naming the limit to raise. *Why:* a journal is code this process never saw run, so it gets the bounds a script gets; a journal painted under looser limits or on a faster machine replays once the caller raises them. Rebuilding a painting's own runs on a far revert is not held to the clock, since those scripts completed here under the limits.

## Runs, undo, and checkpoints

- **A run is atomic.** Before a stroke or `dry()` first writes a 64 px tile, the tile's affected channels (wet K and S, wet volume and cover, dry base) are copied aside. A run that errors, exceeds a budget, is cancelled, or is a dry run is restored from those tiles, along with the brushes, palette colors, helper sources and stroke counter it started with.
- **The checkpoint is the number of committed runs.** `revert(n)` restores each later run's saved tiles, newest first.
- **Reverting past the undo budget replays.** The oldest runs' tiles are dropped once their total passes `limits.undoBytes`; reverting to before them rebuilds the canvas by replaying the kept scripts. *Why:* every checkpoint stays reachable, so callers never handle an "out of reach" error; only reverts far back pay the replay cost.
- `expectCheckpoint` refuses a run (`canvas_changed`) when the painting has moved, so a retried request can't land twice.

## The vocabulary

The script API is physics and senses: brushes, strokes, mixing, drying, reading the canvas and a reference, views, logs, and raw randomness. It has no shapes, fills, gradients, or scatter helpers. *Why:* the script author decides every form and every mix; the engine only simulates what a brush and paint would do with those decisions.

- **Arguments are checked with messages that name the function and field** (`stroke(): load must be a number from 0 to 1 (got 1.5)`), and unknown option names are rejected rather than ignored. *Why:* the main author is a model reading the message to fix its next attempt. `Painting.view`, `at`, `diff`, and `image` run the same checks (`src/arguments.ts`), so a bad number from a caller is an `invalid_options` error and never a blank image.
- **A number within 1e-9 of a bound is the bound.** *Why:* scripts compute pressures and loads, and float arithmetic lands a hair outside 0–1 (`Math.sin(2 * Math.PI)` is -2.4e-16).
- **A string color needs `#`; any other string names a palette color.** *Why:* three-letter words like `fed` and `add` are valid hex digits, so accepting bare hex would turn a mistyped palette name into a color.
- **Names persist.** `brush()`, `palette()` and `helper()` definitions stay for later runs and go back with a revert. A helper is recompiled from source in the guest global scope, so its arguments must carry any local state.
- **Senses clamp, regions clip.** `at`, `lit`, `wet`, `height`, `ref.at`, and `ref.edge` clamp points to the canvas; a region is clipped, and one with no pixels on the canvas is an error. `show(options)` and `diff(options)` read an object with none of `x`, `y`, `w`, `h` as options over the whole canvas; `show` and `painting.view` accept a whole-number `zoom` (≥ 1) that enlarges in exact pixel blocks up to `maxSide`.
- **Stroke bounds guard the host:** at most 10,000 path points, no point more than a canvas width or height off the canvas, at most 20 × (width + height) px of path. *Why:* the kernel runs in the host, where the interrupt can't reach it.
- `src/script/vocabulary-dts.ts` is the vocabulary as TypeScript declarations; a test checks it declares exactly the globals the prelude defines.

## Run review

Each run reports p10/p50/p90 of covered, gaps, and mixed; a review of stroke length, width, direction spread (circular, mod 180°), the share repeating one length/angle/width bin, and the share shorter than 1.5× their width; and at most three observations stated as counted facts. *Why:* a mechanical fill (hundreds of identical strokes) is the commonest way code paints badly, and the author should see it in numbers, without being told what to do.

## Reference

A reference image is resampled once to canvas resolution under `cover`, `contain`, or `stretch`. `ref.edge` uses a Sobel gradient of blurred OKLab lightness, extending the image edge through padding so the border creates no false contour. `diff` samples only the overlap, using the smallest whole stride on both axes that keeps the count at or below 250,000. It compares unlit paint to the reference in OKLab and names the worst cells. The `difference` view maps that same distance to linear grey from black at zero to white at one. Both reference views mark padding with purple checks and share the painting's crop, zoom and grid. The journal records the image's size, fit, and SHA-256, and replay refuses any other image. `decodePng` reads at most 8192 × 8192 px and never inflates past what the header describes, since a PNG's header decides how much memory decoding it takes.

## Journal and timelapse

The journal is JSON Lines: a header with the engine version, size, ground spectrum, texture, seed, px per mm, and reference fingerprint, then one line per committed run with its code, label, stroke count, and brushwork. Reverted runs and dry runs never reach it. The ground is recorded as bands and hex: the bands replay it exactly, and the hex keeps its color when a later engine reads bands differently. The engine carries no older kernels; a journal from another version replays exactly under that version, which the CLI's warning names. A timelapse replays the journal onto a fresh canvas and captures frames spaced by brushwork (√(length × width) per stroke), re-rendering only the area changed since the last frame, then encodes a looping GIF with one median-cut palette and an ordered dither, so unchanged paint stays identical between frames. The first replay builds a color histogram. A second replay maps frames to the shared palette and encodes them as they arrive. This costs a second pass through the scripts but keeps only one RGB frame and two indexed frames alongside the compressed output.

## Naming

The package is `paintscript`, unscoped, with a `paintscript` CLI. *Why:* it is a standalone engine with its own audience outside any one server, and an unscoped name gives a clean `npx paintscript`.
