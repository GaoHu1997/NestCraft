# DB-CR232：流程定义与产物绑定

FEAT-031／STORY-134 CR232，2026-12-31。用户明确授权正式编码。复用现有 flow draftJson／definitionJson、node_run config／artifactJson／consumedJson 和不可变交接表，不新建数据库表、不增加迁移版本。

## 定义合同 v1

节点 config.io = {version:1, inputs:[], outputs:[]}。输入 {id,alias,kind,required,aggregation:'single'|'collect'|'first',sources:[{nodeId,portId,fieldId?}],expectedTypes:[],layers?:[]}。输出 {id,name,alias,kind:'json'|'document'|'text'|'memory',purpose:'intermediate'|'final'|'handoff',required,fields?:[{id,name,type,required}],format?:'Markdown'|'DOCX'|'PDF'|'HTML',location?:'run'|'project',path?:string,layers?:[]}。同一节点多输出均有稳定身份，字段改名保持绑定。字段类型来自声明，条件不得自动转换。

来源图节点沿用原 FlowNode，UI kind 仅投影；普通执行为 exec，产出为 exec + config.designerKind='output'，并行为 branch + mode=parallel。旧图没有 io 时按旧路径运行，不静默新增输出。开始节点的 request 为宿主任务输入，可声明 JSON text 字段。

出线仍复用 condition 字符串以免破坏旧 Rust 字面结构；新条件写 JSON {version:1,fallback?:true,source?:{nodeId,portId,fieldId},expectedType?:'boolean'|'number'|'string',op?:'eq'|'ne'|'gte'|'contains',value?:string}。宿主按 edges 顺序首个命中，唯一默认；原 true/false 与退回线保留旧语义，不做有损升级。

## 执行合同

带 io.outputs 的普通执行需返回 {outputs:{[alias]:value}} JSON 封套。JSON 端口值为对象，text 为字符串，document 为字符串正文，memory 为 {layers:{[layer]:string}}。宿主校验必需性、字段类型、文件路径和格式后封存，artifactJson.io 记录每端口实际 path/hash/mediaType/attempt/portId 和字段投影。下游按稳定来源和实际生产尝试取精确版本；消费记录写入 consumedJson，提供／交付不能冒充已读。协调角色禁止声明业务输出。存量自由文本和专用逆向／评审协议保持。

## 文件与模板

项目文件引用仍用 config.inputFiles；本地导入返回受管项目相对路径后才绑定，单文件 UTF-8 512KiB，流程快照总量 2MiB。文件选择不自动扩大目录授权。模板过滤 inputFiles、local attachments 正文、实际产物及消费身份。文档 project 位置必须在项目授权范围，文件写入采用不覆盖的版本位置；预期路径不是已生成回执。

## 保存

新增一次性 save-and-activate 命令，revision CAS、全图校验、草稿写入与版本冻结同事务。失败回滚，不影响定时 enabled 或 nextPlannedAt，保留前端草稿；成功保存若原流程启用定时，需要编辑者先确认暂停，提交后置停用。新运行使用新版本，旧运行引用旧版本不变。原低层草稿保存保留以兼容模板创建，正式设计器不自动调用。

## 正式实现结果

2026-12-31，本数据合同已按授权接入正式源码：`flow_save_and_activate` 实现 revision CAS、整图校验和原子保存；IO 合同、输出封套、字段类型、文档／记忆落盘和不可变读取回执由正式宿主模块处理。未新增表、索引或迁移版本，旧无 IO 流程保持原路径。18／18 定向 Rust 测试及正式组件隔离验证通过，真实业务库整链、真实文件写入和用户验收未执行；证据见 [REPORT-CR232-实现与设计对照](../Test/REPORT-CR232-实现与设计对照.md)。
