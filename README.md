# Octatrick

Sketch **Elektron Octatrack** projects on your phone, then export them as a **real Octatrack project**
(banks, patterns, parameter locks, sample slots, slices) and load them on the device.

Octatrick is a web app (PWA): open it in your phone's browser, add it to the home screen, and it
runs full-screen and offline. Everything is saved on the phone automatically.

## What you can do

- **8 audio tracks** with all five Octatrack machines: **Flex**, **Static**, **Thru** (phone mic as
  live input), **Neighbor** (feeds the previous track through this track's effects) and **Pickup**
  (exported; not playable in the app)
- **16 banks × 16 patterns** (A01–P16) and **4 parts per bank**; cue the next pattern while playing.
  The pattern sheet has COPY / PASTE / CLEAR tools: copy a pattern once, then tap as many patterns
  (in any bank) as you like to paste into them; ↶ undoes the last paste or clear. Parts and single
  tracks can be copied and pasted too
- **All parameter pages** per track:
  - Parameters are knobs: drag up/down (or sideways) to turn, slow drags are finer, double-tap resets to the default; tap the value under a knob to type it or step it exactly. PTCH is −12 to +12 semitones like on the Octatrack (drag = semitones, value pad = 0.2 steps); a locked value lights green.
  - **SRC** – PTCH, STRT, LEN, RATE, RTRG, RTIM (Flex/Static), Thru and Neighbor inputs, slice mode, length mode (retrigs are monophonic: a new trig cuts any pending retrigs of the previous one)
  - **AMP** – ATK, HOLD, REL, VOL, BAL
  - **LFO** – 3 LFOs with speed and depth, plus destination (any parameter), waveform, multiplier and trig mode
  - **FX1 / FX2** – all Octatrack effect types: multimode filter, EQ, DJ EQ, phaser, flanger,
    chorus, spatializer, comb filter, compressor, lo-fi; and on FX2 also delay, plate, spring and dark reverb
  - **MIX** – track level and mute
- **Scenes and crossfader**: 16 scenes per part, scene A / B slots, a crossfader, and scene locks
  on any parameter, including track level (XLV)
- **Trigs**: sample trigs, trigless lock trigs, **parameter locks** on every parameter, sample locks,
  **trig conditions** (FILL / !FILL, PRE, NEI, 1ST, 1%–99%, A:B), **micro-timing** (±23/384),
  **trig count** (1–8 hits per step), and **slide**
- **Trig tools** under the grid: COPY / PASTE / CLEAR the visible page of the track, ↶ undo, and
  **FOLLOW** (off by default: the grid stays on the page you chose while playing). On the step page,
  **COPY** copies a trig with its locks and conditions; then tap steps on any track or page to paste it
- **Pattern setup**: length (1–64), scale (2× … 1/8×), *normal* or *per-track* mode with per-track
  length and scale, and **swing**
- **Samples**: built-in synthesized kit, import any audio file, record with the mic,
  slice into 2–64 equal slices, loop on/off, up to 128 slots
- **Setup pages**: tap the active page again (the Octatrack's double press) for SRC SETUP (LOOP, SLIC,
  LEN, RATE, TSTR, TSNS), AMP SETUP, LFO SETUP (destination, wave, multiplier, trig mode) and the
  effects' setup pages
- **Audio editor** like the Octatrack's: TRIM (start, end, loop point), SLICE (grid 2–64, add at cursor,
  delete, drag slice points, automatic transient slicing, zero-crossing snap, zoom) and ATTRIBUTES
  (loop off / normal / ping-pong, timestretch off / normal / beat, trig quantization, gain ±24 dB,
  original tempo and trim length in bars). Everything is written to the `.ot` files and markers.
  A yellow **bar.beat ruler** (at the sample's ORIG. TEMPO, from the trim start) shows where every
  point lands on the grid; slices are labelled with their position (e.g. `3 · 1.2.1`), and **BEAT SNAP**
  (1/16, 1/8, 1/4, bar) snaps markers and slice points to it. **LINEAR LOCKS / RANDOM LOCKS** (editor
  SLICE page, or SRC page) put a trig with a slice lock on the track for every slice — on the step
  where the slice starts, or spread evenly if the slices don't fit the pattern
- Playback follows it: trim, loop and ping-pong loops, sample gain, and **timestretch** to the project
  tempo (TSTR), with RATE in PTCH or TSTR mode
- **Sample library** that stays on the phone across projects, with a **folder tree**: open folders and
  subfolders, go back with the breadcrumb, create, rename (or move) and delete folders, move samples
  between folders. Import single files, whole folders or ZIP sample packs into the folder you are in —
  folders and packs keep their own structure. Search the current folder and everything below it, and
  **prelisten** with one tap
  (waveform, playhead, loop, auto-play). **USE** puts a sample on the track (or a sample lock) and
  copies it into a project slot. ★ saves a project sample (such as a mic recording) into the library
- **Track recorders** like the Octatrack's: each track has a recorder buffer (R1–R8) on the **REC** page.
  Record the mic (INPUT), any track's output or the MAIN mix (**resampling**), by hand (● REC, or hold
  in TRIG HOLD mode) or with **recorder trigs** (select a step, tap ● REC in the step bar). RLEN, TRIG,
  LOOP, QREC (start on the step grid while playing), QPL, FIN and FOUT are on REC SETUP (tap REC again).
  **USE** plays the buffer on the track (or as a sample lock); **SAVE** copies it into the project pool
  and the library's *Recordings* folder
