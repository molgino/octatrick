// SPDX-License-Identifier: GPL-3.0-or-later
//! Turns an Octatrick project (JSON, produced by the web app) into the files of a real
//! Octatrack project, using the reverse-engineered formats implemented by `ot-tools-io`.
//!
//! Output (paths relative to the Set folder on the CF card):
//!   <PROJECT>/project.work, markers.work, bank01..16.work, arr01..08.work
//!   AUDIO/<PROJECT>/<sample>.ot   (sample attribute files; the WAVs are written by the app)
//!
//! Track parameters are addressed by index 0..29 in the Octatrack's own order:
//!   0-5 machine, 6-11 LFO (SPD1-3, DEP1-3), 12-17 AMP, 18-23 FX1, 24-29 FX2.

use ot_tools_io::parts::{AudioTrackAmpParamsValues, AudioTrackFxParamsValues, LfoParamsValues};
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
    pub banks: Vec<BankIn>,
}

/// One sample, written to Flex slot `slot` and Static slot `slot`.
#[derive(Deserialize)]
pub struct SlotIn {
    /// 1-based slot number (1..=128)
    pub slot: u8,
    /// Path as written into project.work, e.g. "../AUDIO/MYPROJ/kick.wav"
    pub path: String,
    /// Length in sample frames at 44.1 kHz
    pub frames: u32,
    /// Slices: [start, end] or [start, end, loop_start] in frames
    #[serde(default)]
    pub slices: Vec<Vec<u32>>,
    /// Trim start / end in frames (default: whole sample)
    #[serde(default)]
    pub trim: Option<[u32; 2]>,
    /// Loop point in frames (default: trim start)
    #[serde(default)]
    pub loop_pt: Option<u32>,
    /// 0 Off, 1 Normal, 2 PingPong
    #[serde(default)]
    pub loop_mode: u8,
    /// 0 Off, 2 Normal, 3 Beat
    #[serde(default)]
    pub tstr: u8,
    /// Trig quantization id (255 = direct)
    #[serde(default = "default_quant")]
    pub quant: u8,
    /// 0..96, 48 = 0 dB
    #[serde(default = "default_gain")]
    pub gain: u8,
    /// Original tempo of the sample; None = project tempo
    #[serde(default)]
    pub bpm: Option<f32>,
}
fn default_quant() -> u8 {
    255
}
fn default_gain() -> u8 {
    48
}

#[derive(Deserialize)]
pub struct BankIn {
    /// 0-based bank index (0 = A .. 15 = P)
    pub index: u8,
    pub parts: Vec<PartIn>,
    pub patterns: Vec<PatternIn>,
}

#[derive(Deserialize)]
pub struct PartIn {
    pub tracks: Vec<TrackIn>,
    #[serde(default)]
    pub scenes: Vec<SceneIn>,
    #[serde(default)]
    pub scene_a: u8,
    #[serde(default = "default_scene_b")]
    pub scene_b: u8,
}
fn sixty_four() -> u8 {
    64
}
fn default_rec_src() -> [u8; 6] {
    [1, 1, 64, 0, 0, 1]
}
fn default_rec_proc() -> [u8; 6] {
    [0, 0, 0, 255, 255, 0]
}
fn default_amp_setup() -> [u8; 5] {
    [1, 1, 0, 0, 0]
}
fn default_scene_b() -> u8 {
    8
}

