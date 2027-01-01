//! CR-169 / FEAT-045：非 MD 多格式隐藏 `.ai-md/` 中转、100% 原件溯源、四重隐身与四维自动关系连线集成单测。
use super::*;
use std::io::{Cursor, Write};

fn build_ooxml_zip(entries: &[(&str, &str)]) -> Vec<u8> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut cursor);
        let opts = zip::write::SimpleFileOptions::default();
        for (name, body) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(body.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }
    cursor.into_inner()
}

/// 构造带合法 CRC 的最小 2×2 PNG + tEXt 元数据块，确保跨环境（含无语言包 CI）确定性解码与识别闭环。
fn png_chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(12 + data.len());
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    // 计算标准 PNG CRC32
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in kind.iter().chain(data.iter()) {
        crc ^= u32::from(b);
        for _ in 0..8 {
            crc = if (crc & 1) != 0 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
        }
    }
    out.extend_from_slice(&(!crc).to_be_bytes());
    out
}

fn synthetic_png_with_text(description: &str) -> Vec<u8> {
    let mut buf = Vec::new();
    buf.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    // 1x1 RGB IHDR
    let ihdr = [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0];
    buf.extend_from_slice(&png_chunk(b"IHDR", &ihdr));
    // tEXt chunk: Description\0<text>
    let mut text_payload = b"Description\0".to_vec();
    text_payload.extend_from_slice(description.as_bytes());
    buf.extend_from_slice(&png_chunk(b"tEXt", &text_payload));
    // zlib compressed 1x1 black pixel scanline [0, 0, 0, 0]
    let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    enc.write_all(&[0, 255, 255, 255]).unwrap();
    let idat = enc.finish().unwrap();
    buf.extend_from_slice(&png_chunk(b"IDAT", &idat));
    buf.extend_from_slice(&png_chunk(b"IEND", &[]));
    buf
}

struct MultiFormatFixture {
    conn: Connection,
    root: PathBuf,
}

impl MultiFormatFixture {
    fn new() -> Self {
        let conn = Connection::open_in_memory().unwrap();
        let root = std::env::temp_dir().join(new_id("cr169-multiformat"));
        fs::create_dir_all(&root).unwrap();
        conn.execute_batch(
            "CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,name TEXT,sourceKind TEXT,sourceRef TEXT,revision INTEGER,enabled INTEGER,createdAt INTEGER);
             CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,title TEXT,relativeUri TEXT,contentHash TEXT,updatedAt INTEGER,PRIMARY KEY(libraryId,noteId));
             CREATE TABLE kb_chunk(chunkKey INTEGER PRIMARY KEY,libraryId TEXT,noteId TEXT,relativeUri TEXT,parseGeneration TEXT,sourceHash TEXT,ordinal INTEGER,kind TEXT,startByte INTEGER,endByte INTEGER,text TEXT,title TEXT,heading TEXT,startLine INTEGER,endLine INTEGER);
             CREATE TABLE kb_link(libraryId TEXT,fromNoteId TEXT,ordinal INTEGER,rawText TEXT,targetName TEXT,targetHeading TEXT,displayText TEXT,resolvedNoteId TEXT,resolvedPath TEXT,snippet TEXT,PRIMARY KEY(libraryId,fromNoteId,ordinal));
             CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER,revision INTEGER DEFAULT 0,PRIMARY KEY(projectId,libraryId));",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO knowledge_library VALUES('lib','多格式知识库','managed-directory',?1,0,1,0)",
            [root.to_string_lossy().as_ref()],
        )
        .unwrap();
        ensure_schema(&conn).unwrap();
        Self { conn, root }
    }

    fn add_md(&self, id: &str, rel: &str, text: &str) {
        let full = self.root.join(rel);
        if let Some(p) = full.parent() {
            fs::create_dir_all(p).unwrap();
        }
        fs::write(&full, text).unwrap();
        let hash = digest(&[text]);
        let title = rel.rsplit('/').next().unwrap_or(rel);
        self.conn
            .execute(
                "INSERT OR REPLACE INTO knowledge_note_index VALUES('lib',?1,?2,?3,?4,0)",
                params![id, title, rel, hash],
            )
            .unwrap();
        self.conn
            .execute("DELETE FROM kb_chunk WHERE noteId=?1", [id])
            .unwrap();
        self.conn
            .execute(
                "INSERT INTO kb_chunk(libraryId,noteId,relativeUri,parseGeneration,sourceHash,ordinal,kind,startByte,endByte,text,title,heading,startLine,endLine)
                 VALUES('lib',?1,?2,'g1',?3,0,'body',0,?4,?5,?6,'',1,1)",
                params![id, rel, hash, text.len() as i64, text, title],
            )
            .unwrap();
    }
}

