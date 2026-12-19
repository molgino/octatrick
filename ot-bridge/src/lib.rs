// SPDX-License-Identifier: GPL-3.0-or-later
//! Turns an Octatrick project (JSON, produced by the web app) into the binary/text
//! files of a real Octatrack project, using the reverse-engineered file formats
//! implemented by the `ot-tools-io` crate.
//!
//! Output (paths relative to the Set folder on the CF card):
//!   <PROJECT>/project.work, markers.work, bank01..16.work, arr01..08.work
//!   AUDIO/<PROJECT>/<sample>.ot   (sample attribute files; the WAVs are written by the app)

use ot_tools_io::settings::{LoopMode, SlotType, TimeStretchMode, TrigQuantizationMode};
use ot_tools_io::slices::{Slice, SLICE_LOOP_POINT_DISABLED};
use ot_tools_io::types::{SlotAttributes, SlotMarkers};
use ot_tools_io::{
    ArrangementFile, BankFile, MarkersFile, OctatrackFileIO, ProjectFile, SampleSettingsFile,
};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::PathBuf;

#[derive(Deserialize)]
pub struct ProjectIn {
    pub name: String,
    pub bpm: f32,
    pub slots: Vec<SlotIn>,
    pub tracks: Vec<TrackIn>,
    pub patterns: Vec<PatternIn>,
}

/// One Flex sample slot.
#[derive(Deserialize)]
pub struct SlotIn {
    /// 1-based slot number (1..=128)
    pub slot: u8,
    /// Path as written into project.work, e.g. "../AUDIO/MYPROJ/kick.wav"
    pub path: String,
    /// Length in sample frames at 44.1 kHz
    pub frames: u32,
    /// Slice start/end points in frames (empty = no slices)
    #[serde(default)]
    pub slices: Vec<[u32; 2]>,
    /// Loop the sample (loop mode NORMAL)
    #[serde(default)]
    pub looped: bool,
}

/// Track settings stored in Part 1 (all values in Octatrack 0..127 units).
#[derive(Deserialize)]
pub struct TrackIn {
    /// 0-based Flex slot id assigned to the track
    pub slot: u8,
    #[serde(default)]
    pub slice_mode: bool,
    pub ptch: u8,
    pub strt: u8,
    pub vol: u8,
    pub bal: u8,
    pub atk: u8,
    pub hold: u8,
    pub rel: u8,
    pub hp: u8,
    pub lp: u8,
    pub reso: u8,
    pub level: u8,
}

#[derive(Deserialize)]
pub struct PatternIn {
    pub length: u8,
    pub tracks: Vec<PatternTrackIn>,
}

#[derive(Deserialize)]
pub struct PatternTrackIn {
    pub steps: Vec<StepIn>,
}

#[derive(Deserialize)]
pub struct StepIn {
    /// 0-based step index (0..64)
    pub i: u8,
    /// "trig" (sample trig) or "lock" (trigless parameter-lock trig)
    pub kind: String,
    /// Trig condition id as stored by the Octatrack (0 = none)
    #[serde(default)]
    pub cond: u8,
    /// Parameter locks: ptch, strt, vol, bal, hp, lp, reso, slot (0-based flex slot)
    #[serde(default)]
    pub locks: HashMap<String, u8>,
}

pub type Files = Vec<(String, Vec<u8>)>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// Byte/bit location of a step in an 8-byte Octatrack trig mask.
/// Byte order: page4 1st half, page4 2nd half, page3 1st, page3 2nd, page2 1st,
/// page2 2nd, page1 2nd half, page1 1st half. Bit 0 = first step of the half page.
pub fn trig_mask_pos(step: usize) -> (usize, u8) {
    let page = step / 16;
    let half = (step % 16) / 8;
    let byte = if page == 0 { 7 - half } else { (3 - page) * 2 + half };
    (byte, 1u8 << (step % 8))
}

fn tempo_x24(bpm: f32) -> u32 {
    ((bpm.clamp(30.0, 300.0) * 24.0).round()) as u32
}

fn markers_for(slot: &SlotIn) -> Result<SlotMarkers, String> {
    let mut m = SlotMarkers {
        trim_offset: 0,
        trim_end: slot.frames,
        loop_point: 0,
        ..Default::default()
    };
    for (n, [s, e]) in slot.slices.iter().take(64).enumerate() {
        m.slices[n] = Slice {
            trim_start: *s,
            trim_end: (*e).min(slot.frames),
            loop_start: SLICE_LOOP_POINT_DISABLED,
        };
    }
    m.slice_count = slot.slices.len().min(64) as u32;
    Ok(m)
}

fn bars_x100(frames: u32, bpm: f32) -> u32 {
    let seconds = frames as f64 / 44100.0;
    let bars = seconds * bpm as f64 / 60.0 / 4.0;
    (bars * 100.0).round().max(1.0) as u32
}