- **One screen**: 2 rows of 8 steps with the knobs right below, no scrolling
- **Pads and live recording**: TRACKS, NOTES (−12…+12 semitones) and SLICES turn the steps into pads. With
  **●** on and the sequencer running, hits become trigs (with pitch or slice locks) and knob moves become
  parameter locks. QUANTIZE (off keeps the timing as micro-timing), CLICK (metronome), ↶ TAKE (undo)
- **Tuner** in the top display: note and cents of the selected track's sound, before effects
- **Finish a track** (☰): turns one pattern into a full techno arrangement in one of eight styles (dub to
  hard, 122–150 BPM), or starts a new project with one. Pattern 16 of the bank is the main loop, patterns
  1–8 are the sections; UPDATE SECTIONS rebuilds them from the main loop. PLAY TRACK plays them in a
  row with FILL on the last round of each. 14 short timed steps, a fix list, an idea box and a limit of two
  tracks in progress help to get to the end. The arrangement itself is not in the export yet: the app
  shows a table to enter in the Octatrack's arranger
- **Projects**: keep several on the phone, switch, duplicate, delete, and make **backup files** (project and
  samples in one ZIP) that open again in Octatrick on any phone
- **Export to Octatrack**: one ZIP with everything the Octatrack needs

## Exporting to the Octatrack

Menu ☰ → **Export to Octatrack** → Build → Download (or Share / Save to Files on iPhone).

The ZIP contains:

```
PROJECTNAME/            project.work, markers.work, bank01–16.work, arr01–08.work
AUDIO/PROJECTNAME/      the samples as 44.1 kHz / 16-bit WAVs, each with a .ot file
PROJECTNAME_README.txt
```

