# 内置 DOCX 格式内核

本模块实现 [STORY-182](../../../../../docs/Plan/Story/STORY-182-知识库内置Office打开与编辑.md) 的 Word 数据模型与行内文字差异写回。它不包含文件权限、桌面服务、界面、分页排版器或文件路径访问。产品只能送入经过知识库 OOXML 安全门禁的会话快照；内核内的 XML 与 ZIP 限制不能替代宿主的宏、活动关系、加密、重复部件、受控 OLE 等完整检查。

## 会话接线

1. `await openWord(bytes)` 创建与该快照绑定的 `WordDocument`。`blocks` 是保持顺序的段落、表格或未支持部件，`page` 是页面几何，`styles` 提供段落／文字样式关系。识别显式分页与栅格图片关系；不应以读取到模型冒充排版或首屏绘制完成。
2. `await document.media(id)` 只访问包内关系，按需返回白名单栅格图像的字节和 MIME；缺失或不支持的图像关系返回 `null` 或明确错误。该接口不会取远端图片、执行对象，或返回 URL。只渲染已理解的结构；`unsupported` 和 `object` 不是可编辑文字。
3. 对可编辑段，用原始行内文本的 `id`、基线 `before` 和新值 `after` 构造差异。`await document.save(edits)` 只替换锚定的正文 XML 区间；未改段的字节、被改段的其它标记和所有其它包部件内容均保留。含脚注域、跟踪修订、编辑范围保护等结构不降级为纯文本写回；只读原因见 `readOnlyReason` 与 `paragraph.editable`。当前不支持新建或删除段落／表格、改样式、修改图片和分页布局。
4. 返回的是新包的**候选字节**，不是已经保存。交给宿主工作副本、结构校验和 SHA-256／身份 CAS 提交；失败不能清空草稿，成功后重新打开新版本以建立新的基线。调用 `save([])` 返回源文件的逐字节副本，不通过重新压缩模拟原件。

## 依赖与验证

- 格式代码由本项目编写，没有复制第三方桌面、商业代码或字体。直接运行依赖为 `jszip@3.10.2`（使用 MIT 许可）和 `saxes@6.0.0`（ISC）。用固定版本的 JSZip 部件流做有界解压，升级时需要重跑部件上限与完整往返。UTF-8、16,384 个条目、64 MiB 正文和单栅格、512 MiB 包及总体展开量是此版的明确限制。
- 在已安装项目依赖的目录中，Node 24 执行 `node --test src/modules/knowledge/native/word/word.test.mjs`：覆盖只读、签名／保护、锚点冲突、实体、格式、BOM、别名前缀、无修改与未改部件保留。
- 新大样件验证：将 `CR150_TEST_WORD_FIXTURE` 指向本轮合成的 `large.docx`，将 `CR150_TEST_WORD_OUTPUT` 指向专用临时输出目录，然后执行 `node --test src/modules/knowledge/native/word/large-fixture.test.mjs`。测试只读取原件；用新目录保存副本和逐部件差异摘要。**这是真实格式读写而非产品首屏测量**，不计入冷首开或同进程重开。
