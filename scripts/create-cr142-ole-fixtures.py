"""Create public synthetic OOXML OLE hosts using bundled office libraries; no user documents."""
from pathlib import Path
from docx import Document
from pptx import Presentation
from pptx.util import Inches
from openpyxl import Workbook
from lxml import etree as E
import zipfile
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'docs/tmp/cr142-ole-native';OUT.mkdir(parents=True,exist_ok=True)
W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';P='http://schemas.openxmlformats.org/presentationml/2006/main';A='http://schemas.openxmlformats.org/drawingml/2006/main';X='http://schemas.openxmlformats.org/spreadsheetml/2006/main';R='http://schemas.openxmlformats.org/officeDocument/2006/relationships';PK='http://schemas.openxmlformats.org/package/2006/relationships';CT='http://schemas.openxmlformats.org/package/2006/content-types'
doc=Document();doc.add_heading('STORY180 合成验证',0);doc.add_paragraph('正文 before：原件对象不能阻断阅读。');p=doc.add_paragraph();p.add_run('对象位置：');p.add_run()._r.append(E.fromstring(f'<w:object xmlns:w="{W}" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="{R}"><o:OLEObject Type="Embed" ProgID="Excel.Sheet.8" r:id="ole1"/></w:object>'));doc.add_paragraph('正文 after：表格与图片应保留。');table=doc.add_table(rows=2,cols=2);table.cell(0,0).text='合成';table.cell(1,1).text='42';doc.save(OUT/'base.docx')
pres=Presentation();slide=pres.slides.add_slide(pres.slide_layouts[6]);slide.shapes.add_textbox(Inches(.5),Inches(.5),Inches(8),Inches(1)).text='STORY180 合成幻灯片 before';slide.shapes._spTree.append(E.fromstring(f'<p:graphicFrame xmlns:p="{P}" xmlns:a="{A}" xmlns:r="{R}"><p:nvGraphicFramePr><p:cNvPr id="20" name="Object"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="700000" y="2000000"/><a:ext cx="7000000" cy="1500000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj r:id="ole1" progId="Excel.Sheet.8"><p:embed/></p:oleObj></a:graphicData></a:graphic></p:graphicFrame>'));pres.save(OUT/'base.pptx')
book=Workbook();sheet=book.active;sheet['A1']='STORY180 before';sheet['A2']=42;sheet.column_dimensions['B'].width=80;book.save(OUT/'base.xlsx')
for fmt,root,source,target in [('docx','word','word/document.xml','embeddings/oleObject1.bin'),('pptx','ppt','ppt/slides/slide1.xml','../embeddings/oleObject1.bin'),('xlsx','xl','xl/worksheets/sheet1.xml','../embeddings/oleObject1.bin')]:
    with zipfile.ZipFile(OUT/f'base.{fmt}') as z:parts={n:z.read(n) for n in z.namelist()}
    if fmt=='pptx':
        # python-pptx template bundles Windows printer settings; the OLE fixture has no print configuration.
        for n in list(parts):
            if '/printerSettings/' in n: del parts[n]
            elif n.endswith('.rels'):
                rx=E.fromstring(parts[n])
                for r in list(rx):
                    if (r.get('Type') or '').endswith('/printerSettings'):rx.remove(r)
                parts[n]=E.tostring(rx)
    if fmt=='xlsx':
        xml=E.fromstring(parts[source]);objects=E.SubElement(xml,f'{{{X}}}oleObjects');obj=E.SubElement(objects,f'{{{X}}}oleObject',{'progId':'Excel.Sheet.8','shapeId':'2',f'{{{R}}}id':'ole1'});pr=E.SubElement(obj,f'{{{X}}}objectPr');anchor=E.SubElement(pr,f'{{{X}}}anchor');
        for kind,col,row in [('from',1,3),('to',5,6)]:
            at=E.SubElement(anchor,f'{{{X}}}{kind}')
            for k,v in [('col',col),('colOff',0),('row',row),('rowOff',0)]:E.SubElement(at,f'{{{X}}}{k}').text=str(v)
        parts[source]=E.tostring(xml)
    parent,filename=source.rsplit('/',1);rels=f'{parent}/_rels/{filename}.rels';xml=E.fromstring(parts[rels]) if rels in parts else E.Element(f'{{{PK}}}Relationships',nsmap={None:PK});E.SubElement(xml,f'{{{PK}}}Relationship',Id='ole1',Type=R+'/oleObject',Target=target);parts[rels]=E.tostring(xml)
    xml=E.fromstring(parts['[Content_Types].xml']);E.SubElement(xml,f'{{{CT}}}Override',PartName=f'/{root}/embeddings/oleObject1.bin',ContentType='application/vnd.openxmlformats-officedocument.oleObject');parts['[Content_Types].xml']=E.tostring(xml)
    # Native Rust test adds the strictly parsed CFB; no fake binary fixture generated here.
    with zipfile.ZipFile(OUT/f'host.{fmt}','w',zipfile.ZIP_DEFLATED) as z:
        for n,b in parts.items():z.writestr(n,b)
print(OUT)
