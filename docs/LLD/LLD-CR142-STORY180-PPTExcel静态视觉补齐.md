# LLD-CR142-STORY180：PPT／Excel 静态对象视觉补齐方案

- 身份 AI_Delelovelop / FEAT-009 / STORY-180，VIS-STORY180-01 的PPT/Excel子项；2026-12-08。
- 状态：**只读方案／未实施**。root native1f统一构建时生产／测试源冻结，本方案不修改源码或运行目录、不将Word视觉/39项测试绿色替代其他格式。
- 有效源：UI-CR142 SC-BUG022-05框/图标/标题/辅助说明与SC05-small可读显示框；[当前设计说明](../UI/文档/UI-CR142-知识库四项修正.md)。小对象有效资源SHA05d17…；该HTML原型以Word式正文表达，不等于所有PPT/Excel版式已经成对验收。SC06/07只读hasInertObjects与唯一保存等待由已有共享LLD §5.1管理，不另加动态状态或浮层。

## 现状与目标

- PPT当前prepare把graphicFrame换为静态p:sp，原xfrm保留，浅灰矩形/单LABEL；Excel在原anchor插静态xdr:sp，原单元格保持；两者原对象/关系/预览依赖均独立保存并恢复。
- 仍缺设计图标块、辅助说明、圆角/明确虚线与完整字号，当前不能关闭SC05视觉。

## 最小静态方案（需单batch准入后实现）

1. 保留同一形状身份和原top-left；静态形状改DrawingML roundRect，灰底F7F8FA、线宽9525EMU/色A8B1BD/虚线。内部两段标题/完整辅助说明，左图标使用本地静态几何或Unicode符号，不读对象缩略图、不新增对象执行。
2. PPT继承原xfrm坐标及尺寸，字体按设计px→pt/100点换算；需要图标独立块时优先同组静态形状，整体唯一隐形恢复身份，不能把图标另对象误配。可读布局不足时先沿用已确认small契约，放大的是静态说明展示，不是原对象；保原origin、展示宽度受幻灯片剩余可用宽限制。
3. Excel保原twoCellAnchor起点、不覆盖源单元格、批注及既有DrawingML；展示不足可调整静态shape展示end/extent，但原OLE objectPr anchor和原预览依赖保存在原fragment，恢复原始anchor和形状数据，不把显示放大回写原件。已有legacyDrawing拒绝策略不在本方案放宽，也不整批删除VML批注。
4. 每格式真实渲染探针首先验证LABEL/DETAIL均完整、图标/边框可见、无裁剪/横溢出；不能根据文字提取或x2t退出0认为视觉通过。原本小形状/页面边缘/窄锚点需单独验证，不擅自承诺全部布局。

## 严格恢复影响

- 当前仅LABEL文本验证需改为完整图标＋标题＋说明；若有多个静态shape/group，对整个唯一身份恢复范围验证，任何缺失、复制、错别、额外文字/未知图形/引用均拒绝。
- 使用展开namespace判断，不以任意local或任何无关a:ext充当几何证据；PPT精确p:spPr/a:xfrm，Excel精确xdr:twoCellAnchor/from/to及spPr结构。实际显示布局与计划绑定，合法保存规范化必须有真实证据，不采用任意误差容忍替代原位置保护。
- 原fragment/CFB字节/关系/图片恢复不变，保存输出逐字OLE复读、原件CAS保持。新渲染方案必须真实x2t→restore→reopen、普通反例和新候选Tauri签名实测，旧Word保存绿色只能作为历史。

## 计划与所有权

先等待native1f新候选Word regular/small/normal字段与签名复验；再由lead登记PPT/Excel本batch设计继承与可视差异准入，允许独立temp XML/PDF探针。通过后预计only owned kb_office_ole.rs与对应自生成测试，必要恢复身份变化先协调；不改共享UI/onlyoffice响应/API/DB/权限、不全仓Cargo。新源冻结后root一次构建，新candidate按PPT与Excel各小步真实签名和可视pair验收。当前无源码变更或已完成承诺。