1. Back up your CF card.
2. Unzip, then copy **both** `PROJECTNAME/` and `AUDIO/PROJECTNAME/` into a **Set** folder on the
   CF card (merge with the existing `AUDIO` folder, don't replace it). Use a card reader or
   the Octatrack's USB DISK MODE.
3. On the Octatrack: **PROJECT › LOAD PROJECT › PROJECTNAME**.

Mapping: banks and patterns, parts, scenes and LFO setups go 1:1 into the project. Sample *n* goes into Flex slot *n* **and** Static slot *n*. Tempo becomes the project tempo. Banks you never touched are written as blank Octatrack banks.

## How the export works

The Octatrack's project and bank files are binary formats without public documentation. Octatrick
writes them with [ot-tools-io](https://gitlab.com/ot-tools/ot-tools-io), an open-source,
reverse-engineered implementation, compiled to WebAssembly (`ot-bridge/` → `web/pkg/`).

Checks done during development (`ot-bridge/tests`):

- the library's default bank, markers and project files are **byte-identical** to a blank project
  saved by a real Octatrack;
- every exported file is parsed back and its checksum verified; trig positions, conditions,
  p-locks, slot paths and slice markers match what was entered in the app.

Octatrick has not yet been tested by loading an export on Octatrack hardware, so please keep a
card backup.

### What is approximate

- **Sound character**: Elektron's DSP code is not public, so Octatrick emulates the traits the
  Octatrack is known for: a feed-forward peak compressor with a hard knee, very fast timing (it rides
  single waveform cycles, so it pumps and adds grit) and make-up gain into a soft clipper; a 2-pole
  resonant multimode filter with input drive (FILTER SETUP DIST) and saturating resonance; and an
  output that saturates and clips when the mix is hot, instead of a clean limiter.
- **Sound**: the in-app preview is Octatrick's own Web Audio engine. Filters, envelopes and especially
  the effects (reverbs, compressor, lo-fi, comb) are close to, but not exactly like, the Octatrack.
  The *values* written to the project are what you set; only the preview differs.
- **LFO destinations** are written in the order SRC, LFO, AMP, FX1, FX2 (6 parameters each). This order
  is inferred from real project files, not documented.
- A few effect parameter names (comb, plate, spring, DJ EQ) follow the manual as closely as I could,
  but may differ slightly from the device's screen.
- **Setup pages**: the stored values and their defaults come from real Octatrack files, but the meaning
  of some options is my reading of the manual: AMP setup SYNC / ATCK / FX1 / FX2, the multimode filter's
  setup page, and some reverb / spatializer setup labels. SRC setup LOOP ON is treated as "follow the
  sample's loop setting". Only the AMP envelope type changes Octatrick's preview; the others are exported.
- **Timestretch** in the preview is a simple granular algorithm, so it sounds rougher than the Octatrack's.
- **Recorders**: the recording setup is exported per track. The source encoding (INAB / INCD / SRC3:
  T1–T8 = 1–8, MAIN = 9) and the FIN / FOUT / QREC values are my reading of the format. The Octatrack
  does not store recorder buffers in a project, so buffers that a track or sample lock uses are exported
  as normal sample slots after your samples. **Recorder trigs are not exported** (their storage format
  is unknown) — place them again on the device.

### Not supported yet

Arranger, MIDI tracks, the master track (T8 as master), custom LFO designer waveforms, per-slice
loop points in the editor (exported if present), Pickup playback in the app, and project-level settings
(MIDI, memory, mixer).

## Running it

It is a static site in `web/` — no build step is needed to run it.

- **On your phone:** the app is live at https://molgino.github.io/octatrick/web/ (GitHub Pages, deployed from `main`).
  Open it on your phone and use *Add to Home Screen*. If you switch Pages to *GitHub Actions*, the
  workflow in `.github/workflows/pages.yml` serves `web/` at the shorter URL instead.
- **Locally:** `cd web && python3 -m http.server 8000`, then open http://localhost:8000
  (a plain `file://` open won't work because of ES modules and WebAssembly).

To change the Octatrack file writer, edit `ot-bridge/src/lib.rs` and run `./build-wasm.sh`
(needs Rust, the `wasm32-unknown-unknown` target and `wasm-bindgen-cli` 0.2.100).
`cargo run --example verify_export -- <unzipped-folder> <PROJECTNAME>` (in `ot-bridge/`) prints
what an exported project contains.

## License

GPL-3.0-or-later (required by ot-tools-io). Octatrack is a trademark of Elektron Music Machines;
this project is not affiliated with Elektron.
