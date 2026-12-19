// SPDX-License-Identifier: GPL-3.0-or-later
use ot_bridge::*;
use ot_tools_io::{BankFile, CheckFileIntegrity, MarkersFile, OctatrackFileIO, ProjectFile, SampleSettingsFile};
use std::collections::HashMap;

fn demo() -> ProjectIn {
    let mut locks = HashMap::new();
    locks.insert("ptch".to_string(), 76u8);
    locks.insert("slot".to_string(), 1u8);
    ProjectIn {
        name: "My Song!".into(),
        bpm: 128.0,
        slots: vec![
            SlotIn { slot: 1, path: "../AUDIO/MY_SONG_/kick.wav".into(), frames: 22050, slices: vec![], looped: false },
            SlotIn { slot: 2, path: "../AUDIO/MY_SONG_/chain.wav".into(), frames: 44100, slices: vec![[0, 11025], [11025, 22050], [22050, 44100]], looped: false },
        ],
        tracks: (0..8).map(|t| TrackIn { slot: t, slice_mode: t == 1, ptch: 64, strt: 0, vol: 64, bal: 64, atk: 0, hold: 127, rel: 127, hp: 0, lp: 127, reso: 0, level: 108 }).collect(),
        patterns: vec![PatternIn {
            length: 32,
            tracks: vec![PatternTrackIn { steps: vec![
                StepIn { i: 0, kind: "trig".into(), cond: 0, locks: HashMap::new() },
                StepIn { i: 4, kind: "trig".into(), cond: 19, locks: locks.clone() },
                StepIn { i: 9, kind: "lock".into(), cond: 0, locks: locks.clone() },
                StepIn { i: 20, kind: "trig".into(), cond: 0, locks: HashMap::new() },
            ]}],
        }],
    }
}

#[test]
fn files_parse_back_and_checksums_are_valid() {
    let files = build(&demo()).unwrap();
    let get = |p: &str| files.iter().find(|(n, _)| n == p).unwrap_or_else(|| panic!("missing {p}")).1.clone();

    // project file
    let proj = ProjectFile::from_bytes(&get("MY_SONG_/project.work")).unwrap();
    assert_eq!(proj.settings.tempo.tempo, 128 * 24);
    let s2 = proj.slots.flex_slots[1].as_ref().unwrap();
    assert_eq!(s2.path.as_ref().unwrap().to_str().unwrap(), "../AUDIO/MY_SONG_/chain.wav");

    // markers
    let mk = MarkersFile::from_bytes(&get("MY_SONG_/markers.work")).unwrap();
    assert!(mk.check_integrity().unwrap());
    assert_eq!(mk.flex_slots[1].slice_count, 3);
    assert_eq!(mk.flex_slots[1].trim_end, 44100);

    // .ot
    let ot = SampleSettingsFile::from_bytes(&get("AUDIO/MY_SONG_/chain.ot")).unwrap();
    assert!(ot.check_integrity().unwrap());
    assert_eq!(ot.slices_len, 3);
    assert_eq!(get("AUDIO/MY_SONG_/chain.ot").len(), 832);

    // bank
    let bank = BankFile::from_bytes(&get("MY_SONG_/bank01.work")).unwrap();
    assert!(bank.check_integrity().unwrap());
    let pat = &bank.patterns[0];
    assert_eq!(pat.scale.master_len, 32);
    let tr = &pat.audio_track_trigs[0];
    // step 1 -> byte 7 bit0; step 5 -> byte 7 bit4; step 21 -> page2 1st half (byte 4) bit 4
    assert_eq!(tr.trig_masks.trigger[7], 0b0001_0001);
    assert_eq!(tr.trig_masks.trigger[4], 0b0001_0000);
    // step 10 lock trig -> page1 2nd half (byte 6) bit 1
    assert_eq!(tr.trig_masks.plock[6], 0b0000_0010);
    assert_eq!(tr.trig_offsets_repeats_conditions[4].condition, 19);
    assert_eq!(tr.plocks[4].machine.param1, 76);
    assert_eq!(tr.plocks[4].flex_slot_id, 1);
    assert_eq!(tr.plocks[0].machine.param1, 255);
    assert_eq!(bank.parts_unsaved[0].audio_track_machine_types[0], 1);
    assert_eq!(bank.parts_unsaved[0].audio_track_machine_setup[1].flex_machine.slic, 1);
    assert_eq!(files.iter().filter(|(n, _)| n.contains("bank")).count(), 16);
    assert_eq!(files.iter().filter(|(n, _)| n.contains("/arr")).count(), 8);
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