impl Drop for MultiFormatFixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn non_md_formats_translate_via_hidden_ai_md_trace_to_originals_and_auto_link_across_formats() {
    let f = MultiFormatFixture::new();

    // 1. 原生 Markdown（含双链引用、嵌入 PNG 架构图引用及同篇两张卡片）
    f.add_md(
        "md-arch",
        "01-架构/增量同步规范.md",
        "增量指纹是指以文件哈希与规则版本作为增量判断凭据的核心机制。因此开启 `OnlyOffice` 延迟预热与 ![架构图](系统拓扑图.png) 后切入零等待。",
    );

    // 2. Word (.docx)：含 Heading1 标题与真实 XML 表格
    let docx_bytes = build_ooxml_zip(&[
        (
            "[Content_Types].xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>"#,
        ),
        (
            "word/styles.xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/></w:style></w:styles>"#,
        ),
        (
            "word/document.xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>操作步骤：授权边界复核</w:t></w:r></w:p><w:p><w:r><w:t>1. 每次查询校验「增量指纹」与项目授权绑定。</w:t></w:r></w:p><w:p><w:r><w:t>2. 撤权后立即清空前端内存图谱缓存。</w:t></w:r></w:p></w:body></w:document>"#,
        ),
    ]);
    fs::create_dir_all(f.root.join("02-安全")).unwrap();
    fs::write(f.root.join("02-安全/授权边界.docx"), docx_bytes).unwrap();

    // 3. PPTX (.pptx)：含幻灯片标题、冲突反驳结论与演讲者备注
    let pptx_bytes = build_ooxml_zip(&[
        (
            "[Content_Types].xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>"#,
        ),
        (
            "ppt/presentation.xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#,
        ),
        (
            "ppt/_rels/presentation.xml.rels",
            r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="slide" Target="slides/slide1.xml"/></Relationships>"#,
        ),
        (
            "ppt/slides/slide1.xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>预载策略对比</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:spPr><a:xfrm><a:off x="100" y="900000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>但实测表明冷启动全量急切拉起 `OnlyOffice` 与按需分包目标相悖。</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#,
        ),
    ]);
    fs::create_dir_all(f.root.join("03-汇报")).unwrap();
    fs::write(f.root.join("03-汇报/季度评审.pptx"), pptx_bytes).unwrap();

    // 4. 表格 (.csv)：转为标准 GFM 表格并抽出数据节点
    fs::create_dir_all(f.root.join("04-数据")).unwrap();
    fs::write(
        f.root.join("04-数据/压测对比.csv"),
        "场景,原耗时,优化后耗时,核心技术\n500篇热切入,1840ms,14ms,增量指纹与SQLite只读池\n",
    )
    .unwrap();

    // 5. 图片 (.png)：经隐藏 .ai-md 中转入图，关联仍回指原 PNG
    let png_bytes =
        synthetic_png_with_text("架构框图表明「增量指纹」驱动隐藏转换层并在重命名后保持原件溯源。");
    fs::write(f.root.join("01-架构/系统拓扑图.png"), png_bytes).unwrap();

    // 执行一轮全自动同步
    let run = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(run.failed.len(), 0, "多格式自动同步应 0 失败: {run:?}");
    assert!(run.documents_done >= 5, "{run:?}");