#[derive(Deserialize)]
pub struct TrackIn {
    /// Machine type: 0 Static, 1 Flex, 2 Thru, 3 Neighbor, 4 Pickup
    pub machine: u8,
    /// 0-based sample slot id used by the Flex and Static machines
    pub slot: u8,
    #[serde(default)]
    pub slice: bool,
    #[serde(default)]
    pub len_mode: u8,
    /// SRC setup: LOOP 0 OFF 1 ON 2 PIPO, RATE 0 PTCH 1 TSTR, TSTR 0 OFF 1 AUTO 2 NORM 3 BEAT, TSNS
    #[serde(default = "one")]
    pub loop_setup: u8,
    #[serde(default)]
    pub rate_setup: u8,
    #[serde(default = "one")]
    pub tstr: u8,
    #[serde(default = "sixty_four")]
    pub tsns: u8,
    /// AMP setup: AMP, SYNC, ATCK, FX1, FX2
    #[serde(default = "default_amp_setup")]
    pub amp_setup: [u8; 5],
    /// Recorder setup 1: INAB, INCD, RLEN, TRIG, SRC3, LOOP
    #[serde(default = "default_rec_src")]
    pub rec_src: [u8; 6],
    /// Recorder setup 2: FIN, FOUT, AB, QREC, QPL, CD
    #[serde(default = "default_rec_proc")]
    pub rec_proc: [u8; 6],
    /// Machine page values per machine type (6 each)
    pub flex: [u8; 6],
    pub static_m: [u8; 6],
    pub thru: [u8; 6],
    pub pickup: [u8; 6],
    /// Parameter values 6..29 (LFO, AMP, FX1, FX2)
    pub v: Vec<u8>,
    pub fx1: u8,
    pub fx2: u8,
    pub fx1_setup: [u8; 6],
    pub fx2_setup: [u8; 6],
    pub lfo_pmtr: [u8; 3],
    pub lfo_wave: [u8; 3],
    pub lfo_mult: [u8; 3],
    pub lfo_trig: [u8; 3],
    pub level: u8,
}

#[derive(Deserialize, Default)]
pub struct SceneIn {
    /// Per track: parameter index ("0".."29") -> value
    #[serde(default)]
    pub tracks: Vec<HashMap<String, u8>>,
    /// Per track ("0".."7"): scene level (XLV)
    #[serde(default)]
    pub xlv: HashMap<String, u8>,
}

#[derive(Deserialize)]
pub struct PatternIn {
    pub length: u8,
    #[serde(default)]
    pub part: u8,
    #[serde(default)]
    pub scale_mode: u8,
    #[serde(default = "default_scale")]
    pub scale: u8,
    #[serde(default)]
    pub swing: u8,
    pub tracks: Vec<PatternTrackIn>,
}
fn default_scale() -> u8 {
    2
}

#[derive(Deserialize)]
pub struct PatternTrackIn {
    #[serde(default = "default_len")]
    pub len: u8,
    #[serde(default = "default_scale")]
    pub scale: u8,
    pub steps: Vec<StepIn>,
}
fn default_len() -> u8 {
    16
}