pub fn build(p: &ProjectIn) -> Result<Files, String> {
    let dir = sanitize(&p.name);
    let tempo = tempo_x24(p.bpm);
    let mut files: Files = Vec::new();

    // ---- project.work (text) + markers.work + .ot sample attribute files ----
    let mut project = ProjectFile::default();
    project.settings.tempo.tempo = tempo;
    project.settings.tempo.pattern_tempo_enabled = false;
    let mut markers = MarkersFile::default();

    for s in &p.slots {
        if !(1..=128).contains(&s.slot) {
            return Err(format!("slot {} out of range", s.slot));
        }
        let idx = (s.slot - 1) as usize;
        let loop_mode = if s.looped { LoopMode::Normal } else { LoopMode::Off };
        let stretch = if s.looped { TimeStretchMode::Normal } else { TimeStretchMode::Off };
        project.slots.flex_slots[idx] = Some(
            SlotAttributes::new(
                SlotType::Flex,
                s.slot,
                Some(PathBuf::from(&s.path)),
                Some(stretch),
                Some(loop_mode),
                Some(TrigQuantizationMode::default()),
                Some(48),
                Some(tempo as u16),
            )
            .map_err(err)?,
        );
        let m = markers_for(s)?;
        markers.flex_slots[idx] = m;

        let bars = bars_x100(s.frames, p.bpm);
        let ot = SampleSettingsFile::new(
            m,
            Some(48),
            Some(tempo),
            Some(bars),
            Some(bars),
            Some(stretch),
            Some(TrigQuantizationMode::default()),
            Some(loop_mode),
        )
        .map_err(err)?;
        let wav_name = s.path.rsplit('/').next().unwrap_or("sample.wav");
        let ot_name = match wav_name.rfind('.') {
            Some(i) => format!("{}.ot", &wav_name[..i]),
            None => format!("{wav_name}.ot"),
        };
        files.push((format!("AUDIO/{dir}/{ot_name}"), ot.to_bytes().map_err(err)?));
    }

    files.push((format!("{dir}/project.work"), project.to_bytes().map_err(err)?));
    files.push((format!("{dir}/markers.work"), markers.to_bytes().map_err(err)?));

    // ---- bank01.work: Part 1 + up to 16 patterns ----
    let mut bank = BankFile::default();
    for part in [&mut bank.parts_unsaved[0], &mut bank.parts_saved[0]] {
        for (t, tr) in p.tracks.iter().take(8).enumerate() {
            part.audio_track_machine_types[t] = 1; // Flex
            part.audio_track_machine_slots[t].flex_slot_id = tr.slot.min(127);
            let fm = &mut part.audio_track_machine_params[t].flex_machine;
            fm.ptch = tr.ptch.min(127);
            fm.strt = tr.strt.min(127);
            part.audio_track_machine_setup[t].flex_machine.slic = u8::from(tr.slice_mode);
            let v = &mut part.audio_track_params_values[t];
            v.amp.vol = tr.vol.min(127);
            v.amp.bal = tr.bal.min(127);
            v.amp.atk = tr.atk.min(127);
            v.amp.hold = tr.hold.min(127);
            v.amp.rel = tr.rel.min(127);
            v.fx1.param_1 = tr.hp.min(127);
            v.fx1.param_2 = tr.lp.min(127);
            v.fx1.param_3 = tr.reso.min(127);
            part.audio_track_volumes[t].main = tr.level.min(127);
        }
    }

    for (pi, pat_in) in p.patterns.iter().take(16).enumerate() {
        let pat = &mut bank.patterns[pi];
        pat.part_assignment = 0;
        pat.scale.master_len = pat_in.length.clamp(2, 64);
        pat.tempo_1 = (tempo >> 8) as u8;
        pat.tempo_2 = (tempo & 0xff) as u8;
        for (t, tr_in) in pat_in.tracks.iter().take(8).enumerate() {
            let tr = &mut pat.audio_track_trigs[t];
            for st in &tr_in.steps {
                let i = st.i as usize;
                if i >= 64 {
                    continue;
                }
                let (byte, bit) = trig_mask_pos(i);
                match st.kind.as_str() {
                    "lock" => tr.trig_masks.plock[byte] |= bit,
                    _ => tr.trig_masks.trigger[byte] |= bit,
                }
                if st.cond <= 64 {
                    tr.trig_offsets_repeats_conditions[i].condition = st.cond;
                }
                let pl = &mut tr.plocks[i];
                for (k, v) in &st.locks {
                    let v = (*v).min(127);
                    match k.as_str() {
                        "ptch" => pl.machine.param1 = v,
                        "strt" => pl.machine.param2 = v,
                        "vol" => pl.amp.vol = v,
                        "bal" => pl.amp.bal = v,
                        "hp" => pl.fx1.param_1 = v,
                        "lp" => pl.fx1.param_2 = v,
                        "reso" => pl.fx1.param_3 = v,
                        "slot" => pl.flex_slot_id = v,
                        _ => {}
                    }
                }
            }
        }
    }
    files.push((format!("{dir}/bank01.work"), bank.to_bytes().map_err(err)?));

    let blank_bank = BankFile::default().to_bytes().map_err(err)?;
    for b in 2..=16 {
        files.push((format!("{dir}/bank{b:02}.work"), blank_bank.clone()));
    }
    let arr = ArrangementFile::default().to_bytes().map_err(err)?;
    for a in 1..=8 {
        files.push((format!("{dir}/arr{a:02}.work"), arr.clone()));
    }
    Ok(files)
}

/// Octatrack-safe folder/file name: upper case A-Z, 0-9, _ and -, max 24 chars.
pub fn sanitize(name: &str) -> String {
    let s: String = name
        .to_uppercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(24)
        .collect();
    if s.is_empty() { "OCTATRICK".into() } else { s }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use wasm_bindgen::prelude::*;

    /// Returns an array of [path, Uint8Array] pairs.
    #[wasm_bindgen]
    pub fn build_octatrack_project(json: &str) -> Result<js_sys::Array, JsValue> {
        let p: super::ProjectIn =
            serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let files = super::build(&p).map_err(|e| JsValue::from_str(&e))?;
        let out = js_sys::Array::new();
        for (path, bytes) in files {
            let pair = js_sys::Array::new();
            pair.push(&JsValue::from_str(&path));
            pair.push(&js_sys::Uint8Array::from(bytes.as_slice()));
            out.push(&pair);
        }
        Ok(out)
    }
}
