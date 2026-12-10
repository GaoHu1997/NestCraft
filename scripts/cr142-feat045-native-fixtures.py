"""Create valid, isolated STORY-179 input assets. No user documents are read."""
from pathlib import Path
import hashlib,json,sys
from docx import Document
from pptx import Presentation
from pptx.util import Inches,Pt
from openpyxl import Workbook,load_workbook
out=Path(sys.argv[1] if len(sys.argv)>1 else 'docs/Test/cr142-feat045/native-fixtures').resolve();out.mkdir(parents=True,exist_ok=True)
texts={
 'markdown':'因此分阶段交付能够降低集中集成风险，并保留每个阶段的验证记录。',
 'docx':'原子知识是指能够独立引用且保留逐字证据的知识单元。',
 'pptx':'1. 收集当前文档中的逐字证据并校验来源版本。\n2. 整理独立断言并保留可以复核的卡片内容。',
 'xlsx':'数据卡片是指保留原始单元格来源并明确口径的记录。',
 'pdf':'A knowledge card refers to a self contained assertion with exact source evidence.'}
(out/'01-claim.md').write_text('# 原生主张夹具\n\n'+texts['markdown']+'\n',encoding='utf-8')
doc=Document();doc.add_paragraph(texts['docx']);doc.save(out/'02-concept.docx');assert texts['docx']in'\n'.join(p.text for p in Document(out/'02-concept.docx').paragraphs)
pres=Presentation();pres.slide_width=Inches(10);pres.slide_height=Inches(5.625);slide=pres.slides.add_slide(pres.slide_layouts[6]);box=slide.shapes.add_textbox(Inches(.6),Inches(.6),Inches(8.8),Inches(4.4));box.text_frame.text=texts['pptx'];box.text_frame.paragraphs[0].runs[0].font.size=Pt(20);pres.save(out/'03-method.pptx');assert texts['pptx']==Presentation(out/'03-method.pptx').slides[0].shapes[0].text
wb=Workbook();ws=wb.active;ws.title='原生证据';ws['A1']=texts['xlsx'];ws.column_dimensions['A'].width=70;wb.save(out/'04-spreadsheet.xlsx');assert load_workbook(out/'04-spreadsheet.xlsx').active['A1'].value==texts['xlsx']
# Standards-valid one-page PDF with text stream, built-in Type1 font and exact xref.
content=('BT /F1 12 Tf 48 760 Td ('+texts['pdf']+') Tj ET').encode('ascii')
objects=[b'<< /Type /Catalog /Pages 2 0 R >>',b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',b'<< /Length '+str(len(content)).encode()+b' >>\nstream\n'+content+b'\nendstream']
pdf=bytearray(b'%PDF-1.4\n');offsets=[0]
for i,obj in enumerate(objects,1):offsets.append(len(pdf));pdf.extend(str(i).encode()+b' 0 obj\n'+obj+b'\nendobj\n')
xref=len(pdf);pdf.extend(b'xref\n0 6\n0000000000 65535 f \n');pdf.extend(b''.join(f'{offset:010d} 00000 n \n'.encode()for offset in offsets[1:]));pdf.extend(b'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+str(xref).encode()+b'\n%%EOF\n');(out/'05-text.pdf').write_bytes(pdf)
# Six rule types in separate original Markdown documents for like-data visual review.
six={
 '11-method.md':'# 交付方法\n\n1. 先冻结接口并记录当前修订版本。\n2. 再分阶段核验输出并保留原始证据。\n',
 '12-claim.md':'# 交付结论\n\n因此分阶段交付能够降低集中集成风险，并保留每个阶段的验证记录。\n',
 '13-case.md':'# 案例复盘\n\n某团队在隔离环境演练了分阶段交付，每个阶段结束后记录测试与回退依据。\n',
 '14-data.md':'# 延迟记录\n\n| 指标 | 数值 |\n| --- | --- |\n| 延迟P95 | 84毫秒 |\n',
 '15-concept.md':'# 原子知识\n\n原子知识是指能够独立引用且保留逐字证据的知识单元。\n',
 '16-question.md':'# 待解决问题\n\n问题：离线缓存版本变化以后应如何保证原始证据仍然可以复核？\n'}
visual=out/'six';visual.mkdir(exist_ok=True)
for name,text in six.items():(visual/name).write_text(text,encoding='utf-8')
manifest={'scope':'synthetic fixtures; valid python-docx/python-pptx/openpyxl packages and standards-valid ASCII text PDF; no model/provider/user assets','texts':texts,'files':[{'path':str(p.relative_to(out)).replace('\\','/'),'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}for p in out.rglob('*')if p.is_file()and p.name!='fixtures.json']}
(out/'fixtures.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(manifest,ensure_ascii=False))