#[derive(Deserialize)]
pub struct StepIn {
    /// 0-based step index (0..64)
    pub i: u8,
    /// "trig" (sample trig) or "lock" (trigless parameter-lock trig)
    pub kind: String,
    #[serde(default)]
    pub cond: u8,
    /// Parameter locks: "0".."29" -> value, "slot" -> 0-based sample slot
    #[serde(default)]
    pub locks: HashMap<String, u8>,
    /// Micro timing in 1/384 bar units (-23..=23)
    #[serde(default)]
    pub micro: i8,
    /// Trig count 1..=8
    #[serde(default = "one")]
    pub count: u8,
    #[serde(default)]
    pub slide: bool,
}
fn one() -> u8 {
    1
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

/// Encode trig count, condition and micro timing into the two interleaved bytes.
pub fn encode_trig_extra(count: u8, cond: u8, micro: i8) -> (u8, u8) {
    let n = (micro.clamp(-23, 23) as i16).rem_euclid(64) as u8; // 6-bit two's complement
    let b1 = (count.clamp(1, 8) - 1) * 32 + (n >> 1);
    let b2 = cond.min(64) + 128 * (n & 1);
    (b1, b2)
}

fn tempo_x24(bpm: f32) -> u32 {
    (bpm.clamp(30.0, 300.0) * 24.0).round() as u32
}

fn markers_for(slot: &SlotIn) -> SlotMarkers {
    let [ts, te] = slot.trim.unwrap_or([0, slot.frames]);
    let te = te.min(slot.frames).max(1);
    let ts = ts.min(te.saturating_sub(1));
    let lp = slot.loop_pt.unwrap_or(ts).clamp(ts, te.saturating_sub(1));
    let mut m = SlotMarkers { trim_offset: ts, trim_end: te, loop_point: lp, ..Default::default() };
    let mut n = 0;
    for sl in slot.slices.iter().take(64) {
        if sl.len() < 2 {
            continue;
        }
        let (a, b) = (sl[0].min(slot.frames), sl[1].min(slot.frames));
        if b <= a {
            continue;
        }
        let loop_start = sl.get(2).copied().filter(|l| *l >= a && *l < b).unwrap_or(SLICE_LOOP_POINT_DISABLED);
        m.slices[n] = Slice { trim_start: a, trim_end: b, loop_start };
        n += 1;
    }
    m.slice_count = n as u32;
    m
}

fn bars_x100(frames: u32, bpm: f32) -> u32 {
    let bars = frames as f64 / 44100.0 * bpm as f64 / 60.0 / 4.0;
    (bars * 100.0).round().max(1.0) as u32
}

/// Mutable access to the six fields of each parameter group, by index 0..29.
struct ParamRefs<'a> {
    machine: [&'a mut u8; 6],
    lfo: &'a mut LfoParamsValues,
    amp: &'a mut AudioTrackAmpParamsValues,
    fx1: &'a mut AudioTrackFxParamsValues,
    fx2: &'a mut AudioTrackFxParamsValues,
}

impl ParamRefs<'_> {
    fn set(&mut self, i: usize, v: u8) {
        let v = v.min(127);
        match i {
            0..=5 => *self.machine[i] = v,
            6 => self.lfo.spd1 = v,
            7 => self.lfo.spd2 = v,
            8 => self.lfo.spd3 = v,
            9 => self.lfo.dep1 = v,
            10 => self.lfo.dep2 = v,
            11 => self.lfo.dep3 = v,
            12 => self.amp.atk = v,
            13 => self.amp.hold = v,
            14 => self.amp.rel = v,
            15 => self.amp.vol = v,
            16 => self.amp.bal = v,
            17 => self.amp.f = v,
            18..=23 => set_fx(self.fx1, i - 18, v),
            24..=29 => set_fx(self.fx2, i - 24, v),
            _ => {}
        }
    }
}

fn set_fx(fx: &mut AudioTrackFxParamsValues, k: usize, v: u8) {
    match k {
        0 => fx.param_1 = v,
        1 => fx.param_2 = v,
        2 => fx.param_3 = v,
        3 => fx.param_4 = v,
        4 => fx.param_5 = v,
        _ => fx.param_6 = v,
    }
}

fn set6(dst: [&mut u8; 6], src: &[u8; 6]) {
    for (d, s) in dst.into_iter().zip(src.iter()) {
        *d = (*s).min(127);
    }
}

fn idx(k: &str) -> Option<usize> {
    k.parse::<usize>().ok().filter(|i| *i < 30)
}

