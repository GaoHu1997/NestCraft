# RESEARCH-020：编码目录加载链路对照

- 日期／任务：2026-12-01／CR-125；负责人主代理；方式：固定源码只读检查，未运行参考应用、未运行正式软件性能测试、未复制外部代码到正式软件。
- 参考来源：用户指定openidea；本机`D:\github\openidea`，提交`707b1f7f9ae84a836e4acba89ecfb7b048992c62`，GitHub fork GaoHu1997/openidea（上游l0ng-ai/openidea），Apache-2.0。已读取LICENSE／NOTICE，只借鉴机制。
- 关联：[CR-125](../PRD/CR-125-编码区布局与目录加载优化.md)；FEAT-007／STORY-034、101、102；模型布局关联FEAT-014／STORY-024。

## 1. 已核实的差异

| 链路 | 本项目事实 | 参考实现事实 | 本轮结论 |
| --- | --- | --- | --- |
| 树渲染 | FileTree.tsx以26px虚拟行、viewport范围渲染，目录展开后取200项页 | Tree.tsx也是虚拟列表；只有展开且children未知才调用loadChildren，ProjectView.tsx委托loadDir | 已有虚拟化，不增加第二套虚拟列表库 |
| 同目录请求 | 节点loading时直接return，避免重复发起但调用方不能await原请求；缓存只在当前组件ref | store.ts:398～440：listings命中直接返回，inflight保存Promise，同路径复用同一Promise；generation阻止旧项目结果落入新项目 | 用会话内目录缓存与共享Promise完善现有机制 |
| 刷新 | FileTree.tsx:126～143：先根目录，再按已展开目录逐个await；完整刷新也清掉折叠目录的缓存 | store.ts:443～492：fsChanged先planRefresh，只重取受影响且已加载目录，独立目录Promise.all；reloadLoadedDirs和reloadAll只读已加载目录 | 采用局部失效与有界并发，不照抄无界Promise.all |
| 第一页 | fs_performance.rs:45～86：无cursor时先read_dir整层、逐项symlink_metadata、排序、缓存，最后切200项；complete时删除快照 | ide-vfs/src/lib.rs:117～177：也先整层枚举、逐项symlink_metadata，大小／忽略规则齐备后排序，返回整层 | 参考后端没有已证实的流式快首屏；不能宣称换成其后端即可消除冷启动成本 |
| 安全与错误 | 本项目RootedPath、重解析点拒绝、快照预算／游标作用域是有效边界 | 参考实现会跟随符号链接取得目标类型；读取条目错误有跳过路径，部分读取失败时可能保留旧列表 | 保留本项目更严格边界，不复制链接策略，不把错误当空目录 |
| 选择与编辑 | 现有稳定path、行内输入、保存队列、CodeMirror状态应保持 | 参考在差异合并中保留稳定条目，fsChange只清受影响选择 | 只在条目变化时发布新目录状态，刷新不销毁编辑器／草稿 |

源码依据（参考固定提交）：[store.ts](https://github.com/GaoHu1997/openidea/blob/707b1f7f9ae84a836e4acba89ecfb7b048992c62/src/features/project-tree/store.ts#L398)、[store.test.ts](https://github.com/GaoHu1997/openidea/blob/707b1f7f9ae84a836e4acba89ecfb7b048992c62/src/features/project-tree/store.test.ts#L46)、[Tree.tsx](https://github.com/GaoHu1997/openidea/blob/707b1f7f9ae84a836e4acba89ecfb7b048992c62/src/ui/Tree.tsx#L342)、[目录后端](https://github.com/GaoHu1997/openidea/blob/707b1f7f9ae84a836e4acba89ecfb7b048992c62/crates/ide-vfs/src/lib.rs#L117)。上述行号依据实际读到的本地固定源码；未依赖README的性能宣传或执行参考测试。

## 2. 其他已核实成本

- 本项目编码区首次挂载800ms后启动`sharedIndex`，`buildIndex`会查找源码并通过并发池读取文件。该后台任务可能与目录元信息读取争用资源，但本轮没有现场trace，不能认定是用户慢感的首要原因，也不据此取消代码导航。
- 前端FileTree会重建全部已展开行的扁平数组，但DOM有界；如果后续实测显示大量展开行CPU占主因，再按目录版本缓存扁平结果，本轮不擅自增加重构。
- 模型居右：`composer-reference.css:105～123`的trailing已flex-end，但模型按钮`flex:0 1 290px`保留290px基础尺寸，标签按左侧排布；按内容收缩并在按钮内部右对齐能处理短名称留白。最终视觉需在实际320／372／520／620px容器检查。

## 3. 选项与选择

1. **仅调虚拟列表**：改动小，不能消除已核实的整层读取和串行刷新成本；不选。
2. **保留现协议，完善缓存／请求共享／局部失效／并发上限**：直接针对重复读取与刷新链路，风险在缓存新鲜性与页范围，需代次、完整页回读和失败保留；本轮选择。
3. **替换为另一目录后端或直接流式返回前200项**：可能改变排序、完整性、跨平台与路径安全，参考后端本身仍全层枚举；本轮不选，待冷首屏剖析后再决定平台枚举优化。

正式方案只沉淀本项目机制，见[LLD-CR125-v1](../LLD/LLD-CR125-编码目录加载与布局调整.md)。无新增库、无外部代码移植。文件缓存是瞬态派生数据，不新增DB。

## 4. 验证边界

- 已完成：读取两条源码主链、许可与既有设计，核实默认260px和模型290px布局规则，保存所读参考源hash供本地复核。
- 未执行：用户现场调用耗时、正式原生IPC、目录A/B、磁盘冷缓存、网络盘／UNC、多DPI和参考应用手感。
- 因此结论是**可复核的成本来源与选定改造方案**，不是已经修复或已获得某个提速倍数。可操作设计的延时、目录行和模型均为合成样例。
