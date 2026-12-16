---
id: STORY-110
type: story
title: "多语言符号索引适配层"
parent: FEAT-007
---

# STORY-110：多语言符号索引适配层

- 类型：用户故事（正式能力增量；技术型，但验收可由用户观察）
- 所属 Feature / PRD：[FEAT-007 文件草稿与分支上下文](../Feature/FEAT-007-文件草稿与分支上下文.md)／[CR-094 多语言代码阅读导航](../../PRD/CR-094-多语言代码阅读导航.md)（S1）
- 来源与确认依据：CR-094（S1）；用户 2026-11-26 原话「先支持 java/C#/python 然后尽量 ide 精确，不行就精度损失吧」与「主要是方便看代码…我授权你设计完成后进入开发」。
- 负责人 / 优先级 / 状态 / 依赖：lead（集成）／P1／**验证中（源码已实现，技术验证通过；真机与视觉待验）**／依赖 CR-090 已实现的 `symbols.ts` 语法索引；不依赖 LSP、不依赖外部进程。
- 目标：作为读代码的人，我希望 Java／C#／Python 的声明、导入和类型继承关系也能被工作台整理成统一索引，以便后面能跳实现、看父类型，而不是只有 TS/JS 能用。
- 本次包含：把 TS/JS 专用索引抽成**语言适配层**（每语言一个适配器，统一输出结构）；Java／C#／Python 的声明、import／using／from-import、类型继承关系（`extends`／`implements`／基类列表）解析；统一 `resolve`（定义／实现／父类型）入口；解析失败隔离、规模上限与降级。
- 不包含：界面交互（gutter、跳转入口、提示文案位置见 STORY-111／112）；LSP；类型推导；跨 jar／NuGet／site-packages 的依赖源码；C/C++/Go/Vue。

## 验收标准

- **AC-STORY-110-01**（统一适配层与三语言声明）：给定一个项目同时含 `.java`、`.cs`、`.py`、`.ts` 文件，当构建符号索引，则每种语言经各自适配器输出**同一结构**的声明条目（名称、种类、文件、行、列），Java 的 `class`／`interface`／`enum`／`record`、C# 的 `class`／`interface`／`struct`／`record`、Python 的 `class`／`def`／`async def` 均被识别，且 **TS/JS 的既有识别结果与 CR-090 一致、不减少**。验证方式：自动化（适配器单测，逐语言夹具）＋ 手工抽查。
- **AC-STORY-110-02**（Java 继承关系）：给定 `class B extends A implements I` 与 `import a.b.*`／同包无 import 的写法，当构建索引，则产出「B 的父类型＝A、I」与「I 的实现者含 B」两条关系，通配 import 与同包引用能连上；**泛型实参（`List<Foo>` 中的 `Foo`）不产生继承边**。验证方式：自动化（Java 夹具）＋ 手工。
- **AC-STORY-110-03**（C# 继承关系归一）：给定 `class D : Base, IFoo, IBar`，当构建索引，则在统一结构里 `Base`／`IFoo`／`IBar` **全部记为「父类型」并可反查子类型**，不尝试区分基类与接口；`using`／`using static` 能解析到项目内命名空间。验证方式：自动化（C# 夹具）。
- **AC-STORY-110-04**（Python 继承关系与「不猜」）：给定 `class C(A, B)`、`from m import A as X`、`class M(ABC)`，当构建索引，则产出基类列表与 import 映射；对**动态绑定**（`getattr`／`setattr`／`globals()`／变量或字符串基类）、`ABCMeta.register()` 虚拟子类、`import *` **不产生任何家庭关系，也不做猜测性连接**，而是在该类型的元数据上标记「可能不全」。验证方式：自动化（Python 夹具，含反例）＋ 手工。
- **AC-STORY-110-05**（失败隔离与只读）：给定项目内存在语法错误文件、二进制文件、非 UTF-8 文件或超大单文件，当构建索引，则**跳过该文件并计数**，其余文件索引正常完成，**不抛未捕获异常、不弹中断对话框、不阻塞编辑、不修改任何文件内容**；跳过数量可在索引进度／诊断入口看到。验证方式：自动化（损坏夹具）＋ 手工（打开损坏文件确认可正常编辑）。
- **AC-STORY-110-06**（规模上限与不阻塞输入）：给定文件数或单文件大小超过上限，当构建索引，则构建**异步分帧进行**、持续输入/滚动/切页签无卡顿（人工判定不出现可感知阻塞），超限时降级为「仅当前文件」或「已索引部分」并在界面标注降级原因；**空项目／无支持语言的项目**返回空索引且不报错、不转圈不停。验证方式：自动化（上限与降级分支）＋ 手工（大仓库计时与输入流畅度）。

## 方案与准入

- 方案：`LLD-CR094`（本 CR 的实现方案，随设计同批产出）。**复用** CR-090 `src/modules/editor/navigation/symbols.ts` 的索引骨架与缓存策略，改造为「通用索引 ＋ 语言适配器」；接口沿用 LLD-CR090 §4.5 的 `SymbolDef`／`ImportRef`，新增类型关系字段（父类型列表、子类型反查、间接继承标记、可能不全标记）。数据设计：**不适用**（内存缓存，无持久化、无 DB 变更）。
- UI 准入（涉及界面）：本 Story 的界面可见部分仅「索引进度／降级标注／跳过计数」，随 [STORY-112](STORY-112-继承gutter标记与语言标识.md) 的精度提示一并出稿；设计资源 `UI-CR094-v1`（另一子代理产出，待登记）；设计未登记前本 Story 只允许做不触及界面的部分（适配器与解析算法）。
- 实现位置：`src/modules/editor/navigation/adapters/{types,registry,typescript,java,csharp,python}.ts`、`symbols.ts`（调度 + bySuper/byTypeName 反向索引）、`navigation.css`。
- 验证结果：`npx tsc --noEmit` 0 错误；`npm run build` 成功；适配器断言 Java 77/77、C# 51/51、Python 55/55、TS 等价性 31/31；索引聚合 27/27（lead 复核）。详见 [REPORT-CR094](../../Test/REPORT-CR094-多语言代码阅读导航验证.md)。
- 验收结论及依据：未验收。
- 阻塞、遗留事项和下一步：等待 `UI-CR094-v1` 设计登记；设计登记后进入设计→开发→验证。C/C++/Go/Vue 的适配器留后续 CR，本 Story 不留空壳入口。
