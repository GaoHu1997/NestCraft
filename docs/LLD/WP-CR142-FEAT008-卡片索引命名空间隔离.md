# WP-CR142-FEAT008：原文索引排除卡片命名空间

- 身份：`AI_Delelovelop / FEAT-008 / cr142-parser008`；延续已授权CR-142四格式自动生成维护必要上游修复。旧OOXML两源保持冻结。本包独占`kb_snapshot.rs`、`kb_live_directory.rs`、`knowledge_files.rs`（仅路径组件helper与旧entries排除）、`kb_performance.rs`（仅盘点同组件排除及直接卡片父路径拒绝）与专属回归/报告，不改cards、Reader、lib、DB、权限或已安装软件。
- 原生反例：[维护失败](../Test/cr142-feat045/native/2026-12-07T16-44-17-853Z/result.json)在原句移动成功后，改写重index的discovering读取`.cards/.card-write-….pending`报Windows os32。这是派生卡片工作文件误入原文扫描；[DB-CR137](../DB/DB-CR137-知识卡片数据设计.md#4-权限失效与恢复)明确卡片不进入原文全文索引命名空间，不能只吞掉locked文件错误。

## 最小方案（先于代码）

1. snapshot原文walk在递归/metadata/read前排除名称恰好为`.cards`的整树，`.card.md`及pending均排除；不是仅跳临时后缀。Windows名称按ASCII不区分大小写，其他平台按实际大小写；不按子字符串误排`.cards-style.md`或`cards`普通目录。
2. live directory list隐藏同命名空间，watcher忽略卡片目录及子路径事件，避免自身卡片写入反复触发原文刷新。按库根内相对路径组件判断，不因库根父目录名误过滤；不改变普通原文变化通知。
3. 保留SafeRoot、symlink/reparse、目录变动比较、depth、cancel及所有文件/权限门禁；排除在进入派生树前完成，不以异常吞噬替代。
4. 先补真实Windows独占`.pending`（share_mode0）生产walk回归，旧代码读失败/列出卡片而红；绿测必须正常原文仍访问、卡片正式与pending不访问、相似名称不误排、取消/目录变化/reparse仍失败关闭。live过滤同路径组件矩阵覆盖。
5. 不新增UI/DB；共享滚动约束不适用本次后端命名空间过滤，不代签UI。无需parser版本变化：每轮目录重新walk，旧卡片member在新快照中不再出现；不操作用户数据。

## 验证/交接

生产walk与SafeRoot纯文件路径模块直接加载/提取成短harness，无替换扫描算法；定向红绿/源码SHA/原始日志存`docs/Test/evidence-cr142/cards-exclusion008/`。旧真实红4项2通过/2失败（pending独占os32与legacy枚举误入），最后包含四入口与直接父路径/cancel/mutation/reparse的11项全部通过、exit0，限定diff0。四源已冻结且告lead，[最终专属报告](../Test/REPORT-CR142-FEAT008-卡片索引命名空间隔离.md)记录准确测试层次；本轮未起全仓Cargo。全仓/native重建由lead统一，实际原生维护复跑及旧代卡metadata退出仍需新候选后确认，未用户验收/发布。
