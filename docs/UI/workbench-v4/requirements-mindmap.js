/* UI-CR066-v3 · 需求思维导图：源正文详情与 Feature 模型附属关系演示。
   仅可操作设计资源：不读取磁盘、不接模型／派发后端、不写正式软件。 */
(function () {
  "use strict";
  const { D, store, esc, icon } = UI;
  const actions = window.__actions;

  const KIND_LABEL = { project: "项目", vision: "Vision", epic: "Epic", feature: "Feature", story: "Story", bug: "Bug", model: "模型", modelLink: "模型关联" };
  const KIND_ORDER = { vision: 0, epic: 1, feature: 2, story: 3, bug: 4, model: 5 };
  /* 导图内新增只允许一级下级：Vision→Epic→Feature→Story。 */
  const CHILD_KIND = { vision: "epic", epic: "feature", feature: "story" };
  const H_GAP = 58, V_GAP = 16, NODE_H = 46;
  /* UI-CR189：模型附属节点像灯笼一样竖向悬挂在 Feature 下方，不占 Story 列。 */
  const LANTERN_H = 34, LANTERN_GAP = 12, LANTERN_START_GAP = 22, LANTERN_MAX_W = 220;

  /** UI-CR073：当前渲染工作区的项目 id（store.projectId 在切换窗口时不更新）。 */
  function activeProjectId() {
    const root = document.querySelector(".req-workspace");
    return (root && root.dataset.project) || store.projectId;
  }
  function activeState() { return stateOf(activeProjectId()); }
  const states = new Map();
  function stateOf(projectId) {
    if (!states.has(projectId)) states.set(projectId, { selected: null, collapsed: new Set(), locate: null, draft: null, unlinkedOpen: false });
    return states.get(projectId);
  }

  function textWidth(title) {
    let width = 0;
    for (const ch of String(title || "")) width += /[\u2E80-\u9FFF\uFF00-\uFFEF]/.test(ch) ? 13 : 7;
    /* 节点右侧还要放折叠／新增／文档三个 22px 图标，宽度必须一并计入，否则标题被截断。 */
    return Math.round(Math.min(320, Math.max(200, width + 66 + 72)));
  }

  /** UI-CR189：Feature 显式关联的模型作为竖向悬挂附属节点，不作为 Story 同级树子项。 */
  function attachedModelsOf(data, node) {
    if (node.kind !== "feature") return [];
    return (data.models || []).filter(model => (model.featureIds || []).includes(node.id)).map(model => ({
      ...model, id: `MODEL-LINK:${node.id}:${model.id}`, modelId: model.id, kind: "model", relationFeatureId: node.id,
    }));
  }

  function rawChildrenOf(data, node) {
    const out = [];
    data.all.forEach(candidate => {
      if (candidate.id === node.id) return;
      if (candidate.parent === node.id) out.push(candidate);
    });
    if (node.kind === "vision" || node.displayRoot) {
      data.all.forEach(candidate => {
        if (candidate.id === node.id || candidate.kind === "vision") return;
        const projectChild = node.displayRoot && (["epic"].includes(candidate.kind) || !data.all.some(item => item.id === candidate.parent));
        if ((!candidate.parent || projectChild) && !out.some(item => item.id === candidate.id)) out.push(candidate);
      });
      /* UI-CR188：未关联模型不再挂在 Vision 下，改由「未关联模型」独立区域展示。 */
      const reached = new Set([node.id]);
      const visit = item => {
        if (reached.has(item.id)) return;
        reached.add(item.id);
       data.all.filter(child => child.parent === item.id).forEach(visit);
      };
      out.forEach(visit);
      const byId = new Map(data.all.map(item => [item.id, item]));
      data.all.forEach(candidate => {
        if (reached.has(candidate.id)) return;
        let representative = candidate;
        const ancestors = new Set();
        while (!ancestors.has(representative.id)) {
          ancestors.add(representative.id);
          const parent = byId.get(representative.parent);
          if (!parent || reached.has(parent.id)) break;
          representative = parent;
        }
        out.push({ ...representative, relationshipBroken: true });
        visit(representative);
      });
    }
    return out;
  }

  function childrenOf(data, node, collapsed) {
    return rawChildrenOf(data, node)
      .filter(candidate => !collapsed.has(node.id))
      .sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || String(a.id).localeCompare(String(b.id)));
  }

  /** 层级布局：父在左、子在右；子节点纵向排开，父节点垂直居中于其子树。
   *  UI-CR189：Feature 的关联模型沿同一竖直轴线悬挂在 Feature 下方，并为悬挂栈预留纵向空间。 */
  function layout(root, kidsOf, lanternsOf) {
    const nodes = [], edges = [];
    let cursor = 0;
    const seen = new Set();
    function place(source, depth, x) {
      if (seen.has(source.id)) return null;
      seen.add(source.id);
      const node = { ...source };
      node._w = textWidth(node.title || node.id);
      node._h = NODE_H;
      node._x = x;
      node._depth = depth;
      const placed = [];
      kidsOf(node).forEach(kid => { const child = place(kid, depth + 1, x + node._w + H_GAP); if (child) placed.push(child); });
      if (!placed.length) { node._y = cursor; cursor += node._h + V_GAP; }
      else {
        const first = placed[0], last = placed[placed.length - 1];
        node._y = (first._y + first._h / 2 + last._y + last._h / 2) / 2 - node._h / 2;
      }
      nodes.push(node);
      placed.forEach(child => edges.push({ from: node, to: child }));
      const lanterns = lanternsOf ? lanternsOf(node) : [];
      if (lanterns.length) {
        const lanternWidth = Math.min(node._w, LANTERN_MAX_W);
        const lanternX = node._x + (node._w - lanternWidth) / 2;
        let lanternY = node._y + node._h + LANTERN_START_GAP;
        lanterns.forEach(model => {
          const lantern = {
            ...model, _w: lanternWidth, _h: LANTERN_H, _x: lanternX, _y: lanternY, _depth: depth + 1, _lantern: true,
          };
          nodes.push(lantern);
          edges.push({ from: node, to: lantern, lantern: true });
          lanternY += LANTERN_H + LANTERN_GAP;
        });
        const tailBottom = lanternY - LANTERN_GAP;
        if (tailBottom + V_GAP > cursor) cursor = tailBottom + V_GAP;
      }
      return node;
    }
    place(root, 0, 24);
    return {
      nodes, edges,
      width: nodes.reduce((max, node) => Math.max(max, node._x + node._w), 0) + 24,
      height: cursor + 24
    };
  }

  function edgePath(from, to) {
    const x1 = from._x + from._w, y1 = from._y + from._h / 2;
    const x2 = to._x, y2 = to._y + to._h / 2;
    const bend = Math.max(24, (x2 - x1) * 0.5);
    return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
  }

  /** UI-CR189：Feature 底边中心到灯笼顶边中心的竖向悬挂虚线。 */
  function lanternPath(from, to) {
    const x = from._x + from._w / 2;
    return `M ${x} ${from._y + from._h} L ${to._x + to._w / 2} ${to._y}`;
  }

  function nodeHtml(node, data, st) {
    const childKind = CHILD_KIND[node.kind];
    const on = st.selected === node.id;
    const displayId = node.modelId || node.id;
    const broken = node.relationshipBroken || (node.kind !== "vision" && !!node.parent && !data.all.some(candidate => candidate.id === node.parent));
    return `<div class="req-map-node ${esc(node.kind)}${node.relationFeatureId ? " relation" : ""}${node._lantern ? " lantern" : ""}${on ? " on" : ""}${broken ? " broken" : ""}" data-node-id="${esc(node.id)}"
        style="left:${node._x}px;top:${node._y}px;width:${node._w}px;height:${node._h}px" tabindex="0" role="treeitem" aria-selected="${on}"
         aria-label="${esc(node.relationFeatureId ? "模型关联" : KIND_LABEL[node.kind] || node.kind)} ${node.displayRoot ? "" : esc(displayId)} ${esc(node.title || "")}">
        <button class="req-map-node-hit" data-act="${node.displayRoot ? "req-map-open-doc" : "req-map-select"}" data-id="${esc(node.id)}" data-kind="${esc(node.kind)}">
           <small>${esc(node.relationFeatureId ? "模型关联" : KIND_LABEL[node.kind] || node.kind)}${node.displayRoot ? "" : displayId ? ` · ${esc(displayId)}` : ""}</small>
          <b>${esc(node.title || node.id)}</b>
        </button>
        <span class="req-map-node-tools">
          ${childKind ? `<button data-act="req-map-add" data-id="${esc(node.id)}" data-kind="${childKind}" aria-label="在${esc(node.title || node.id)}下新增${esc(KIND_LABEL[childKind])}" title="新增下级${esc(KIND_LABEL[childKind])}">${icon("plus", "ico-14")}</button>` : ""}
          ${node.kind === "model" ? `<button data-act="req-map-open-model" data-id="${esc(node.id)}" data-model-id="${esc(node.modelId || node.id)}" aria-label="打开模型文档${esc(node.title || node.id)}" title="打开模型文档">${icon("database", "ico-14")}</button>` : `<button data-act="req-map-open-doc" data-id="${esc(node.id)}" data-kind="${esc(node.kind)}" aria-label="在文档中打开${esc(node.title || node.id)}" title="在文档中打开">${icon("fileText", "ico-14")}</button>`}
        </span>
      </div>`;
  }

  /* UI-CR066 r2：折叠控件放在父子连线的连接处（父节点右边缘），悬浮连线或控件时才显示，
     不再与节点内的「新增下级」图标挤在一起。 */
  function foldHtml(node, data, st) {
    const hasKids = rawChildrenOf(data, node).length > 0 || attachedModelsOf(data, node).length > 0;
    if (!hasKids) return "";
    const shut = st.collapsed.has(node.id);
    return `<button class="req-map-foldpoint" data-act="req-map-fold" data-id="${esc(node.id)}" data-for="${esc(node.id)}" aria-expanded="${!shut}"
        aria-label="${shut ? "展开" : "折叠"}${esc(node.title || node.id)}的子级" title="${shut ? "展开子级" : "折叠子级"}"
        style="left:${node._x + node._w}px;top:${node._y + node._h / 2}px">${icon(shut ? "plus" : "minimize", "ico-14")}</button>`;
  }

  function detailHtml(node) {
    const status = (D.statusMeta && D.statusMeta[node.status] && D.statusMeta[node.status].label) || node.status || "未提供";
    const acs = Array.isArray(node.acs) ? node.acs : [];
    const st = activeState();
    const editing = node.kind !== "model" && st.editingId === node.id;
    const sourceText = node.body ?? node.content ?? node.markdown;
    const sourceHtml = sourceText == null ? null : window.RequirementsWorkspace.safeMarkdown(String(sourceText).replace(/^\s*#\s+[^\n]*(?:\n|$)/, ""));
    const modelBodyHtml = node.body == null ? "" : window.RequirementsWorkspace.safeMarkdown(String(node.body));
    const statusOptions = Object.keys(D.statusMeta || {}).map(k => `<option value="${esc(k)}" ${node.status === k ? "selected" : ""}>${esc(D.statusMeta[k].label)}</option>`).join("");
    const body = editing
      ? `<div class="req-map-editor-form" data-edit-id="${esc(node.id)}">
          <div><label for="rme-title">标题</label><input class="input" id="rme-title" data-field="title" value="${esc(node.title || "")}"></div>
          <div class="req-map-editor-fields">
            <div><label for="rme-status">状态</label><select class="select" id="rme-status" data-field="status">${statusOptions}</select></div>
            <div><label for="rme-owner">负责人</label><input class="input" id="rme-owner" data-field="owner" value="${esc(node.owner || "")}"></div>
          </div>
          <div><label for="rme-summary">摘要</label><textarea class="textarea" id="rme-summary" rows="2" data-field="summary">${esc(node.summary || "")}</textarea></div>
          <div class="req-map-editor-fields">
            <div><label for="rme-estimate">工作量</label><input class="input" id="rme-estimate" data-field="estimate" value="${esc(node.estimate || "")}" placeholder="例如：2 人日"></div>
            <div><label for="rme-updated">最近更新</label><input class="input" id="rme-updated" data-field="updated" value="${esc(node.updated || "")}" readonly></div>
          </div>
          ${node.kind === "story" || node.kind === "bug" ? `<div><label for="rme-acs">可观察验收（每行一条，保留已有 AC 编号）</label><textarea class="textarea mono" id="rme-acs" rows="4" data-field="acs">${esc(acs.map(a => `${a.id}：${a.text || ""}`).join("\n"))}</textarea></div>` : ""}
          <div><label for="rme-body">正文（Markdown）</label><textarea class="textarea mono" id="rme-body" rows="6" data-field="body">${esc(String(node.body ?? node.content ?? node.markdown ?? "").replace(/^\s*#\s+[^\n]*(?:\n|$)/, ""))}</textarea></div>
          <p class="req-map-editor-note">保存写回该项目源文档；取消不改动。</p>
        </div>`
      : node.kind === "model"
        ? `<div class="req-map-detail-content">
            <h3>${esc(node.title || node.id)}</h3>
            <div class="req-map-detail-summary">${esc(node.summary || "模型文档未提供摘要。")}</div>
            ${(node.tables || []).length ? `<h4>表／实体结构</h4>${node.tables.map(table => `<section class="req-model-table"><h4>${esc(table.name)} <small>${esc(table.description || "")}</small></h4><div class="req-model-table-scroll"><table><thead><tr><th>字段</th><th>类型</th><th>约束／说明</th></tr></thead><tbody>${(table.fields || []).map(field => `<tr><td><code>${esc(field.name)}</code></td><td><code>${esc(field.type)}</code></td><td>${esc(field.constraint || "—")}</td></tr>`).join("")}</tbody></table></div></section>`).join("")}` : `<p class="req-empty">模型源文档未提供可展示的表／实体结构。</p>`}
            ${node.body ? `<h4>模型文档正文</h4><div class="req-map-doc-body doc-body">${modelBodyHtml}</div>` : ""}
            <dl class="req-map-detail-meta"><dt>模型编号</dt><dd>${esc(node.modelId || node.id)}</dd><dt>来源</dt><dd>${esc(node.relPath || "未提供")}</dd>${node.relationFeatureId ? `<dt>关联特性</dt><dd>${esc(node.relationFeatureId)}（附属关联，非父子层级）</dd>` : `<dt>关联</dt><dd>项目级未关联模型</dd>`}</dl>
          </div>`
        : `<div class="req-map-detail-content">
            <h3>${esc(node.title || node.id)}</h3>
            ${node.summary ? `<p class="req-map-detail-summary">${esc(node.summary)}</p>` : ""}
            ${sourceHtml != null ? `<h4>正文</h4><div class="req-map-doc-body doc-body">${sourceHtml || `<p class="caption">空正文</p>`}</div>` : `<p class="req-empty">该节点源文档未提供正文。</p>`}
            ${acs.length ? `<h4>验收标准</h4><div class="req-map-detail-acs">${acs.map(ac => `<div class="req-ac"><b>${esc(ac.id || "AC")}</b><p>${esc(ac.text || "")}</p></div>`).join("")}</div>` : ""}
            <dl class="req-map-detail-meta"><dt>状态</dt><dd>${esc(status)}</dd><dt>负责人</dt><dd>${esc(node.owner || "未提供")}</dd><dt>来源</dt><dd>${esc(node.relPath || "源需求文档")}</dd></dl>
          </div>`;
    return `<aside class="req-map-detail${editing ? " req-map-editor" : ""}" role="dialog" aria-label="${esc(node.title || node.id)}${editing ? "编辑" : "详情"}" data-edit-id="${esc(node.id)}">
      <header class="req-map-detail-head">
        <span class="req-kind ${esc(node.kind)}">${esc(KIND_LABEL[node.kind] || node.kind)}</span>
        <b>${esc(node.modelId || node.id)}</b>
        <span class="caption">${editing ? "编辑" : "详细内容"}</span>
        <button class="icon-btn" data-act="req-map-detail-close" aria-label="关闭面板">${icon("x", "ico-14")}</button>
      </header>
      <div class="req-map-detail-scroll">${body}</div>
      <footer class="req-map-detail-foot">
        ${editing
          ? `<button class="btn sm primary" data-act="req-map-save" data-id="${esc(node.id)}">保存</button><button class="btn sm" data-act="req-map-edit-cancel" data-id="${esc(node.id)}">取消</button>`
          : node.kind === "model"
            ? `<button class="btn sm" data-act="req-map-open-model" data-id="${esc(node.id)}" data-model-id="${esc(node.modelId || node.id)}">${icon("database", "ico-14")}打开模型文档</button>`
            : `<button class="btn sm primary" data-act="req-map-edit" data-id="${esc(node.id)}">${icon("edit", "ico-14")}编辑</button><button class="btn sm" data-act="req-map-open-doc" data-id="${esc(node.id)}" data-kind="${esc(node.kind)}">${icon("fileText", "ico-14")}文档</button>`}
      </footer>
    </aside>`;
  }

  /* UI-CR073（用户第 7 项）：新建下级不再弹窗。画布先出现虚线占位节点，
     右侧复用同一编辑面板（新建态）；保存后落库并选中，取消则移除占位。 */
  function draftHtml(draft, graph) {
    const parent = graph.nodes.find(node => node.id === draft.parentId);
    if (!parent) return "";
    const x = parent._x + parent._w + H_GAP, y = parent._y + parent._h + V_GAP;
    const label = KIND_LABEL[draft.kind] || draft.kind;
    return `<div class="req-map-node ${esc(draft.kind)} req-map-draft" data-draft-kind="${esc(draft.kind)}" data-draft-parent="${esc(draft.parentId)}"
        style="left:${x}px;top:${y}px;width:200px;height:${NODE_H}px" aria-label="新建${esc(label)}占位">
        <span class="req-map-draft-tag">未保存</span>
        <span class="req-map-node-hit"><small>${esc(label)} · 新建</small><b>${esc(draft.title || "填写标题后保存")}</b></span>
      </div>`;
  }

  function draftPanelHtml(draft) {
    const label = KIND_LABEL[draft.kind] || draft.kind;
    const statusOptions = Object.keys(D.statusMeta || {}).map(k => `<option value="${esc(k)}" ${draft.status === k ? "selected" : ""}>${esc(D.statusMeta[k].label)}</option>`).join("");
    return `<aside class="req-map-detail req-map-editor" role="dialog" aria-label="新建${esc(label)}" data-create-kind="${esc(draft.kind)}">
      <header class="req-map-detail-head">
        <span class="req-kind ${esc(draft.kind)}">${esc(label)}</span>
        <b>新建</b>
        <span class="caption">在 ${esc(draft.parentId)} 下</span>
        <button class="icon-btn" data-act="req-map-draft-close" aria-label="取消新建">${icon("x", "ico-14")}</button>
      </header>
      <div class="req-map-detail-scroll">
        <div class="req-map-editor-form" data-create="1">
          <div><label for="rmc-title">标题</label><input class="input" id="rmc-title" data-field="title" value="${esc(draft.title || "")}" placeholder="一句话说明价值"></div>
          <div class="req-map-editor-fields">
            <div><label for="rmc-status">状态</label><select class="select" id="rmc-status" data-field="status">${statusOptions}</select></div>
            <div><label for="rmc-owner">负责人</label><input class="input" id="rmc-owner" data-field="owner" value="${esc(draft.owner || "")}"></div>
          </div>
          <div><label for="rmc-summary">摘要</label><textarea class="textarea" id="rmc-summary" rows="2" data-field="summary">${esc(draft.summary || "")}</textarea></div>
          <div><label for="rmc-estimate">工作量</label><input class="input" id="rmc-estimate" data-field="estimate" value="${esc(draft.estimate || "")}" placeholder="例如：2 人日"></div>
          ${draft.kind === "story" ? `<div><label for="rmc-acs">可观察验收（每行一条）</label><textarea class="textarea mono" id="rmc-acs" rows="4" data-field="acs">${esc(draft.acs || "")}</textarea></div>` : ""}
          <div><label for="rmc-body">正文（Markdown）</label><textarea class="textarea mono" id="rmc-body" rows="5" data-field="body">${esc(draft.body || "")}</textarea></div>
          <p class="req-map-editor-note">保存后按现有规则分配编号并写入项目目录；取消不会产生文件。</p>
        </div>
      </div>
      <footer class="req-map-detail-foot">
        <button class="btn sm primary" data-act="req-map-draft-save">保存</button>
        <button class="btn sm" data-act="req-map-draft-close">取消</button>
      </footer>
    </aside>`;
  }

  /** 导图主区：整块是画布 + 右侧编辑面板（新建时复用同一面板），不再是「上导图、下正文」。
   *  UI-CR073：画布支持空白处拖拽平移与 Ctrl/⌘ + 滚轮缩放。 */
  function mapHtml(p, s, data) {
    const st = stateOf(p.id);
    const zoom = s.mapZoom || 1;
    const graph = layout(
      data.vision,
      node => childrenOf(data, node, st.collapsed),
      node => (st.collapsed.has(node.id) ? [] : attachedModelsOf(data, node)),
    );
    /* UI-CR188／CR-189：未关联模型默认收起，只在上方按钮展开后以底部整齐网格展示。 */
    const unlinked = (data.models || []).filter(model => !(model.featureIds || []).length);
    const unlinkedOpen = Boolean(st.unlinkedOpen);
    const selectedVisible = graph.nodes.find(node => node.id === st.selected && !node.displayRoot)
      ?? unlinked.find(model => model.id === st.selected)
      ?? null;
    const paths = graph.edges.map(edge => `<path class="req-map-edge${edge.lantern ? " dashed lantern" : edge.to.kind === "model" ? " dashed" : ""}" d="${edge.lantern ? lanternPath(edge.from, edge.to) : edgePath(edge.from, edge.to)}"/>`).join("");
    const folds = graph.nodes.map(node => foldHtml(node, data, st)).join("");
    const draft = st.draft || null;
    return `<section class="req-map-area" data-mode="map" data-zoom="${zoom}">
      <div class="req-map-controls">
        <b>思维导图</b>
        <button class="btn sm" data-act="req-map-zoom" data-delta="-0.1" aria-label="缩小">−</button>
        <span class="req-map-zoom">${Math.round(zoom * 100)}%</span>
        <button class="btn sm" data-act="req-map-zoom" data-delta="0.1" aria-label="放大">+</button>
        <button class="btn sm" data-act="req-map-reset">重置</button>
        <button class="btn sm" data-act="req-map-fit">适应窗口</button>
        <button class="btn sm" data-act="req-map-all" data-collapse="false">全部展开</button>
        <button class="btn sm" data-act="req-map-all" data-collapse="true">折叠分支</button>
        ${unlinked.length ? `<button class="btn sm req-map-unlinked-toggle${unlinkedOpen ? " on" : ""}" data-act="req-map-toggle-unlinked" aria-expanded="${unlinkedOpen}" aria-controls="req-map-unlinked-panel">${icon("database", "ico-14")}未关联模型 <b class="req-map-count">${unlinked.length}</b></button>` : ""}
        <span class="spacer"></span>
        <span class="caption">空白处拖动平移 · Ctrl+滚轮缩放</span>
        ${data.vision.displayRoot ? "" : `<button class="btn sm" data-act="req-map-add" data-id="${esc(data.vision.id)}" data-kind="epic">${icon("plus", "ico-14")}新增 Epic</button>`}
      </div>
      <div class="req-map-stage">
        <div class="req-map-scroll"><div class="req-map-scaled" style="width:${Math.round(graph.width * zoom)}px;height:${Math.round(graph.height * zoom)}px">
          <div class="req-map-inner" style="width:${graph.width}px;height:${graph.height}px">
            <svg class="req-map-edges" width="${graph.width}" height="${graph.height}" aria-hidden="true">${paths}</svg>
            ${graph.nodes.map(node => nodeHtml(node, data, st)).join("")}
            ${folds}
            ${draft ? draftHtml(draft, graph) : ""}
          </div>
        </div></div>
        ${draft ? draftPanelHtml(draft) : selectedVisible ? detailHtml(selectedVisible) : ""}
      </div>
      ${unlinked.length && unlinkedOpen ? `<div class="req-map-unlinked" id="req-map-unlinked-panel" role="region" aria-label="未关联模型列表">
        <div class="req-map-unlinked-grid">
          ${unlinked.map(model => `<button class="req-map-unlinked-item${st.selected === model.id ? " on" : ""}" data-act="req-map-select-unlinked" data-id="${esc(model.id)}" title="${esc(model.relPath || model.id)}">
            ${icon("database", "ico-14")}<b>${esc(model.modelId || model.id)}</b><span class="ellipsis">${esc(model.title || "")}</span>
          </button>`).join("")}
        </div>
      </div>` : ""}
      <div class="req-map-help">需求实线：${data.vision.displayRoot ? "项目名称" : "Vision"} → Epic → Feature → Story；模型虚线：Feature 下方灯笼式附属悬挂（不是需求子级）。点击节点查看源正文；点击「编辑」后修改需求。</div>
    </section>`;
  }

  /** 当前折叠状态下从根可达（可见）的节点 id 集合（含悬挂模型）。 */
  function visibleNodeIds(data, collapsed) {
    const ids = new Set();
    const walk = node => {
      if (ids.has(node.id)) return;
      ids.add(node.id);
      childrenOf(data, node, collapsed).forEach(walk);
      if (!collapsed.has(node.id)) attachedModelsOf(data, node).forEach(lantern => ids.add(lantern.id));
    };
    walk(data.vision);
    return ids;
  }

  /** 缩放到画布可见范围（导图类产品的标准「适应窗口」）。 */
  function fitToView(projectId) {
    const p = D.projects.find(project => project.id === projectId);
    const data = p && window.RequirementsWorkspace.inventoryById(projectId);
    const canvas = document.querySelector(".req-map-scroll");
    if (!data || !canvas) return;
    const st = stateOf(projectId);
    const graph = layout(
      data.vision,
      node => childrenOf(data, node, st.collapsed),
      node => (st.collapsed.has(node.id) ? [] : attachedModelsOf(data, node)),
    );
    const available = canvas.clientWidth - 48, availableH = canvas.clientHeight - 48;
    if (!graph.width || !graph.height) return;
    const ratio = Math.min(1, Math.min(available / graph.width, availableH / graph.height));
    const zoom = Math.max(0.4, Math.round(ratio * 20) / 20);
    /* 缩放值与折叠状态同属项目级阅读状态，统一放在 requirements-workspace 的 state 里。 */
    const ws = window.RequirementsWorkspace.getState(projectId);
    if (ws) ws.mapZoom = zoom;
  }

  actions["req-map-select"] = el => {
    const st = activeState();
    st.selected = el.dataset.id;
    st.editingId = null;
    st.locate = null;
    UI.render();
  };
  actions["req-map-detail-close"] = () => { const st = activeState(); st.selected = null; st.editingId = null; UI.render(); };
  actions["req-map-select-unlinked"] = el => {
    const st = activeState();
    st.selected = el.dataset.id;
    st.editingId = null;
    st.locate = null;
    UI.render();
  };
  actions["req-map-toggle-unlinked"] = () => {
    const st = activeState();
    const p = D.projects.find(project => project.id === activeProjectId());
    const data = p && window.RequirementsWorkspace.inventoryById(p.id);
    const next = !st.unlinkedOpen;
    st.unlinkedOpen = next;
    if (!next && data && st.selected) {
      const unlinkedSelected = (data.models || []).some(model => model.id === st.selected && !(model.featureIds || []).length);
      if (unlinkedSelected) { st.selected = null; st.editingId = null; }
    }
    UI.render();
  };
  actions["req-map-edit"] = el => { activeState().editingId = el.dataset.id; UI.render(); };
  actions["req-map-edit-cancel"] = () => { activeState().editingId = null; UI.render(); };
  actions["req-map-fit"] = () => { fitToView(store.projectId); UI.render(); };
  actions["req-map-fold"] = el => {
    const st = activeState();
    const p = D.projects.find(project => project.id === activeProjectId());
    const data = p && window.RequirementsWorkspace.inventoryById(p.id);
    const id = el.dataset.id;
    st.collapsed.has(id) ? st.collapsed.delete(id) : st.collapsed.add(id);
    /* UI-CR188：折叠/展开后被隐藏的选中后代作废；被操作节点本身始终自动定位回视口。 */
    if (data && st.selected) {
      const unlinkedSelected = (data.models || []).some(model => model.id === st.selected);
      if (!unlinkedSelected && !visibleNodeIds(data, st.collapsed).has(st.selected)) {
        st.selected = null;
        st.editingId = null;
      }
    }
    st.locate = id;
    UI.render();
  };
  actions["req-map-all"] = el => {
    const st = activeState();
    const p = D.projects.find(project => project.id === activeProjectId());
    const data = p && window.RequirementsWorkspace.inventoryById(p.id);
    if (!data) return;
    st.collapsed = new Set(el.dataset.collapse === "true" ? data.all.filter(node => node.kind !== "vision").map(node => node.id) : []);
    if (st.selected) {
      const unlinkedSelected = (data.models || []).some(model => model.id === st.selected);
      if (!unlinkedSelected && !visibleNodeIds(data, st.collapsed).has(st.selected)) {
        st.selected = null;
        st.editingId = null;
      }
    }
    st.locate = data.vision.id;
    UI.render();
  };
  actions["req-map-add"] = el => {
    const kind = el.dataset.kind || "epic";
    const parent = el.dataset.id || "";
    const p = D.projects.find(project => project.id === activeProjectId());
    const data = p && window.RequirementsWorkspace.inventoryById(p.id);
    /* 合成情景愿景不是真实来源，不在其下新增条目，避免把演示节点当真实父项。 */
    if (data && data.vision.displayRoot && parent === data.vision.id) { UI.toast("项目展示根节点不是需求实体，不能直接新增需求"); return; }
    store.reqMenu = null;
    /* UI-CR073：不弹窗；画布出现占位节点，右侧复用编辑面板（新建态）。 */
    const st = activeState();
    st.selected = null;
    st.draft = { parentId: parent, kind, title: "", owner: D.user?.name || "", status: kind === "story" ? "unconfirmed" : "running", summary: "", estimate: "", acs: "", body: "" };
    UI.render();
    requestAnimationFrame(() => document.getElementById("rmc-title")?.focus());
  };
  /* UI-CR073：右侧编辑面板保存 —— 写回同一份演示数据并刷新文档页签。 */
  actions["req-map-save"] = el => {
    const p = D.projects.find(project => project.id === activeProjectId());
    const data = p && window.RequirementsWorkspace.inventoryById(p.id);
    const node = data && data.all.find(item => item.id === el.dataset.id);
    const form = document.querySelector(".req-map-editor .req-map-editor-form");
    if (!node || !form) return;
    const read = name => form.querySelector(`[data-field="${name}"]`)?.value ?? "";
    const title = read("title").trim();
    if (!title) { UI.toast("标题不能为空"); return; }
    node.title = title;
    node.status = read("status") || node.status;
    node.owner = read("owner").trim();
    node.summary = read("summary").trim();
    node.estimate = read("estimate").trim();
    if (node.kind === "story" || node.kind === "bug") {
      const lines = read("acs").split("\n").map(line => line.trim()).filter(Boolean);
      node.acs = lines.map((line, i) => {
        const hit = /^(AC-[\w-]+)[：:]\s*(.*)$/.exec(line);
        return hit ? { id: hit[1], text: hit[2], state: (node.acs?.[i]?.state) || "pending" } : { id: `AC-${String(i + 1).padStart(2, "0")}`, text: line, state: (node.acs?.[i]?.state) || "pending" };
      });
    }
    const bodyText = read("body");
    if (node.body != null) node.body = bodyText; else if (node.content != null) node.content = bodyText; else node.markdown = bodyText;
    node.updated = "刚刚";
    activeState().editingId = null;
    UI.toast("已保存 " + node.id);
    UI.render();
  };
  actions["req-map-cancel"] = () => {
    /* 取消不改数据；重新渲染即丢弃面板内未保存输入。 */
    UI.render();
  };
  actions["req-map-draft-save"] = () => {
    const st = activeState();
    if (!st.draft) return;
    const form = document.querySelector(".req-map-editor .req-map-editor-form[data-create]");
    if (!form) return;
    const read = name => form.querySelector(`[data-field="${name}"]`)?.value ?? "";
    const title = read("title").trim();
    if (!title) { UI.toast("标题不能为空"); return; }
    const kind = st.draft.kind;
    /* 编号沿用现有 nextId 规则（见 main.js），在演示数据里追加实体。 */
    const prefix = kind === "epic" ? "EPIC-" : kind === "feature" ? "FEAT-" : "STORY-";
    const nums = D.requirements.filter(r => r.kind === kind).map(r => parseInt(String(r.id).replace(/\D+/g, ""), 10) || 0);
    let n = Math.max(0, ...nums) + 1;
    let id = prefix + String(n).padStart(kind === "epic" ? 2 : 3, "0");
    while (D.requirements.some(r => r.id === id)) { n++; id = prefix + String(n).padStart(kind === "epic" ? 2 : 3, "0"); }
    const acLines = kind === "story" ? read("acs").split("\n").map(line => line.trim()).filter(Boolean) : [];
    D.requirements.push({
      id, kind, project: activeProjectId(), parent: st.draft.parentId || undefined, title,
      summary: read("summary").trim(), owner: read("owner").trim(), estimate: read("estimate").trim(),
      status: read("status") || (kind === "story" ? "unconfirmed" : "running"),
      updated: "刚刚", deps: [], tests: "未执行", hash: "req 草稿 · design —",
      body: read("body"),
      acs: kind === "story" ? acLines.map((text, i) => ({ id: `AC-${String(i + 1).padStart(2, "0")}`, text, state: "pending" })) : undefined,
      cli: kind === "story" ? "claude" : undefined, model: kind === "story" ? "tierflow-lite" : undefined,
    });
    st.draft = null;
    st.selected = id;
    st.editingId = null;
    UI.toast("已创建 " + id + "：" + title);
    UI.render();
  };
  actions["req-map-draft-close"] = () => {
    activeState().draft = null;
    UI.render();
  };
  actions["req-map-open-doc"] = el => {
    const p = D.projects.find(project => project.id === activeProjectId());
    if (!p) return;
    window.RequirementsWorkspace.getState(p.id).mode = "document";
    window.RequirementsWorkspace.openNode(p.id, el.dataset.kind, el.dataset.id);
  };
  actions["req-map-open-model"] = el => {
    const p = D.projects.find(project => project.id === activeProjectId());
    const data = p && window.RequirementsWorkspace.inventoryById(p.id);
    const model = data && data.models.find(node => node.id === (el.dataset.modelId || el.dataset.id) && node.kind === "model");
    if (!model) { UI.toast("模型源未提供"); return; }
    UI.toast("模型文档：" + (model.relPath || model.id) + "（设计夹具，无真实文件读取）");
  };

  /** UI-CR188：折叠/展开后把被操作节点滚动定位到画布可视区中央。 */
  function locateSelected() {
    const st = activeState();
    if (!st.locate) return;
    const target = document.querySelector(`.req-map-node[data-node-id="${CSS.escape(st.locate)}"]`);
    const canvas = document.querySelector(".req-map-scroll");
    if (!target || !canvas) return;
    const scaled = target.closest(".req-map-scaled");
    const zoom = scaled && scaled.style.width ? parseFloat(scaled.style.width) / parseFloat(target.closest(".req-map-inner").style.width || "1") : 1;
    canvas.scrollTo({
      left: Math.max(0, target.offsetLeft * zoom - canvas.clientWidth / 2 + target.offsetWidth * zoom / 2),
      top: Math.max(0, target.offsetTop * zoom - canvas.clientHeight / 2 + target.offsetHeight * zoom / 2)
    });
    const ws = window.RequirementsWorkspace.getState(activeProjectId());
    if (ws) ws.mapScroll = [canvas.scrollLeft, canvas.scrollTop];
    st.locate = null;
  }

  /* ---------- UI-CR073：画布拖拽平移与 Ctrl/⌘ + 滚轮缩放 ---------- */
  /* 只在画布空白处（未命中节点卡、折叠点、占位）开始平移，避免抢走节点点击。
     位移小于 PAN_THRESHOLD 视为点击，不改变选中与折叠状态。 */
  const PAN_THRESHOLD = 4;
  let pan = null;

  function interactiveTarget(el) {
    return Boolean(el.closest(".req-map-node, .req-map-foldpoint, .req-map-detail, a, input, textarea, select, .req-map-controls"));
  }
  function currentCanvas() { return document.querySelector(".req-workspace .req-map-scroll"); }

  document.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    const canvas = currentCanvas();
    if (!canvas || !canvas.contains(e.target)) return;
    if (interactiveTarget(e.target)) return;
    pan = {
      canvas,
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      left: canvas.scrollLeft,
      top: canvas.scrollTop,
      moved: false,
    };
    canvas.setPointerCapture?.(e.pointerId);
  }, true);

  document.addEventListener("pointermove", e => {
    if (!pan || pan.id !== e.pointerId) return;
    const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
    if (!pan.moved && Math.abs(dx) < PAN_THRESHOLD && Math.abs(dy) < PAN_THRESHOLD) return;
    if (!pan.moved) { pan.moved = true; pan.canvas.classList.add("is-panning"); }
    pan.canvas.scrollLeft = pan.left - dx;
    pan.canvas.scrollTop = pan.top - dy;
    /* 平移同步到阅读状态，切换模式回来保持位置。 */
    const ws = window.RequirementsWorkspace.getState(activeProjectId());
    if (ws) ws.mapScroll = [pan.canvas.scrollLeft, pan.canvas.scrollTop];
  }, true);

  function endPan(e) {
    if (!pan || (e && pan.id !== e.pointerId)) return;
    const canvas = pan.canvas;
    if (pan.moved) {
      canvas.classList.remove("is-panning");
      /* 平移结束后的点击不应再触发节点选中。 */
      canvas.addEventListener("click", swallow, { capture: true, once: true });
    }
    try { if (canvas.hasPointerCapture?.(pan.id)) canvas.releasePointerCapture(pan.id); } catch (_) { /* 已释放 */ }
    pan = null;
  }
  function swallow(e) { e.stopPropagation(); e.preventDefault(); }
  document.addEventListener("pointerup", endPan, true);
  document.addEventListener("pointercancel", endPan, true);

  /* Ctrl／⌘ + 滚轮：以画布中心为锚点缩放；不按修饰键保持原生纵向滚动。 */
  document.addEventListener("wheel", e => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const canvas = currentCanvas();
    if (!canvas || !canvas.contains(e.target)) return;
    e.preventDefault();
    const s = window.RequirementsWorkspace.getState(activeProjectId());
    if (!s) return;
    const before = s.mapZoom || 1;
    const delta = e.deltaY > 0 ? -0.1 : 0.1;
    const next = Math.max(0.5, Math.min(1.8, Math.round((before + delta) * 10) / 10));
    if (next === before) return;
    /* 记录指针相对内容的比例位置，缩放后回滚到同一处。 */
    const rect = canvas.getBoundingClientRect();
    const px = (e.clientX - rect.left) / Math.max(1, rect.width);
    const py = (e.clientY - rect.top) / Math.max(1, rect.height);
    const scrollX = canvas.scrollLeft, scrollY = canvas.scrollTop;
    s.mapZoom = next;
    s.mapScroll = [0, 0];
    UI.render();
    requestAnimationFrame(() => {
      const after = currentCanvas();
      if (!after) return;
      after.scrollLeft = (scrollX + px * rect.width) * (next / before) - px * rect.width;
      after.scrollTop = (scrollY + py * rect.height) * (next / before) - py * rect.height;
      s.mapScroll = [after.scrollLeft, after.scrollTop];
    });
  }, { capture: true, passive: false });

  window.RequirementsMindmap = Object.freeze({
    version: "UI-CR066-v3.1",
    mapHtml,
    locateSelected
  });
})();