fn fill_part(part: &mut ot_tools_io::types::Part, pin: &PartIn) {
    for (t, tr) in pin.tracks.iter().take(8).enumerate() {
        part.audio_track_machine_types[t] = tr.machine.min(4);
        let slot = &mut part.audio_track_machine_slots[t];
        // Flex slots 129..136 (ids 128..135) are the track recorder buffers R1..R8
        slot.flex_slot_id = tr.slot.min(135);
        slot.static_slot_id = if tr.slot > 127 { 0 } else { tr.slot };
        let r = &mut part.recorder_setup[t];
        let [inab, incd, rlen, trig, src3, xloop] = tr.rec_src;
        r.src.in_ab = inab;
        r.src.in_cd = incd;
        r.src.rlen = rlen.min(64);
        r.src.trig = trig.min(2);
        r.src.src3 = src3.min(10);
        r.src.xloop = xloop.min(1);
        let [fin, fout, ab, qrec, qpl, cd] = tr.rec_proc;
        r.proc.fin = fin;
        r.proc.fout = fout;
        r.proc.ab = ab;
        r.proc.qrec = qrec;
        r.proc.qpl = qpl;
        r.proc.cd = cd;

        let mp = &mut part.audio_track_machine_params[t];
        for (m, src) in [(&mut mp.flex_machine, &tr.flex), (&mut mp.static_machine, &tr.static_m)] {
            set6([&mut m.ptch, &mut m.strt, &mut m.len, &mut m.rate, &mut m.rtrg, &mut m.rtim], src);
        }
        let th = &mut mp.thru_machine;
        set6([&mut th.in_ab, &mut th.vol_ab, &mut th.unused_1, &mut th.in_cd, &mut th.vol_cd, &mut th.unused_2], &tr.thru);
        let pk = &mut mp.pickup_machine;
        set6([&mut pk.ptch, &mut pk.dir, &mut pk.len, &mut pk.unused_1, &mut pk.gain, &mut pk.op], &tr.pickup);

        let ms = &mut part.audio_track_machine_setup[t];
        for m in [&mut ms.flex_machine, &mut ms.static_machine] {
            m.slic = u8::from(tr.slice);
            m.len = tr.len_mode.min(2);
            m.xloop = tr.loop_setup.min(2);
            m.rate = tr.rate_setup.min(1);
            m.tstr = tr.tstr.min(3);
            m.tsns = tr.tsns.min(127);
        }
        ms.pickup_machine.tstr = tr.tstr.min(3);
        ms.pickup_machine.tsns = tr.tsns.min(127);

        part.audio_track_fx1[t] = tr.fx1;
        part.audio_track_fx2[t] = tr.fx2;
        let vals = &mut part.audio_track_params_values[t];
        let mut dummy = [0u8; 6];
        let [d0, d1, d2, d3, d4, d5] = &mut dummy;
        let mut refs = ParamRefs { machine: [d0, d1, d2, d3, d4, d5], lfo: &mut vals.lfo, amp: &mut vals.amp, fx1: &mut vals.fx1, fx2: &mut vals.fx2 };
        for (k, v) in tr.v.iter().take(24).enumerate() {
            refs.set(k + 6, *v);
        }

        let su = &mut part.audio_track_params_setup[t];
        let a = &mut su.amp;
        let [amp, sync, atck, afx1, afx2] = tr.amp_setup;
        a.amp = amp.min(1);
        a.sync = sync.min(1);
        a.atck = atck.min(1);
        a.fx1 = afx1.min(1);
        a.fx2 = afx2.min(1);
        let f1 = &mut su.fx1;
        set6([&mut f1.setting1, &mut f1.setting2, &mut f1.setting3, &mut f1.setting4, &mut f1.setting5, &mut f1.setting6], &tr.fx1_setup);
        let f2 = &mut su.fx2;
        set6([&mut f2.setting1, &mut f2.setting2, &mut f2.setting3, &mut f2.setting4, &mut f2.setting5, &mut f2.setting6], &tr.fx2_setup);
        let l1 = &mut su.lfo_setup_1;
        l1.lfo1_pmtr = tr.lfo_pmtr[0].min(29);
        l1.lfo2_pmtr = tr.lfo_pmtr[1].min(29);
        l1.lfo3_pmtr = tr.lfo_pmtr[2].min(29);
        l1.lfo1_wave = tr.lfo_wave[0];
        l1.lfo2_wave = tr.lfo_wave[1];
        l1.lfo3_wave = tr.lfo_wave[2];
        let l2 = &mut su.lfo_setup_2;
        l2.lfo1_mult = tr.lfo_mult[0];
        l2.lfo2_mult = tr.lfo_mult[1];
        l2.lfo3_mult = tr.lfo_mult[2];
        l2.lfo1_trig = tr.lfo_trig[0];
        l2.lfo2_trig = tr.lfo_trig[1];
        l2.lfo3_trig = tr.lfo_trig[2];

        part.audio_track_volumes[t].main = tr.level.min(127);
    }

    part.active_scenes.scene_a = pin.scene_a.min(15);
    part.active_scenes.scene_b = pin.scene_b.min(15);
    for (s, sc) in pin.scenes.iter().take(16).enumerate() {
        for (t, locks) in sc.tracks.iter().take(8).enumerate() {
            let sp = &mut part.scenes[s][t];
            let m = &mut sp.machine;
            let mut refs = ParamRefs {
                machine: [&mut m.param1, &mut m.param2, &mut m.param3, &mut m.param4, &mut m.param5, &mut m.param6],
                lfo: &mut sp.lfo, amp: &mut sp.amp, fx1: &mut sp.fx1, fx2: &mut sp.fx2,
            };
            for (k, v) in locks {
                if let Some(i) = idx(k) {
                    refs.set(i, *v);
                }
            }
        }
        for (k, v) in &sc.xlv {
            if let Ok(t) = k.parse::<usize>() {
                if t < 8 {
                    part.scene_xlvs[s].track_xlvs[t] = (*v).min(127);
                }
            }
        }
    }
}

