# Octatrick

Sketch **Elektron Octatrack** projects on your phone, then export them as a **real Octatrack project**
(banks, patterns, parameter locks, sample slots, slices) and load them on the device.

Octatrick is a web app (PWA): open it in your phone's browser, add it to the home screen, and it
runs full-screen and offline. Everything is saved on the phone automatically.

## What you can do

- **8 tracks** that work like Octatrack audio tracks with Flex machines
- **16 patterns** (Bank A, A01–A16), 2–64 steps, 4 pages, cue the next pattern while playing
- **Trigs, trigless lock trigs and parameter locks**: hold a step, move a slider → that step is locked
- **Trig conditions**: FILL / !FILL, PRE, NEI, 1ST, 1%–99%, A:B (1:2 … 8:8), with a FILL button
- **Sample locks** (a different sample per step) and **slices** (STRT picks the slice)
- Per-track **SRC** (pitch, start), **AMP** (attack, hold, release, volume, balance),
  **FX1** multimode filter (base, width, Q) and level
- **Samples**: built-in synthesized kit, import any audio file from the phone, record with the mic,
  slice into 2–64 equal slices — up to 128 Flex slots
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

Mapping: patterns → Bank A, track settings → Part 1, sample *n* → Flex slot *n*, tempo → project tempo.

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
card backup. Sounds are previewed with Octatrick's own engine, so filters and envelopes sound
close to, but not exactly like, the Octatrack. Not exported yet: scenes, LFOs, FX2, micro-timing,
trig repeats, swing, MIDI tracks, banks B–P.

## Running it

It is a static site in `web/` — no build step is needed to run it.

- **On your phone:** enable GitHub Pages for this repository (Settings › Pages › Source: *GitHub
  Actions*). The workflow in `.github/workflows/pages.yml` deploys `web/` on every push to `main`.
  Open the Pages URL on your phone and use *Add to Home Screen*.
- **Locally:** `cd web && python3 -m http.server 8000`, then open http://localhost:8000
  (a plain `file://` open won't work because of ES modules and WebAssembly).

To change the Octatrack file writer, edit `ot-bridge/src/lib.rs` and run `./build-wasm.sh`
(needs Rust, the `wasm32-unknown-unknown` target and `wasm-bindgen-cli` 0.2.100).
`cargo run --example verify_export -- <unzipped-folder> <PROJECTNAME>` (in `ot-bridge/`) prints
what an exported project contains.

## License

GPL-3.0-or-later (required by ot-tools-io). Octatrack is a trademark of Elektron Music Machines;
this project is not affiliated with Elektron.
