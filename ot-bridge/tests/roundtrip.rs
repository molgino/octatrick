// SPDX-License-Identifier: GPL-3.0-or-later
use ot_bridge::*;
use ot_tools_io::{BankFile, CheckFileIntegrity, MarkersFile, OctatrackFileIO, ProjectFile, SampleSettingsFile};
use std::collections::HashMap;

fn track(machine: u8, slot: u8) -> TrackIn {
    let mut v = vec![32, 32, 32, 0, 0, 0, 0, 127, 127, 64, 64, 127, 0, 127, 0, 64, 0, 64, 47, 0, 127, 0, 127, 0];
    if slot == 1 { v[19 - 6] = 70; } // FX1 WDTH
    TrackIn {
        machine, slot, slice: slot == 1, len_mode: 0,
        flex: [64, 0, 0, 127, 0, 79], static_m: [64, 0, 0, 127, 0, 79], thru: [0, 64, 0, 0, 64, 0], pickup: [64, 2, 1, 127, 64, 1],
        v, fx1: if slot == 2 { 28 } else { 4 }, fx2: if slot == 3 { 22 } else { 8 },
        fx1_setup: [0, 0, 1, 0, 3, 0], fx2_setup: [0, 1, 127, 1, 0, 0],
        lfo_pmtr: [19, 0, 24], lfo_wave: [1, 0, 6], lfo_mult: [2, 0, 0], lfo_trig: [1, 0, 0], level: 108,
        loop_setup: if slot == 2 { 2 } else { 1 }, rate_setup: u8::from(slot == 2), tstr: if slot == 2 { 3 } else { 1 }, tsns: 64,
        amp_setup: if slot == 2 { [0, 0, 1, 1, 0] } else { [1, 1, 0, 0, 0] },
        rec_src: if slot == 2 { [0, 0, 16, 2, 9, 0] } else { [1, 1, 64, 0, 0, 1] },
        rec_proc: if slot == 2 { [2, 4, 0, 0, 255, 0] } else { [0, 0, 0, 255, 255, 0] },
    }
}

fn locks(pairs: &[(&str, u8)]) -> HashMap<String, u8> {
    pairs.iter().map(|(k, v)| (k.to_string(), *v)).collect()
}

fn step(i: u8, kind: &str, cond: u8, l: &[(&str, u8)], micro: i8, count: u8, slide: bool) -> StepIn {
    StepIn { i, kind: kind.into(), cond, locks: locks(l), micro, count, slide }
}

fn demo() -> ProjectIn {
    let mut scene = SceneIn { tracks: vec![HashMap::new(); 8], xlv: HashMap::new() };
    scene.tracks[0] = locks(&[("19", 40), ("29", 100)]);
    scene.xlv.insert("2".into(), 90);
    let mut scenes: Vec<SceneIn> = (0..16).map(|_| SceneIn::default()).collect();
    scenes[8] = scene;
    ProjectIn {
        name: "My Song!".into(),
        bpm: 128.0,
        slots: vec![
            SlotIn { slot: 1, path: "../AUDIO/MY_SONG_/kick.wav".into(), frames: 22050, slices: vec![], trim: None, loop_pt: None,
                loop_mode: 0, tstr: 0, quant: 255, gain: 48, bpm: None },
            SlotIn { slot: 2, path: "../AUDIO/MY_SONG_/chain.wav".into(), frames: 44100,
                slices: vec![vec![0, 11025], vec![11025, 22050, 15000], vec![22050, 44100], vec![500, 400]],
                trim: Some([100, 40000]), loop_pt: Some(20000), loop_mode: 2, tstr: 3, quant: 8, gain: 60, bpm: Some(95.5) },
        ],
        banks: vec![BankIn {
            index: 2, // bank C
            parts: vec![
                PartIn { tracks: (0..8).map(|t| track(if t == 4 { 2 } else if t == 5 { 3 } else if t == 6 { 0 } else { 1 }, t)).collect(), scenes, scene_a: 0, scene_b: 8 },
                PartIn { tracks: (0..8).map(|t| track(1, if t == 7 { 130 } else { t })).collect(), scenes: vec![], scene_a: 0, scene_b: 8 },
            ],
            patterns: vec![
                PatternIn { length: 32, part: 0, scale_mode: 0, scale: 2, swing: 12, tracks: vec![
                    PatternTrackIn { len: 16, scale: 2, steps: vec![
                        step(0, "trig", 0, &[], -23, 1, false),
                        step(4, "trig", 19, &[("0", 76), ("slot", 1), ("19", 30), ("9", 100)], 6, 3, true),
                        step(9, "lock", 0, &[("0", 76)], 0, 1, false),
                        step(20, "trig", 64, &[], 0, 8, false),
                    ]},
                    PatternTrackIn { len: 16, scale: 2, steps: vec![] },
                ]},
                PatternIn { length: 48, part: 1, scale_mode: 1, scale: 4, swing: 0, tracks: (0..8).map(|t| PatternTrackIn { len: 12 + t, scale: 3, steps: vec![] }).collect() },
            ],
        }],
    }
}

