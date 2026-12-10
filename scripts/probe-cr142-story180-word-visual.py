"""STORY180 VIS isolated Word static VML probe. No production source or live runtime writes."""
from pathlib import Path
import zipfile,hashlib,json,subprocess,uuid
from lxml import etree as E
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'docs/tmp/cr142-ole-visual-probe';OUT.mkdir(parents=True,exist_ok=True)
SOURCE=ROOT/'docs/tmp/cr142-ole-native/offline.docx';TOOL=OUT/'runtime/server/FileConverter/bin/x2t.exe'
W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';V='urn:schemas-microsoft-com:vml';O='urn:schemas-microsoft-com:office:office'
LABEL='嵌入式对象 · 暂不支持预览';DETAIL='原件中的对象已保留；可下载原件后用本机 Office 打开。'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
original=sha(SOURCE)
with zipfile.ZipFile(SOURCE) as z:parts={n:z.read(n) for n in z.namelist()}
xml=E.fromstring(parts['word/document.xml']);runs=xml.xpath('//w:r[w:t[text()=$label]]',namespaces={'w':W},label=LABEL);assert len(runs)==1
run=runs[0]
new=E.fromstring(f'''<w:r xmlns:w="{W}" xmlns:v="{V}" xmlns:o="{O}"><w:pict><v:roundrect id="NestCraftStaticOleVisualProbe" style="width:420pt;height:62pt" arcsize="10%" fillcolor="#F7F8FA" strokecolor="#A8B1BD" strokeweight="0.75pt"><v:stroke dashstyle="dash"/><v:textbox inset="12pt,8pt,12pt,8pt"><w:txbxContent><w:p><w:pPr><w:spacing w:after="30"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Segoe UI Symbol" w:eastAsia="Microsoft YaHei"/><w:color w:val="3D4653"/><w:sz w:val="25"/></w:rPr><w:t>▣  {LABEL}</w:t></w:r></w:p><w:p><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:eastAsia="Microsoft YaHei"/><w:color w:val="6B7480"/><w:sz w:val="22"/></w:rPr><w:t>{DETAIL}</w:t></w:r></w:p></w:txbxContent></v:textbox></v:roundrect></w:pict></w:r>''')
new.attrib.clear()
shape=new.find('.//{'+V+'}roundrect');shape.set('arcsize','1%')
box=new.find('.//{'+W+'}txbxContent')
for child in list(box):box.remove(child)
box.append(E.fromstring(f'''<w:tbl xmlns:w="{W}"><w:tblPr><w:tblW w:w="7800" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="650"/><w:gridCol w:w="7150"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="650" w:type="dxa"/><w:vAlign w:val="center"/><w:shd w:fill="EEF0F4"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Segoe UI Symbol"/><w:sz w:val="34"/><w:color w:val="3D4653"/></w:rPr><w:t>▣</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:tcW w:w="7150" w:type="dxa"/></w:tcPr><w:p><w:r><w:rPr><w:rFonts w:eastAsia="Microsoft YaHei"/><w:b/><w:sz w:val="25"/><w:color w:val="3D4653"/></w:rPr><w:t>{LABEL}</w:t></w:r></w:p><w:p><w:r><w:rPr><w:rFonts w:eastAsia="Microsoft YaHei"/><w:sz w:val="22"/><w:color w:val="6B7480"/></w:rPr><w:t>{DETAIL}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'''))
box.append(E.fromstring(f'<w:p xmlns:w="{W}"/>'))
for paragraph in box.findall('.//{'+W+'}p'):
 pp=paragraph.find('{'+W+'}pPr')
 if pp is None:pp=E.Element('{'+W+'}pPr');paragraph.insert(0,pp)
 E.SubElement(pp,'{'+W+'}spacing',{'{'+W+'}before':'0','{'+W+'}after':'0','{'+W+'}line':'240','{'+W+'}lineRule':'auto'})
for size in box.findall('.//{'+W+'}sz'):
 if size.get('{'+W+'}val')=='25':size.set('{'+W+'}val','19')
 if size.get('{'+W+'}val')=='22':size.set('{'+W+'}val','16')
