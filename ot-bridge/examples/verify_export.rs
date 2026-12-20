// SPDX-License-Identifier: GPL-3.0-or-later
//! Parse an unzipped Octatrick export and print what the Octatrack will see.
//! Usage: cargo run --example verify_export -- <set-folder> <PROJECT>
use ot_tools_io::{BankFile, CheckFileIntegrity, MarkersFile, OctatrackFileIO, ProjectFile, SampleSettingsFile};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (set, name) = (&a[1], &a[2]);
    let pdir = format!("{set}/{name}");
    let proj = ProjectFile::from_bytes(&std::fs::read(format!("{pdir}/project.work")).unwrap()).unwrap();
    println!("tempo: {} BPM", proj.settings.tempo.tempo as f32 / 24.0);
    for s in proj.slots.flex_slots.iter().flatten() {
        let p = s.path.as_ref().unwrap().to_str().unwrap().to_string();
        let wav = format!("{pdir}/{p}");
        assert!(std::path::Path::new(&wav).exists(), "missing {wav}");
        println!("flex slot {:>3}: {p}", s.slot_id);
    }
    let mk = MarkersFile::from_bytes(&std::fs::read(format!("{pdir}/markers.work")).unwrap()).unwrap();
    println!("markers checksum ok: {}", mk.check_integrity().unwrap());
    for (i, m) in mk.flex_slots.iter().enumerate().filter(|(_, m)| m.trim_end > 0) {
        println!("  slot {:>3}: trim {}..{} loop {} slices {} {:?}", i + 1, m.trim_offset, m.trim_end, m.loop_point, m.slice_count,
            m.slices.iter().take(m.slice_count as usize).map(|s| (s.trim_start, s.trim_end)).collect::<Vec<_>>());
    }
    let blank = BankFile::default();
    for bn in 1..=16 {
        let bank = BankFile::from_bytes(&std::fs::read(format!("{pdir}/bank{bn:02}.work")).unwrap()).unwrap();
        assert!(bank.check_integrity().unwrap(), "bank {bn} checksum");
        if bank == blank { continue; }
        let letter = (b'A' + bn as u8 - 1) as char;
        println!("bank {letter}: checksum ok");
        for (pi, part) in bank.parts_unsaved.iter().enumerate() {
            println!("  part {}: machines {:?} fx1 {:?} fx2 {:?} slots {:?} scenes A{} B{}", pi + 1,
                part.audio_track_machine_types.iter().collect::<Vec<_>>(), part.audio_track_fx1.iter().collect::<Vec<_>>(),
                part.audio_track_fx2.iter().collect::<Vec<_>>(), part.audio_track_machine_slots.iter().map(|s| s.flex_slot_id).collect::<Vec<_>>(),
                part.active_scenes.scene_a + 1, part.active_scenes.scene_b + 1);
            if pi == 0 {
                println!("    src setup (loop,slic,len,rate,tstr,tsns): {:?}", part.audio_track_machine_setup.iter()
                    .map(|m| { let f = &m.flex_machine; (f.xloop, f.slic, f.len, f.rate, f.tstr, f.tsns) }).collect::<Vec<_>>());
                println!("    amp setup: {:?}", part.audio_track_params_setup.iter().map(|s| (s.amp.amp, s.amp.sync, s.amp.atck, s.amp.fx1, s.amp.fx2)).collect::<Vec<_>>());
                let f = &part.audio_track_params_setup[0].fx2;
                println!("    T1 fx2 setup: {:?}", (f.setting1, f.setting2, f.setting3, f.setting4, f.setting5, f.setting6));
                let rs = part.recorder_setup.iter().map(|r| (r.src.in_ab, r.src.rlen, r.src.trig, r.src.src3, r.src.xloop, r.proc.qrec, r.proc.fin)).collect::<Vec<_>>();
                println!("    rec setup (inab,rlen,trig,src3,loop,qrec,fin): {rs:?}");
            }
        }
        for (pi, pat) in bank.patterns.iter().enumerate() {
            let mut rows = vec![];
            for (t, tr) in pat.audio_track_trigs.iter().enumerate() {
                let len = if pat.scale.scale_mode == 1 { tr.scale_per_track_mode.per_track_len } else { pat.scale.master_len } as usize;
                let row: String = (0..len).map(|i| {
                    let page = i / 16; let half = (i % 16) / 8;
                    let byte = if page == 0 { 7 - half } else { (3 - page) * 2 + half };
                    let bit = 1u8 << (i % 8);
                    if tr.trig_masks.trigger[byte] & bit != 0 { 'X' } else if tr.trig_masks.plock[byte] & bit != 0 { 'L' } else { '-' }
                }).collect();
                if row.contains('X') || row.contains('L') { rows.push(format!("      T{} {row}", t + 1)); }
            }
            if !rows.is_empty() {
                println!("    pattern {letter}{:02} (len {}, part {}, swing {})", pi + 1, pat.scale.master_len, pat.part_assignment + 1, pat.audio_track_trigs[0].swing_amount + 50);
                rows.iter().for_each(|r| println!("{r}"));
            }
        }
    }
    for e in std::fs::read_dir(format!("{set}/AUDIO/{name}")).unwrap() {
        let p = e.unwrap().path();
        if p.extension().map(|x| x == "ot").unwrap_or(false) {
            let ot = SampleSettingsFile::from_bytes(&std::fs::read(&p).unwrap()).unwrap();
            assert!(ot.check_integrity().unwrap());
            println!("  {}: trim {}..{} loop {} mode {} tstr {} quant {} gain {} bpm {:.2} slices {}", p.file_name().unwrap().to_string_lossy(),
                ot.trim_start, ot.trim_end, ot.loop_start, ot.loop_mode, ot.stretch, ot.quantization, ot.gain, ot.tempo as f32 / 24.0, ot.slices_len);
        }
    }
    println!(".ot files: all checksums ok");
}