fn fill_pattern(pat: &mut ot_tools_io::types::Pattern, pin: &PatternIn, tempo: u32, machines: &[u8; 8]) {
    pat.part_assignment = pin.part.min(3);
    let len = pin.length.clamp(2, 64);
    pat.scale.master_len = len;
    pat.scale.master_len_per_track = len;
    pat.scale.master_len_per_track_multiplier = 0;
    pat.scale.master_scale = pin.scale.min(6);
    pat.scale.master_scale_per_track = pin.scale.min(6);
    pat.scale.scale_mode = pin.scale_mode.min(1);
    pat.tempo_1 = (tempo >> 8) as u8;
    pat.tempo_2 = (tempo & 0xff) as u8;
    for (t, tin) in pin.tracks.iter().take(8).enumerate() {
        let tr = &mut pat.audio_track_trigs[t];
        tr.swing_amount = pin.swing.min(30);
        tr.scale_per_track_mode.per_track_len = tin.len.clamp(2, 64);
        tr.scale_per_track_mode.per_track_scale = tin.scale.min(6);
        let track_len = if pin.scale_mode == 1 { tin.len.clamp(2, 64) } else { len } as usize;
        for st in &tin.steps {
            let i = st.i as usize;
            if i >= 64 {
                continue;
            }
            let (byte, bit) = trig_mask_pos(i);
            if st.kind == "lock" {
                tr.trig_masks.plock[byte] |= bit;
            } else {
                tr.trig_masks.trigger[byte] |= bit;
            }
            if st.slide {
                tr.trig_masks.slide[byte] |= bit;
            }
            let (b1, b2) = encode_trig_extra(st.count, st.cond, st.micro);
            tr.trig_offsets_repeats_conditions[i].count = b1;
            tr.trig_offsets_repeats_conditions[i].condition = b2;
            // the Octatrack mirrors a micro-timed first trig onto the first trig of unused pages
            if i == 0 && st.micro != 0 {
                let (o1, o2) = encode_trig_extra(1, 0, st.micro);
                for p in [16usize, 32, 48] {
                    if p >= track_len {
                        let e = &mut tr.trig_offsets_repeats_conditions[p];
                        e.count = (e.count & 0b1110_0000) | o1;
                        e.condition = (e.condition & 0x7f) | o2;
                    }
                }
            }
            let pl = &mut tr.plocks[i];
            let m = &mut pl.machine;
            let mut refs = ParamRefs {
                machine: [&mut m.param1, &mut m.param2, &mut m.param3, &mut m.param4, &mut m.param5, &mut m.param6],
                lfo: &mut pl.lfo, amp: &mut pl.amp, fx1: &mut pl.fx1, fx2: &mut pl.fx2,
            };
            for (k, v) in &st.locks {
                if let Some(ix) = idx(k) {
                    refs.set(ix, *v);
                } else if k == "slot" {
                    if machines[t] == 0 {
                        pl.static_slot_id = (*v).min(127);
                    } else {
                        pl.flex_slot_id = (*v).min(135);
                    }
                }
            }
        }
    }
}