    // 校验隐藏目录 .ai-md 已落盘中转文件，但绝不出现在 source_documents 或 graph 中
    let ai_md_dir = f.root.join(super::super::ai_markdown::AI_MD_DIR);
    assert!(ai_md_dir.is_dir(), "应生成隐藏 .ai-md 目录");
    let ai_md_count = fs::read_dir(&ai_md_dir)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".ai.md"))
        .count();
    assert_eq!(
        ai_md_count, 4,
        "4 份非 MD 原件应各生成 1 份隐藏 .ai.md，原生 .md 不重复生成"
    );

    let discovered_docs = source_documents(&f.conn, "lib").unwrap();
    assert!(
        !discovered_docs
            .iter()
            .any(|d| d.relative_uri.contains(".ai-md") || d.relative_uri.ends_with(".ai.md")),
        "source_documents 绝不能暴露 .ai-md 中转文件"
    );

    let g = graph(&f.conn, "lib", None).unwrap();
    assert!(
        g.cards.len() >= 6,
        "5 份跨格式文档应产出 >=6 张有效节点: {:?}",
        g.cards.len()
    );

    // 验证所有卡片锚点 100% 绑定原文档，且覆盖全部 5 种格式原件，绝不指向 .ai-md
    let mut anchor_uris = BTreeSet::new();
    for card in &g.cards {
        assert!(!card.title.contains(".ai.md"));
        for anchor in &card.anchors {
            assert!(
                !anchor.relative_uri.contains(".ai-md") && !anchor.relative_uri.ends_with(".ai.md"),
                "卡片锚点泄露了隐藏中转路径: {}",
                anchor.relative_uri
            );
            anchor_uris.insert(anchor.relative_uri.clone());
        }
        for ent in &card.entities {
            assert!(!ent.contains(".ai-md") && !ent.contains(".ai.md"));
        }
    }
    assert!(anchor_uris.contains("01-架构/增量同步规范.md"));
    assert!(anchor_uris.contains("01-架构/系统拓扑图.png"));
    assert!(anchor_uris.contains("02-安全/授权边界.docx"));
    assert!(anchor_uris.contains("03-汇报/季度评审.pptx"));
    assert!(anchor_uris.contains("04-数据/压测对比.csv"));

    // 验证四维自动连线全部为 asserted 且带非空中文 rationale
    assert!(
        g.links.len() >= 5,
        "跨格式相关节点间应自动产出多条生效连线，实际: {:?}",
        g.links
    );
    assert!(g
        .links
        .iter()
        .all(|l| l.status == "asserted" && !l.rationale.trim().is_empty()));
    // 包含同文档连线（intra）与跨文档/跨格式桥接连线（bridge），以及冲突边（contradicts）
    assert!(g.links.iter().any(|l| l.scope == "intra"));
    assert!(g.links.iter().any(|l| l.scope == "bridge"));
    assert!(g.links.iter().any(|l| l.predicate == "contradicts"));

    // 验证原文档更新同步更新：修改压测对比.csv 后重跑，数据卡片应同步反映最新内容
    fs::write(
        f.root.join("04-数据/压测对比.csv"),
        "场景,原耗时,优化后耗时,核心技术\n1000篇极限切入,3200ms,11ms,增量指纹与WAL连接池\n",
    )
    .unwrap();
    let run_after_edit = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(run_after_edit.documents_done, 1, "仅被修改的 CSV 文档重抽");
    let _ = recheck(&f.conn, "lib").unwrap();
    let g_updated = graph(&f.conn, "lib", None).unwrap();
    assert!(
        g_updated
            .cards
            .iter()
            .any(|c| c.body.contains("1000篇极限切入") && c.status == "active"),
        "原件更新后中转与图谱节点应自动同步更新"
    );

    // 验证原文档删除同步级联清理：删除 系统拓扑图.png 后，对应 .ai.md 文件物理清除且不再残留指向它的自动连线
    fs::remove_file(f.root.join("01-架构/系统拓扑图.png")).unwrap();
    let _ = recheck(&f.conn, "lib").unwrap();
    let remaining_ai_md = fs::read_dir(&ai_md_dir)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".ai.md"))
        .count();
    assert_eq!(
        remaining_ai_md, 3,
        "原 PNG 删除后对应的隐藏 .ai.md 应自动物理清理"
    );

    let g_after_del = graph(&f.conn, "lib", None).unwrap();
    let stale_png_ids: BTreeSet<&str> = g_after_del
        .cards
        .iter()
        .filter(|c| c.anchors.iter().all(|a| a.relative_uri.ends_with(".png")))
        .map(|c| c.card_id.as_str())
        .collect();
    assert!(
        !g_after_del
            .links
            .iter()
            .any(|l| stale_png_ids.contains(l.from_card_id.as_str())
                || stale_png_ids.contains(l.to_card_id.as_str())),
        "已删除原件关联的自动连线应同步清除，不留悬空死线"
    );
}