WP='http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';A='http://schemas.openxmlformats.org/drawingml/2006/main';WPS='http://schemas.microsoft.com/office/word/2010/wordprocessingShape'
drawing=E.fromstring(f'''<w:r xmlns:w="{W}" xmlns:wp="{WP}" xmlns:a="{A}" xmlns:wps="{WPS}"><w:drawing><wp:inline><wp:extent cx="5334000" cy="787400"/><wp:docPr id="1000000" name="Static inert object placeholder"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="{WPS}"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="5334000" cy="787400"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 7258"/></a:avLst></a:prstGeom><a:solidFill><a:srgbClr val="F7F8FA"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="A8B1BD"/></a:solidFill><a:prstDash val="dash"/></a:ln></wps:spPr><wps:txbx/><wps:bodyPr lIns="152400" tIns="101600" rIns="152400" bIns="101600" anchor="ctr"/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>''')
drawing.find('.//{'+WPS+'}txbx').append(box);new=drawing
run.getparent().replace(run,new);parts['word/document.xml']=E.tostring(xml,xml_declaration=True,encoding='UTF-8',standalone=True)
probe=OUT/'word-static-frame.docx'
with zipfile.ZipFile(probe,'w',zipfile.ZIP_DEFLATED) as z:
 for n,b in parts.items():z.writestr(n,b)
report={'source':str(SOURCE),'sourceSha256':original,'probeSha256':sha(probe),'tool':str(TOOL),'toolSha256':sha(TOOL),'note':'Static VML proof only; no production guard/restore bypass; no live runtime mutation','conversions':[]}
def convert(source,dest,fmt,label):
 temp=OUT/('temp-'+uuid.uuid4().hex);temp.mkdir();params=OUT/(label+'.xml');esc=lambda p:str(p).replace('&','&amp;').replace('<','&lt;')
 params.write_text(f'<TaskQueueDataConvert><m_sFileFrom>{esc(source)}</m_sFileFrom><m_sFileTo>{esc(dest)}</m_sFileTo><m_nFormatTo>{fmt}</m_nFormatTo><m_sFontDir>{esc(OUT/"runtime/fonts")}</m_sFontDir><m_sAllFontsPath>{esc(TOOL.parent/"AllFonts.js")}</m_sAllFontsPath><m_sTempDir>{esc(temp)}</m_sTempDir><m_bDontSaveAdditional>true</m_bDontSaveAdditional></TaskQueueDataConvert>',encoding='utf-8')
 r=subprocess.run([str(TOOL),str(params)],cwd=OUT,capture_output=True,timeout=90);(OUT/(label+'.log')).write_bytes(r.stdout+r.stderr);report['conversions'].append({'label':label,'exitCode':r.returncode,'bytes':dest.stat().st_size if dest.exists() else 0,'sha256':sha(dest) if dest.exists() else None});assert r.returncode==0 and dest.is_file()
convert(probe,OUT/'word-static-frame.pdf',513,'pdf')
convert(probe,OUT/'Editor.bin',8193,'open')
convert(OUT/'Editor.bin',OUT/'roundtrip.docx',65,'save')
with zipfile.ZipFile(OUT/'roundtrip.docx') as z:
 rx=E.fromstring(z.read('word/document.xml'));ns={'w':W};bookmarks=rx.xpath('//w:bookmarkStart[starts-with(@w:name,"NCOLE_")]',namespaces=ns)
 original_marker=xml.xpath('//w:bookmarkStart[starts-with(@w:name,"NCOLE_")]/@w:name',namespaces=ns)[0]
 report['roundtrip']={'sameUniqueBookmark':len(bookmarks)==1 and bookmarks[0].get('{'+W+'}name')==original_marker,'labelPresent':LABEL in ''.join(rx.itertext()),'detailPresent':DETAIL in ''.join(rx.itertext()),'oleParts':[n for n in z.namelist() if '/embeddings/' in n],'bookmarkText':[]}
 if len(bookmarks)==1:
  start=bookmarks[0];bid=start.get('{'+W+'}id');end=rx.xpath('//w:bookmarkEnd[@w:id=$bid]',namespaces=ns,bid=bid);report['roundtrip']['matchingEndCount']=len(end)
  if len(end)==1 and start.getparent()==end[0].getparent():
   siblings=list(start.getparent());report['roundtrip']['bookmarkText']=[''.join(n.itertext()) for n in siblings[siblings.index(start)+1:siblings.index(end[0])]]
report['sourceUnchanged']=sha(SOURCE)==original
(OUT/'probe-result.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8');print(json.dumps(report,ensure_ascii=True,indent=2))