#[test]
fn micro_timing_matches_device_examples() {
    // (offset/384, count, cond) -> bytes observed on a device (see ot-tools-io docs)
    assert_eq!(encode_trig_extra(1, 0, -23), (20, 128));
    assert_eq!(encode_trig_extra(1, 0, -12), (26, 0));
    assert_eq!(encode_trig_extra(1, 0, -6), (29, 0));
    assert_eq!(encode_trig_extra(1, 0, -3), (30, 128));
    assert_eq!(encode_trig_extra(1, 0, 3), (1, 128));
    assert_eq!(encode_trig_extra(1, 0, 6), (3, 0));
    assert_eq!(encode_trig_extra(1, 0, 12), (6, 0));
    assert_eq!(encode_trig_extra(1, 0, 23), (11, 128));
    assert_eq!(encode_trig_extra(2, 1, -23), (52, 129));
    assert_eq!(encode_trig_extra(3, 2, 12), (70, 2));
    assert_eq!(encode_trig_extra(8, 64, 0), (224, 64));
}

#[test]
fn files_parse_back_and_checksums_are_valid() {
    let files = build(&demo()).unwrap();
    let get = |p: &str| files.iter().find(|(n, _)| n == p).unwrap_or_else(|| panic!("missing {p}")).1.clone();

    let proj = ProjectFile::from_bytes(&get("MY_SONG_/project.work")).unwrap();
    assert_eq!(proj.settings.tempo.tempo, 128 * 24);
    assert!(proj.slots.flex_slots[1].is_some() && proj.slots.static_slots[1].is_some());

    let mk = MarkersFile::from_bytes(&get("MY_SONG_/markers.work")).unwrap();
    assert!(mk.check_integrity().unwrap());
    assert_eq!(mk.flex_slots[1].slice_count, 3);
    assert_eq!(mk.static_slots[1].slice_count, 3);

    // audio editor data: trim, loop point, slices (invalid one dropped), slice loop point
    let m = &mk.flex_slots[1];
    assert_eq!((m.trim_offset, m.trim_end, m.loop_point), (100, 40000, 20000));
    assert_eq!(m.slices[1].loop_start, 15000);
    assert_eq!(m.slices[0].loop_start, 0xFFFF_FFFF);
    assert_eq!(mk.flex_slots[0].trim_end, 22050);

    let ot = SampleSettingsFile::from_bytes(&get("AUDIO/MY_SONG_/chain.ot")).unwrap();
    assert!(ot.check_integrity().unwrap());
    assert_eq!((ot.trim_start, ot.trim_end, ot.loop_start), (100, 40000, 20000));
    assert_eq!((ot.loop_mode, ot.stretch, ot.quantization, ot.gain, ot.tempo), (2, 3, 8, 60, (95.5f32 * 24.0).round() as u32));
    assert_eq!(ot.slices_len, 3);
    let attrs = proj.slots.flex_slots[1].as_ref().unwrap();
    assert_eq!((attrs.gain, attrs.bpm), (60, (95.5f32 * 24.0).round() as u16));
    let kick = SampleSettingsFile::from_bytes(&get("AUDIO/MY_SONG_/kick.ot")).unwrap();
    assert_eq!((kick.loop_mode, kick.stretch, kick.quantization, kick.gain, kick.tempo), (0, 0, 255, 48, 128 * 24));

    // bank C written, others blank
    let blank = BankFile::default().to_bytes().unwrap();
    assert_eq!(get("MY_SONG_/bank01.work"), blank);
    let bank = BankFile::from_bytes(&get("MY_SONG_/bank03.work")).unwrap();
    assert!(bank.check_integrity().unwrap());

    // part 1
    let part = &bank.parts_unsaved[0];
    assert_eq!(part.audio_track_machine_types.iter().copied().collect::<Vec<_>>(), vec![1, 1, 1, 1, 2, 3, 0, 1]);
    assert_eq!(part.audio_track_fx1[2], 28);
    assert_eq!(part.audio_track_fx2[3], 22);
    assert_eq!(part.audio_track_params_values[1].fx1.param_2, 70);
    assert_eq!(part.audio_track_params_setup[0].lfo_setup_1.lfo1_pmtr, 19);
    assert_eq!(part.audio_track_params_setup[0].lfo_setup_1.lfo3_wave, 6);
    assert_eq!(part.audio_track_params_setup[0].lfo_setup_2.lfo1_mult, 2);
    assert_eq!(part.audio_track_machine_setup[1].flex_machine.slic, 1);
    // SRC / AMP setup pages (track 2 uses slot 2 in the fixture? check by fixture index below)
    let fs = part.audio_track_machine_setup.iter().map(|m| (m.flex_machine.xloop, m.flex_machine.rate, m.flex_machine.tstr)).collect::<Vec<_>>();
    assert!(fs.contains(&(2, 1, 3)), "{fs:?}");
    assert!(fs.contains(&(1, 0, 1)));
    let amps = part.audio_track_params_setup.iter().map(|s| (s.amp.amp, s.amp.sync, s.amp.atck, s.amp.fx1)).collect::<Vec<_>>();
    assert!(amps.contains(&(0, 0, 1, 1)) && amps.contains(&(1, 1, 0, 0)), "{amps:?}");
    // recorder setup (track 3 uses slot 2 in the fixture)
    let r = &part.recorder_setup[2];
    assert_eq!((r.src.in_ab, r.src.in_cd, r.src.rlen, r.src.trig, r.src.src3, r.src.xloop), (0, 0, 16, 2, 9, 0));
    assert_eq!((r.proc.fin, r.proc.fout, r.proc.qrec, r.proc.qpl), (2, 4, 0, 255));
    let r0 = &part.recorder_setup[0];
    assert_eq!((r0.src.in_ab, r0.src.rlen, r0.src.xloop, r0.proc.qrec), (1, 64, 1, 255));
    // part 2, track 8 plays recorder buffer R3 (flex slot id 130); static falls back to slot 1
    let p2 = &bank.parts_unsaved[1];
    assert_eq!((p2.audio_track_machine_slots[7].flex_slot_id, p2.audio_track_machine_slots[7].static_slot_id), (130, 0));
    assert_eq!(part.scenes[8][0].fx1.param_2, 40);
    assert_eq!(part.scenes[8][0].fx2.param_6, 100);
    assert_eq!(part.scenes[8][0].amp.vol, 255);
    assert_eq!(part.scene_xlvs[8].track_xlvs[2], 90);
    assert_eq!(part.active_scenes.scene_b, 8);
    assert_eq!(bank.parts_saved[0].audio_track_fx1[2], 28);

    // pattern A01 of bank C
    let pat = &bank.patterns[0];
    assert_eq!(pat.scale.master_len, 32);
    let tr = &pat.audio_track_trigs[0];
    assert_eq!(tr.swing_amount, 12);
    assert_eq!(tr.trig_masks.trigger[7], 0b0001_0001);
    assert_eq!(tr.trig_masks.slide[7], 0b0001_0000);
    assert_eq!(tr.trig_masks.plock[6], 0b0000_0010);
    let e = &tr.trig_offsets_repeats_conditions;
    assert_eq!((e[4].count, e[4].condition), (2 * 32 + 3, 19));
    assert_eq!((e[0].count, e[0].condition), (20, 128));
    assert_eq!((e[48].count, e[48].condition), (20, 128)); // first-trig offset mirrored on unused page 4
    assert_eq!((e[16].count, e[16].condition), (0, 0));    // page 2 is in use (length 32)
    assert_eq!((e[20].count, e[20].condition), (224, 64));
    assert_eq!(tr.plocks[4].machine.param1, 76);
    assert_eq!(tr.plocks[4].fx1.param_2, 30);
    assert_eq!(tr.plocks[4].lfo.dep1, 100);
    assert_eq!(tr.plocks[4].flex_slot_id, 1);
    assert_eq!(tr.plocks[4].amp.vol, 255);

    // pattern A02: per-track mode on part 2
    let p2 = &bank.patterns[1];
    assert_eq!((p2.part_assignment, p2.scale.scale_mode, p2.scale.master_scale), (1, 1, 4));
    assert_eq!(p2.audio_track_trigs[3].scale_per_track_mode.per_track_len, 15);
    assert_eq!(p2.audio_track_trigs[3].scale_per_track_mode.per_track_scale, 3);
    assert_eq!(files.iter().filter(|(n, _)| n.contains("/bank")).count(), 16);
}

#[test]
fn trig_mask_layout() {
    assert_eq!(trig_mask_pos(0), (7, 1));
    assert_eq!(trig_mask_pos(8), (6, 1));
    assert_eq!(trig_mask_pos(16), (4, 1));
    assert_eq!(trig_mask_pos(24), (5, 1));
    assert_eq!(trig_mask_pos(48), (0, 1));
    assert_eq!(trig_mask_pos(63), (1, 128));
}

/// Default files written by the library must equal a blank project saved by a real Octatrack.
#[test]
fn defaults_match_device_blank_project() {
    let dir = std::env::var("OT_BLANK_PROJECT").unwrap_or_default();
    if dir.is_empty() { eprintln!("OT_BLANK_PROJECT not set, skipping"); return; }
    let dev = std::fs::read(format!("{dir}/bank01.work")).unwrap();
    assert_eq!(BankFile::default().to_bytes().unwrap(), dev, "bank differs");
    let dev = std::fs::read(format!("{dir}/markers.work")).unwrap();
    assert_eq!(MarkersFile::default().to_bytes().unwrap(), dev, "markers differ");
}
