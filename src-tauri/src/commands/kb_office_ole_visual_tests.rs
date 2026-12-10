//! VIS-STORY180-01: acceptance tests on real native static-frame output.
//! Synthetic fixtures only. Production prepare/restore is called unchanged.
use super::*;
use std::io::Write;
fn visual_restore(mutation: u8) -> Result<(), String> { visual_restore_fixture(mutation,None) }
fn visual_restore_fixture(mutation: u8,native_override:Option<&str>) -> Result<(), String> {
    let root=std::path::PathBuf::from(std::env::var("CR142_VISUAL_ROOT").expect("optional native fixture root required"));
    let host=root.join("docs/tmp/cr142-ole-native/host.docx");
    let native=root.join(native_override.unwrap_or("docs/Test/evidence-cr142/ole180/visual-probe/roundtrip.docx"));
    let output=openxml_parts::EmbeddedTemp::new().unwrap();
    let plan=chart_links::prepare(&host,output.path(),"docx").unwrap();
    let mut offline=zip::ZipArchive::new(File::open(output.path()).unwrap()).unwrap();
    let mut document=String::new();offline.by_name("word/document.xml").unwrap().read_to_string(&mut document).unwrap();
    let at=document.find("NCOLE_").unwrap();let marker=document[at..].split('"').next().unwrap();
    let mut zip=zip::ZipArchive::new(File::open(native).unwrap()).unwrap();
    let mut draft=openxml_parts::EmbeddedTemp::new().unwrap();
    {
        let mut writer=zip::ZipWriter::new(draft.file());
        for i in 0..zip.len(){
            let mut f=zip.by_index(i).unwrap();let name=f.name().to_string();let mut b=Vec::new();f.read_to_end(&mut b).unwrap();
            if name=="word/document.xml" {
                let text=String::from_utf8(b).unwrap();let at=text.find("NCOLE_").unwrap();let old=text[at..].split('"').next().unwrap();let mut text=text.replace(old,marker);
                match mutation {
                    1=>{let at=text.find("<mc:Fallback>").unwrap();text.replace_range(at.., &text[at..].replace("暂不支持预览","Changed fallback label"));},
                    2=>text=text.replace("http://schemas.openxmlformats.org/markup-compatibility/2006","urn:unknown:markup"),
                    3=>text=text.replace("</mc:Choice>","<w:hyperlink r:id=\"external-test\"><w:r><w:t>external inert marker</w:t></w:r></w:hyperlink></mc:Choice>"),
                    4=>text=text.replace("NCOLE_","REMOVED_"),
                    5=>{let start=text.find("<w:bookmarkStart").unwrap();let end=text[start..].find("/>").unwrap()+start+2;let copy=text[start..end].to_string();text.insert_str(end,&copy);},
                    6=>{let at=text.find("<mc:Fallback>").unwrap();text.replace_range(at.., &text[at..].replace("原件中的对象已保留","Changed fallback detail"));},
                    7=>{let at=text.find("<mc:Fallback>").unwrap();let tail=text[at..].replace("width:420.00pt;height:62.00pt;","width:1pt;height:1pt;position:absolute;margin-left:999pt;").replace("</v:shape>","<a:ext cx=\"5334000\" cy=\"787400\"/></v:shape>");text.replace_range(at..,&tail);},
                    _=>{}
                }
                b=text.into_bytes();
            }
            writer.start_file(name,zip::write::SimpleFileOptions::default()).unwrap();writer.write_all(&b).unwrap();
        }
        writer.finish().unwrap();
    }
    let before=std::fs::read(draft.path()).unwrap();let restored=openxml_parts::EmbeddedTemp::new().unwrap();
    let result=chart_links::restore(&plan,draft.path(),restored.path(),"docx");
    assert_eq!(std::fs::read(draft.path()).unwrap(),before,"failure input must remain intact");result
}
#[test]
#[ignore = "optional actual signed-save synthetic fixture; runtime path only"]
fn cr142_visual_actual_signed_save_static_normalization_restores(){visual_restore_fixture(0,Some("docs/Test/evidence-cr142/ole180/desktop/run-2026-12-07T20-10-36-233Z/failed-output-b988e97c-f88d-4e9b-a169-af622505425a.docx")).unwrap();}
#[test]
#[ignore = "optional synthetic native-output fixture; run via visual harness with CR142_VISUAL_ROOT"]
fn cr142_visual_unrelated_extent_cannot_mask_changed_vml_shape(){assert!(visual_restore(7).is_err(),"unrelated ext cannot substitute true VML style dimensions");}
#[test]
#[ignore = "optional synthetic native-output fixture; run via visual harness with CR142_VISUAL_ROOT"]
fn cr142_visual_roundtrip_static_frame_requires_strict_equivalent_branches(){visual_restore(0).unwrap();}
#[test]
#[ignore = "optional synthetic native-output fixture; run via visual harness with CR142_VISUAL_ROOT"]
fn cr142_visual_changed_fallback_label_rejects(){assert!(visual_restore(1).is_err());}
#[test]
#[ignore = "optional synthetic native-output fixture; run via visual harness with CR142_VISUAL_ROOT"]
fn cr142_visual_forged_namespace_rejects(){assert!(visual_restore(2).is_err());}
#[test]
#[ignore = "optional synthetic native-output fixture; run via visual harness with CR142_VISUAL_ROOT"]
fn cr142_visual_choice_reference_rejects(){assert!(visual_restore(3).is_err());}
#[test]
#[ignore = "optional synthetic native-output fixture; run via visual harness with CR142_VISUAL_ROOT"]
fn cr142_visual_missing_identity_rejects(){assert!(visual_restore(4).is_err());}
#[test]
#[ignore = "optional synthetic native-output fixture; run via visual harness with CR142_VISUAL_ROOT"]
fn cr142_visual_duplicate_identity_rejects(){assert!(visual_restore(5).is_err());}
#[test]
#[ignore = "optional synthetic native-output fixture; run via visual harness with CR142_VISUAL_ROOT"]
fn cr142_visual_changed_fallback_detail_rejects(){assert!(visual_restore(6).is_err());}