pub fn build(p: &ProjectIn) -> Result<Files, String> {
    let dir = sanitize(&p.name);
    let tempo = tempo_x24(p.bpm);
    let mut files: Files = Vec::new();

    // ---- project.work + markers.work + .ot files ----
    let mut project = ProjectFile::default();
    project.settings.tempo.tempo = tempo;
    project.settings.tempo.pattern_tempo_enabled = false;
    let mut markers = MarkersFile::default();

    for s in &p.slots {
        if !(1..=128).contains(&s.slot) {
            return Err(format!("slot {} out of range", s.slot));
        }
        let idx = (s.slot - 1) as usize;
        let loop_mode = match s.loop_mode {
            1 => LoopMode::Normal,
            2 => LoopMode::PingPong,
            _ => LoopMode::Off,
        };
        let stretch = match s.tstr {
            2 => TimeStretchMode::Normal,
            3 => TimeStretchMode::Beat,
            _ => TimeStretchMode::Off,
        };
        let quant = TrigQuantizationMode::try_from(u32::from(s.quant)).unwrap_or_default();
        let gain = s.gain.min(96);
        let s_bpm = s.bpm.unwrap_or(p.bpm);
        let s_tempo = tempo_x24(s_bpm);
        for kind in [SlotType::Flex, SlotType::Static] {
            let attrs = SlotAttributes::new(
                kind, s.slot, Some(PathBuf::from(&s.path)), Some(stretch), Some(loop_mode),
                Some(quant), Some(gain), Some(s_tempo as u16),
            )
            .map_err(err)?;
            match kind {
                SlotType::Flex => project.slots.flex_slots[idx] = Some(attrs),
                SlotType::Static => project.slots.static_slots[idx] = Some(attrs),
            }
        }
        let m = markers_for(s);
        markers.flex_slots[idx] = m;
        markers.static_slots[idx] = m;

        let trim_bars = bars_x100(m.trim_end - m.trim_offset, s_bpm);
        let loop_bars = bars_x100(m.trim_end - m.loop_point, s_bpm);
        let ot = SampleSettingsFile::new(m, Some(u16::from(gain)), Some(s_tempo), Some(trim_bars), Some(loop_bars), Some(stretch),
            Some(quant), Some(loop_mode))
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

    // ---- banks ----
    let blank_bank = BankFile::default().to_bytes().map_err(err)?;
    for b in 0..16u8 {
        let name = format!("{dir}/bank{:02}.work", b + 1);
        let Some(bin) = p.banks.iter().find(|x| x.index == b) else {
            files.push((name, blank_bank.clone()));
            continue;
        };
        let mut bank = BankFile::default();
        for (pi, pin) in bin.parts.iter().take(4).enumerate() {
            fill_part(&mut bank.parts_unsaved[pi], pin);
            fill_part(&mut bank.parts_saved[pi], pin);
        }
        for (pi, pat_in) in bin.patterns.iter().take(16).enumerate() {
            let mut machines = [1u8; 8];
            if let Some(part) = bin.parts.get(pat_in.part as usize) {
                for (t, tr) in part.tracks.iter().take(8).enumerate() {
                    machines[t] = tr.machine;
                }
            }
            fill_pattern(&mut bank.patterns[pi], pat_in, tempo, &machines);
        }
        files.push((name, bank.to_bytes().map_err(err)?));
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
        let p: super::ProjectIn = serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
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
