/* UI-CR233 · 三套内建模板的新编排适配设计，仅为可操作静态预览。 */
(function () {
  const query = new URLSearchParams(location.search);
  const same = (value) => JSON.parse(JSON.stringify(value));
  const field = (id, name = id, type = 'string', required = true) => ({
    id,
    name,
    type,
    required,
  });
  const jsonPort = (id, name, alias, fields, options = {}) => ({
    id,
    name,
    alias,
    kind: 'json',
    purpose: 'intermediate',
    required: true,
    fields,
    ...options,
  });
  const docPort = (id, name, alias, purpose = 'intermediate', options = {}) => ({
    id,
    name,
    alias,
    kind: 'document',
    purpose,
    required: true,
    format: options.format || 'Markdown',
    location: purpose === 'final' ? 'project' : 'run',
    path: purpose === 'final' ? 'docs/output/' + name : '中间文档/' + name,
    ...options,
  });
  const memoryPort = (id, layers, options = {}) => ({
    id,
    name: '运行分层记忆',
    alias: 'working_memory',
    kind: 'memory',
    purpose: 'handoff',
    required: true,
    layers,
    ...options,
  });
  const ref = (nodeId, portId, fieldId) => ({ nodeId, portId, ...(fieldId ? { fieldId } : {}) });
  const input = (id, alias, kind, source, options = {}) => ({
    id,
    alias,
    kind,
    sources: [source],
    required: options.required !== false,
    read: kind === 'json' ? 'value' : 'on_demand',
    aggregation: 'single',
    ...options,
  });
  const task = (id, title, x, y, prompt, inputs = [], ports = [], extra = {}) => ({
    id,
    kind: 'task',
    title,
    x,
    y,
    prompt,
    inputs,
    ports,
    files: [],
    cli: 'Codex',
    effort: '项目默认',
    ...extra,
  });
  const review = (id, title, x, y, prompt, inputs, ports, extra = {}) => ({
    ...task(id, title, x, y, prompt, inputs, ports, extra),
    kind: 'review',
  });
  const event = (id, kind, title, x, y, ports = [], extra = {}) => ({
    id,
    kind,
    title,
    x,
    y,
    inputs: [],
    ports,
    ...extra,
  });
  const gateway = (id, title, x, y, extra = {}) => ({
    id,
    kind: 'gateway',
    title,
    x,
    y,
    inputs: [],
    ports: [],
    ...extra,
  });
  const edge = (id, from, to, extra = {}) => ({ id, from, to, ...extra });

  function forwardGraph() {
    const start = event('start', 'start', '开始', 349, 22, [
      jsonPort('request', '本次目标', 'request', [field('text')]),
    ]);
    const prepare = task(
      'prepare',
      '理解需求与设计',
      229,
      92,
      '根据 {{goal}} 和项目约束确认范围、依赖与验收条件。',
      [input('goal', 'goal', 'json', ref('start', 'request', 'text'))],
      [
        jsonPort('requirements', '需求摘要', 'requirements', [
          field('summary'),
          field('constraint_count', 'constraint_count', 'number'),
        ]),
        memoryPort('context', ['10-requirements', '90-handoffs']),
      ],
    );
    const work = task(
      'work',
      '实现任务',
      229,
      204,
      '依据 {{requirements}} 完成本次实现，记录修改、证据和未解决项。',
      [input('requirements', 'requirements', 'json', ref('prepare', 'requirements')), input('context', 'context', 'memory', ref('prepare', 'context'), { layers: ['10-requirements', '90-handoffs'] })],
      [
        jsonPort('implementation', '实现结果', 'implementation', [
          field('status'),
          field('changed_files', 'changed_files', 'number'),
        ]),
        docPort('implementation_note', '实现记录.md', 'implementation_note'),
        memoryPort('context', ['30-designs', '90-handoffs']),
      ],
    );
    const verify = task(
      'verify',
      '验证结果',
      229,
      316,
      '运行适用范围测试，回写 {{implementation}} 与实现记录；缺少验证证据时不得通过。',
      [input('implementation', 'implementation', 'json', ref('work', 'implementation')), input('implementation_note', 'implementation_note', 'document', ref('work', 'implementation_note'))],
      [
        jsonPort('verification', '验证结论', 'verification', [
          field('passed', 'passed', 'boolean'),
          field('evidence_count', 'evidence_count', 'number'),
        ]),
        docPort('verification_report', '验证报告.md', 'verification_report', 'final'),
        memoryPort('context', ['40-acceptance', '90-handoffs']),
      ],
    );
    const reviewNode = review(
      'review-result',
      '独立评审结果',
      229,
      428,
      '独立复核 {{verification}} 与 {{verification_report}}，返回 passed、issue_count 与问题证据。',
      [input('verification', 'verification', 'json', ref('verify', 'verification')), input('verification_report', 'verification_report', 'document', ref('verify', 'verification_report'))],
      [
        jsonPort('review_result', '评审结论', 'review_result', [
          field('passed', 'passed', 'boolean'),
          field('issue_count', 'issue_count', 'number'),
          field('verdict'),
        ]),
        docPort('review_report', '独立评审报告.md', 'review_report', 'final'),
        memoryPort('context', ['20-review', '90-handoffs']),
      ],
      { rule: 'all_pass', rounds: 1 },
    );
    return {
      direction: 'forward',
      builtinKey: 'forward',
      builtinRevision: 5,
      nodes: [
        start,
        prepare,
        work,
        verify,
        reviewNode,
        gateway('review-gate', '评审是否通过？', 354, 544),
        event('end', 'end', '结束', 358, 650),
      ],
      edges: [
        edge('e-start-prepare', 'start', 'prepare'),
        edge('e-prepare-work', 'prepare', 'work'),
        edge('e-work-verify', 'work', 'verify'),
        edge('e-verify-review', 'verify', 'review-result'),
        edge('e-review-gate', 'review-result', 'review-gate'),
        edge('e-gate-end', 'review-gate', 'end', { fallback: true, label: '其余情况' }),
        edge('e-gate-return', 'review-gate', 'work', {
          kind: 'return',
          label: '评审未通过，退回实现',
          source: ref('review-result', 'review_result', 'passed'),
          expectedType: 'boolean',
          op: 'eq',
          value: 'false',
          maxReturns: 3,
        }),
      ],
    };
  }

  function reverseGraph() {
    const start = event('start', 'start', '开始', 393, 20, [
      jsonPort('scope', '逆向范围', 'reverse_scope', [field('mode'), field('project_id')]),
    ]);
    const scan = task(
      'scan',
      '① 画像与入口账本',
      354,
      104,
      '读取宿主冻结源码，生成 surface_inventory；保留完整分母、未核原因与证据坐标。',
      [input('scope', 'scope', 'json', ref('start', 'scope'))],
      [
        jsonPort('surface_inventory', '入口账本', 'surface_inventory', [
          field('status'),
          field('surface_count', 'surface_count', 'number'),
          field('unresolved_count', 'unresolved_count', 'number'),
        ]),
        docPort('manifest', '入口账本.json', 'entry_manifest', 'intermediate', { format: 'JSON' }),
        memoryPort('context', ['00-scan', '90-handoffs']),
      ],
    );
    const evidence = [
      ['interaction', '② 交互取证', 16],
      ['service', '② 服务取证', 334],
      ['integration', '② 数据与集成取证', 652],
    ].map(([facet, title, x]) =>
      task(
        'evidence-' + facet,
        title,
        x,
        210,
        '对分配的 ' + facet + ' 入口逐项取证；保持 surfaceId、证据与处置账本可回查。',
        [input('inventory', 'inventory', 'json', ref('scan', 'surface_inventory')), input('manifest', 'manifest', 'document', ref('scan', 'manifest'))],
        [
          jsonPort('capability_shard', '能力分片', 'capability_shard', [
            field('status'),
            field('covered_count', 'covered_count', 'number'),
            field('partial_count', 'partial_count', 'number'),
          ]),
          docPort('evidence_pages', '取证分页.json', 'evidence_pages', 'intermediate', { format: 'JSON' }),
          memoryPort('context', ['00-scan', '90-handoffs']),
        ],
        { reverseFacet: facet, parallelGroup: 'reverse-evidence' },
      ),
    );
    const extract = task(
      'extract',
      '③ 自动对账并写入需求树',
      354,
      318,
      '统一归并 E/F/S/AC；宿主强校验、自动登记，并生成原创与更新回执。',
      [],
      [
        jsonPort('requirements_receipt', '登记回执', 'requirements_receipt', [
          field('status'),
          field('created_count', 'created_count', 'number'),
          field('updated_count', 'updated_count', 'number'),
          field('conflict_count', 'conflict_count', 'number'),
        ]),
        docPort('requirements_candidate', '需求候选与映射.json', 'requirements_candidate', 'intermediate', { format: 'JSON' }),
        memoryPort('context', ['10-requirements', '90-handoffs']),
      ],
      {
        ioMode: 'host',
        hostMode: true,
        hostInputs: ['入口账本与三槽完整有效分页', '冻结源码证据与 hash', '宿主已有需求基线'],
        rawContract: '模型提交 requirements_candidate；宿主校验父链、引用、分页和 hash 后自动登记，原始模型输出不被下游普通 I/O 改写。',
      },
    );
    const fork = {
      id: 'documents-fork',
      kind: 'parallel',
      title: '④ 并行生成追踪资料',
      x: 450,
      y: 426,
      inputs: [],
      ports: [],
    };
    const docs = [
      ['prd', 'PRD 资料', 0, 'PRD', '业务目标、范围、流程、规则、权限与 Story／AC 引用。'],
      ['lld', 'LLD 资料', 256, 'LLD', '架构、模块、接口契约、失败处理与既有实现／建议边界。'],
      ['db', 'DB 资料', 512, 'DB', '实体字段、关系、约束、迁移；无持久化设计时保留不适用依据。'],
      ['ui', 'UI 资料', 768, 'UI', '页面、导航与正常／空／错误／无权限状态；无前端时保留不适用依据。'],
    ].map(([id, title, x, label, description]) =>
      task(
        id,
        title,
        Number(x),
        532,
        '按宿主提供的已登记需求、证据和回补任务生成 ' + label + ' 资料。',
        [],
        [
          docPort('document', label + '-设计资料.' + (id === 'ui' ? 'html' : 'md'), id + '_document', 'final', {
            format: id === 'ui' ? 'HTML' : 'Markdown',
            required: id === 'prd' || id === 'lld',
            description,
          }),
          jsonPort('document_receipt', '宿主封存回执', id + '_receipt', [
            field('status'),
            field('content_hash'),
            field('not_applicable', 'not_applicable', 'boolean', false),
          ], { required: false }),
          memoryPort('context', ['30-designs', '90-handoffs']),
        ],
        {
          ioMode: 'host',
          hostMode: true,
          hostInputs: ['已自动登记需求树与回读回执', '冻结源码证据与本分类回补任务'],
          rawContract: `模型提交 ${label} 文档正文；宿主在限定目录写入并回读，成功后生成独立只读产物投影。`,
        },
      ),
    );
    const join = {
      id: 'documents-merge',
      kind: 'join',
      title: '设计资料汇聚',
      x: 354,
      y: 638,
      inputs: [],
      ports: [],
    };
    const score = task(
      'score',
      '⑤ 评分并写入台账',
      354,
      720,
      '只对宿主封存的已登记 E/F/S 材料评分，不修改需求；缺失或非法项由宿主记为未评分。',
      [],
      [
        jsonPort('score_summary', '评分投影', 'score_summary', [
          field('status'),
          field('target_count', 'target_count', 'number'),
          field('scored_count', 'scored_count', 'number'),
          field('invalid_count', 'invalid_count', 'number'),
        ]),
        memoryPort('context', ['20-review', '90-handoffs']),
      ],
      {
        ioMode: 'host',
        hostMode: true,
        hostInputs: ['已登记 Epic／Feature／Story 的只读回读材料', '宿主确定性可证性与覆盖账本'],
        rawContract: '模型返回评分 JSON；宿主校验 ID、字段、重复项并写只读评分台账。下游只看到宿主整理后的状态与计数，不改写原始评分。',
      },
    );
    const edges = [
      edge('e-start-scan', 'start', 'scan'),
      ...evidence.flatMap((node) => [edge('e-scan-' + node.id, 'scan', node.id), edge('e-' + node.id + '-extract', node.id, 'extract')]),
      edge('e-extract-fork', 'extract', 'documents-fork'),
      ...docs.map((node) => edge('e-fork-' + node.id, 'documents-fork', node.id)),
      ...docs.map((node) => edge('e-' + node.id + '-join', node.id, 'documents-merge')),
      edge('e-join-score', 'documents-merge', 'score'),
      edge('e-score-end', 'score', 'end'),
    ];
    return {
      direction: 'reverse',
      builtinKey: 'reverse',
      builtinRevision: 9,
      nodes: [start, scan, ...evidence, extract, fork, ...docs, join, score, event('end', 'end', '结束', 358, 824)],
      edges,
    };
  }

  function refactorGraph() {
    const start = event('start', 'start', '开始', 420, 20, [
      jsonPort('analysis_scope', '分析范围', 'analysis_scope', [field('scope'), field('fingerprint')]),
    ]);
    const baseline = task(
      'baseline',
      '业务范围与流程基线',
      389,
      102,
      '记录工作树指纹、业务角色、流程交接、规则来源与未核范围。',
      [input('scope', 'scope', 'json', ref('start', 'analysis_scope'))],
      [
        jsonPort('business_baseline', '流程基线', 'business_baseline', [
          field('fingerprint'),
          field('flow_count', 'flow_count', 'number'),
          field('unknown_rule_count', 'unknown_rule_count', 'number'),
        ]),
        memoryPort('context', ['00-scan', '10-requirements', '90-handoffs']),
      ],
    );
    const design = task(
      'design',
      '流程设计分析',
      229,
      214,
      '从业务规则、确认、更正、对账和责任边界分析设计矛盾与反证。',
      [input('baseline', 'baseline', 'json', ref('baseline', 'business_baseline'))],
      [
        jsonPort('design_findings', '设计问题候选', 'design_findings', [
          field('finding_count', 'finding_count', 'number'),
          field('coverage'),
        ]),
        memoryPort('context', ['30-designs', '90-handoffs']),
      ],
      { parallelGroup: 'refactor-assessment-analysis' },
    );
    const defects = task(
      'defects',
      '业务结果与异常闭环分析',
      609,
      214,
      '沿正常、失败、重试、部分成功和恢复路径核查跨阶段交接及业务承诺。',
      [input('baseline', 'baseline', 'json', ref('baseline', 'business_baseline'))],
      [
        jsonPort('defect_findings', '异常闭环候选', 'defect_findings', [
          field('finding_count', 'finding_count', 'number'),
          field('coverage'),
        ]),
        memoryPort('context', ['20-review', '90-handoffs']),
      ],
      { parallelGroup: 'refactor-assessment-analysis' },
    );
    const merge = task(
      'merge',
      '业务根因汇总与定向补充',
      389,
      326,
      '合并两路业务分析，按根因去重；退回时只补充指定证据并延续同一快照。',
      [input('design_findings', 'design_findings', 'json', ref('design', 'design_findings')), input('defect_findings', 'defect_findings', 'json', ref('defects', 'defect_findings'))],
      [
        jsonPort('report_sections', '九章正文', 'report_sections', [
          field('coverage'),
          field('section_count', 'section_count', 'number'),
          field('supplement_count', 'supplement_count', 'number'),
        ]),
        memoryPort('context', ['30-designs', '90-handoffs']),
      ],
    );
    const report = task(
      'report',
      '完整报告组装与受管保存',
      389,
      438,
      '宿主组装九章完整 Markdown，写入受管目录并回读，不调用模型写源码。',
      [],
      [
        docPort('assessment_report', '业务流程重大问题评估报告.md', 'assessment_report', 'final'),
        jsonPort('report_receipt', '报告封存回执', 'report_receipt', [
          field('status'),
          field('report_version', 'report_version', 'number'),
          field('content_hash'),
        ]),
        memoryPort('context', ['30-designs', '40-acceptance', '90-handoffs']),
      ],
      {
        ioMode: 'host',
        hostMode: true,
        hostInputs: ['业务根因汇总、已有材料与明确失败状态', '同一冻结工作树指纹'],
        rawContract: '模型不直接写源码；宿主保存、回读并封存报告原件，再发布独立文档端口与回执投影。',
      },
    );
    const score = task(
      'score',
      '报告评分（非阻断）',
      389,
      550,
      '只评价宿主发布的报告。低分、缺证和评分失败都不扣留正文、不请求重构。',
      [],
      [
        jsonPort('score_projection', '评分与补充判断', 'score_projection', [
          field('status'),
          field('total_score', 'total_score', 'number', false),
          field('scored_dimension_count', 'scored_dimension_count', 'number'),
          field('continue', 'continue', 'boolean'),
        ]),
      ],
      {
        ioMode: 'host',
        hostMode: true,
        hostInputs: ['宿主已发布的完整报告正文、版本与指纹', '宿主校验后的五维评分 JSON'],
        rawContract: '模型返回评分 JSON；宿主校验、归档并派生 continue。低分或评分失败只记状态，不扣留报告，也不伪造分数。',
      },
    );
    return {
      direction: 'forward',
      builtinKey: 'refactor-assessment',
      builtinRevision: 2,
      nodes: [
        start,
        baseline,
        design,
        defects,
        merge,
        report,
        score,
        gateway('supplement-gate', '是否结束定向补充？', 434, 660),
        event('end', 'end', '结束', 438, 766),
      ],
      edges: [
        edge('e-start-baseline', 'start', 'baseline'),
        edge('e-baseline-design', 'baseline', 'design'),
        edge('e-baseline-defects', 'baseline', 'defects'),
        edge('e-design-merge', 'design', 'merge'),
        edge('e-defects-merge', 'defects', 'merge'),
        edge('e-merge-report', 'merge', 'report'),
        edge('e-report-score', 'report', 'score'),
        edge('e-score-gate', 'score', 'supplement-gate'),
        edge('e-gate-end', 'supplement-gate', 'end', { fallback: true, label: '补充完成或达到上限' }),
        edge('e-gate-return', 'supplement-gate', 'merge', {
          kind: 'return',
          label: 'continue = false，定向补充',
          source: ref('score', 'score_projection', 'continue'),
          expectedType: 'boolean',
          op: 'eq',
          value: 'false',
          maxReturns: 2,
        }),
      ],
    };
  }

  const definitions = {
    forward: forwardGraph(),
    reverse: reverseGraph(),
    refactor: refactorGraph(),
  };
  const labels = {
    forward: '正向开发',
    reverse: '逆向整理',
    refactor: '重构前重大问题分析',
  };
  const revisions = { forward: 5, reverse: 9, refactor: 2 };
  const states = Object.fromEntries(
    Object.entries(definitions).map(([key, graph]) => [key, { draft: same(graph), saved: same(graph) }]),
  );
  let activeTemplate =
    query.get('template') === 'reverse'
      ? 'reverse'
      : query.get('template') === 'refactor'
        ? 'refactor'
        : query.get('scene') === 'reverse-host'
          ? 'reverse'
          : query.get('scene') === 'refactor-host' || query.get('scene') === 'refactor-return'
            ? 'refactor'
            : 'forward';
  let hostTab = 'outputs';
  let hostPort = 'document_receipt';

  const baseRenderGraph = renderGraph;
  renderGraph = function renderTemplateGraph() {
    baseRenderGraph();
    for (const element of document.querySelectorAll('[data-node]')) {
      const current = node(element.dataset.node);
      if (!FlowIO.templateContract.hostNode(current)) continue;
      element.classList.add('host-node');
      const information = element.querySelector('.node-text small');
      if (information)
        information.textContent = `宿主输入 · ${current.ports.length} 个投影端口`;
      element.insertAdjacentHTML(
        'beforeend',
        `<span class="host-corner" title="宿主校验后生成只读投影">${icon('scope')}宿主</span>`,
      );
    }
    for (const element of document.querySelectorAll('[data-edge]')) {
      const current = connector(element.dataset.edge);
      if (current?.kind !== 'return') continue;
      element.classList.add('return-edge');
      const sourceBox = visualBox(node(current.from));
      const targetBox = visualBox(node(current.to));
      const corridorX = Math.max(18, Math.min(sourceBox.x, targetBox.x) - 54);
      const sourceY = sourceBox.y + sourceBox.h / 2;
      const targetY = targetBox.y + targetBox.h / 2;
      const returnPath = `M${sourceBox.x} ${sourceY} H${corridorX} V${targetY} H${targetBox.x}`;
      element.querySelectorAll('path').forEach((path) => path.setAttribute('d', returnPath));
      const tag = element.querySelector('.edge-tag');
      if (tag) {
        const width = Number(tag.querySelector('rect')?.getAttribute('width')) || 110;
        tag.setAttribute('transform', `translate(${Math.max(5, corridorX - width - 4)},${targetY - 14})`);
      }
    }
  };

  function hostInputs(n) {
    return n.hostInputs || [];
  }

  function hostInputPanel(n) {
    return `<div class="host-mode-banner">${icon('scope')}<span><b>宿主输入，保持专用合同</b><small>此节点不经过普通 I/O 装配。宿主仍按当前版本冻结、校验并封存原件。</small></span>${badge('只读')}</div>
      <h4>本次运行由宿主提供</h4>
      <div class="host-input-list">${hostInputs(n)
        .map(
          (item, index) =>
            `<div><span>${String(index + 1).padStart(2, '0')}</span><b>${esc(item)}</b><small>精确版本、hash 与读取回执由运行记录绑定</small></div>`,
        )
        .join('')}</div>
      <p class="hint">宿主材料不可读、hash 失效或分页不完整时，节点暂停或进入专用失败状态，不把缺失输入当成空值。</p>`;
  }

  function hostPromptPanel(n) {
    return `<div class="host-mode-banner prompt">${icon('edit')}<span><b>模型专用提示词保留</b><small>一键优化只整理可编辑提示词，不改变宿主校验合同、文件位置和评分规则。</small></span></div>
      <label>节点提示词<textarea id="hostPrompt" class="scroll" readonly rows="14">${esc(n.prompt)}</textarea></label>
      <button class="add" id="optimizeHost">${icon('spark')}一键优化提示词</button>
      <h4>固定运行合同</h4>
      <p class="host-contract-copy">${esc(n.rawContract || '宿主校验原始交付并生成独立只读投影；原节点输出不被覆盖。')}</p>`;
  }

  function hostOutputPanel(n) {
    const selected = n.ports.find((port) => port.id === hostPort) || n.ports[0];
    return `<div class="host-mode-banner">${icon('scope')}<span><b>宿主输出投影</b><small>模型与宿主专用结果先完成校验、封存；下游只消费这次运行的不可变投影。</small></span>${badge('原输出不改写')}</div>
      <div class="projection-flow">
        <div><span>模型原始交付</span><b>${esc(n.rawContract ? '按节点专用合同' : '结构化结果')}</b><small>保留原文、报告或回执</small></div>
        ${icon('arrow')}
        <div class="projected"><span>宿主封存</span><b>${esc(n.kind === 'task' ? n.title : '节点结果')}</b><small>hash · 版本 · 回读回执</small></div>
        ${icon('arrow')}
        <div><span>运行产物投影</span><b>${esc(selected?.name || '已声明端口')}</b><small>供下游输入与条件读取</small></div>
      </div>
      <h4>可供下游使用的端口</h4>
      <div class="host-port-list">${n.ports
        .map(
          (port) =>
            `<button type="button" data-host-port="${port.id}" class="${selected?.id === port.id ? 'on' : ''}">${tone(port.kind)}<span><b>${esc(port.name)}</b><small>${esc(port.alias)} · ${port.kind === 'json' ? port.fields.length + ' 个字段' : port.kind === 'memory' ? layerNames(port.layers) : port.format || '文档'}${port.required ? ' · 必需' : ' · 可选'}</small></span>${badge('宿主投影', 'final')}</button>`,
        )
        .join('')}</div>
      ${
        selected
          ? `<section class="host-port-detail"><header><span>${tone(selected.kind)}<b>${esc(selected.name)}</b></span>${badge(selected.required ? '要求必需' : '允许不适用', selected.required ? 'intermediate' : 'soft')}</header>
            <dl><dt>引用名</dt><dd><code>${esc(selected.alias)}</code></dd><dt>用途</dt><dd>${purposeLabels[selected.purpose]}</dd><dt>来源</dt><dd>宿主从已校验原件与回执派生</dd><dt>下游</dt><dd>输入绑定、网关条件与结束交付清单</dd></dl>
            ${
              selected.kind === 'json'
                ? `<div class="schema"><div class="schema-row labels"><span>字段名</span><span>类型</span><span>必需</span><span></span></div>${selected.fields
                    .map(
                      (item) =>
                        `<div class="schema-row"><input value="${esc(item.name)}" readonly><select disabled><option>${esc(item.type)}</option></select><label class="check"><input type="checkbox" ${item.required ? 'checked' : ''} disabled></label><span></span></div>`,
                    )
                    .join('')}</div><p class="hint">JSON 字段可用于下游替换变量和类型化分支条件；字段含义由宿主回执确定，模型不能自报成功。</p>`
                : selected.kind === 'memory'
                  ? `<div class="layer-chips">${selected.layers.map((layer) => `<span class="badge memory">${esc(FlowIO.layers.find((item) => item.id === layer)?.title || layer)}</span>`).join('')}</div><p class="hint">只投影本次运行内宿主已封存的层级；不晋升为项目或个人长期记忆。</p>`
                  : `<div class="receipt"><span>格式</span><b>${esc(selected.format)}</b><span>位置</span><b>${esc(selected.path)}</b><span>发布证明</span><b>写入与回读均成功后才可消费</b></div>`
            }
          </section>`
          : ''
      }
      <div class="host-lock">${icon('scope')}${esc(n.rawContract || '宿主合同锁定')}</div>`;
  }

  function renderHostInspector(n, keepPosition) {
    const position = keepPosition ? $('#inspectorBody')?.scrollTop : 0;
    if (!['inputs', 'prompt', 'outputs'].includes(hostTab)) hostTab = 'outputs';
    const body =
      hostTab === 'inputs' ? hostInputPanel(n) : hostTab === 'prompt' ? hostPromptPanel(n) : hostOutputPanel(n);
    $('#inspector').innerHTML = `<header class="inspector-head">
      <span class="host-icon">${icon('scope')}</span><h2 title="${esc(n.title)}">${esc(n.title)}</h2>${badge('宿主专用合同', 'final')}
      <span class="grow"></span><button class="icon" id="hideInspector" aria-label="收起配置">${icon('right')}</button>
    </header>
    <div class="tabs host-tabs">${[
      ['inputs', '输入', hostInputs(n).length],
      ['prompt', '提示词', null],
      ['outputs', '输出', n.ports.length],
    ]
      .map(
        ([key, title, count]) =>
          `<button type="button" data-host-tab="${key}" aria-pressed="${hostTab === key}">${title}${count == null ? '' : ` <span>${count}</span>`}</button>`,
      )
      .join('')}</div>
    <div id="inspectorBody" class="scroll"><div class="error" id="selectionErrors" role="alert" hidden></div>${body}</div>
    <footer class="inspector-foot"><span class="host-foot-state">${icon('scope')}只读宿主合同</span><span class="grow"></span><small>保存模板后生效</small></footer>`;
    showIssues(check());
    if (position) $('#inspectorBody').scrollTop = position;
  }

  function renderReturnInspector(e) {
    const from = node(e.from);
    const to = node(e.to);
    $('#inspector').innerHTML = `<header class="inspector-head">
      <span class="return-icon">${icon('cycle')}</span><h2>退回条件</h2>${badge('受限退回边')}
      <span class="grow"></span><button class="icon" id="hideInspector" aria-label="收起配置">${icon('right')}</button>
    </header>
    <div id="inspectorBody" class="scroll">
      <div class="error" id="selectionErrors" role="alert" hidden></div>
      <div class="return-banner">${icon('cycle')}<span><b>条件满足时返回责任节点</b><small>原始运行与产物保留，返回次数由运行账本累计；达到上限后沿非退回路径继续。</small></span></div>
      <section class="return-condition">${conditionPanel(e)}</section>
      <div class="return-policy"><span>责任节点</span><b>${esc(to.title)}</b><span>最多退回</span><b>${e.maxReturns || 2} 次</b><span>达到上限</span><b>保持原问题并继续</b></div>
      <p class="hint">退回线不是普通依赖环。平台只允许网关的一条类型化退回出线，字段缺失、类型变化或来源失效时暂停判断。</p>
    </div>
    <footer class="inspector-foot"><button id="deleteEdge" class="text-link danger">${icon('delete')}删除连线</button><span class="grow"></span><small>保存模板后生效</small></footer>`;
    showIssues(check());
  }

  const baseRenderInspector = renderInspector;
  renderInspector = function renderTemplateInspector(keepPosition = false) {
    const current = selected.type === 'node' ? node(selected.id) : null;
    const currentEdge = selected.type === 'edge' ? connector(selected.id) : null;
    if (current && FlowIO.templateContract.hostNode(current)) return renderHostInspector(current, keepPosition);
    if (currentEdge?.kind === 'return') return renderReturnInspector(currentEdge);
    return baseRenderInspector(keepPosition);
  };

  function updateTemplateChrome() {
    $('#templateTitle').textContent = labels[activeTemplate];
    $('#templateRevision').textContent = `模板 v${revisions[activeTemplate]}`;
    $('#templateScope').textContent =
      query.get('scene') === 'legacy' && activeTemplate === 'forward' ? '旧编排 · 待适配' : '全局 · 可编辑';
    for (const button of document.querySelectorAll('[data-template]')) {
      const key = button.dataset.template;
      button.setAttribute('aria-selected', String(key === activeTemplate));
      button.classList.toggle('dirty', !!states[key] && definition(states[key].draft) !== definition(states[key].saved));
      const status = button.querySelector('em');
      if (status) status.textContent = key === activeTemplate ? dirty() ? '未保存' : '新编排' : states[key].dirty ? '未保存' : '新编排';
    }
  }

  const baseSync = sync;
  sync = function syncTemplateChrome() {
    baseSync();
    $('#save') && ($('#save').lastChild.textContent = '保存模板');
    updateTemplateChrome();
  };

  function selectionForTemplate(key) {
    if (key === 'reverse') return { type: 'node', id: 'lld' };
    if (key === 'refactor') return { type: 'node', id: 'score' };
    return { type: 'edge', id: 'e-gate-return' };
  }

  function loadTemplate(key, options = {}) {
    const state = states[key];
    activeTemplate = key;
    draft = same(state.draft);
    saved = same(state.saved);
    past = [];
    future = [];
    rev = revisions[key];
    selected = selectionForTemplate(key);
    if (selected.type === 'node') {
      const current = node(selected.id);
      hostTab = 'outputs';
      hostPort = current.ports.find((port) => port.id === 'document_receipt')?.id || current.ports[0]?.id;
      tab = 'outputs';
    }
    render();
    requestAnimationFrame(() => {
      fit();
      if (options.notify) notify(`已切换到「${labels[key]}」模板`);
    });
  }

  document.querySelector('.template-tabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-template]');
    if (!button || button.dataset.template === activeTemplate) return;
    states[activeTemplate] = { draft: same(draft), saved: same(saved) };
    loadTemplate(button.dataset.template, { notify: true });
  });

  document.addEventListener(
    'click',
    (event) => {
      const tabButton = event.target.closest('[data-host-tab]');
      if (tabButton) {
        hostTab = tabButton.dataset.hostTab;
        renderInspector();
        return;
      }
      const portButton = event.target.closest('[data-host-port]');
      if (portButton) {
        hostPort = portButton.dataset.hostPort;
        hostTab = 'outputs';
        renderInspector(true);
        return;
      }
      if (event.target.closest('#optimizeHost')) {
        modal(
          '一键优化提示词',
          '<p class="hint">仅整理当前提示词与可编辑输入输出说明；宿主校验合同、登记回执和评分规则保持锁定。</p><div class="host-optimize-preview"><b>不会改动</b><span>文件位置、JSON 校验、权限、返回上限、宿主投影字段</span></div>',
          '<button data-close>保留原文</button><button class="primary" id="adoptHostPrompt">采纳到草稿</button>',
        );
      }
      if (event.target.closest('#adoptHostPrompt')) {
        $('#modal').close();
        mutate(() => {
          const current = node(selected.id);
          if (!current.prompt.includes('【输入与交付核对】')) current.prompt += '\n\n【输入与交付核对】\n按宿主提供材料完成专用输出；未提供证据时明确记录缺口。';
        });
        renderInspector(true);
        notify('已采纳到草稿，保存模板后生效');
      }
      if (event.target.closest('#confirmLegacyAdapt')) {
        $('#modal').close();
        mutate(() => {
          draft.builtinKey = 'forward';
          draft.builtinRevision = 5;
          draft.nodes.find((item) => item.kind === 'start').builtinKey = 'forward';
          draft.nodes.find((item) => item.kind === 'start').builtinRevision = 5;
        });
        updateTemplateChrome();
        notify('适配结果已放入草稿，尚未保存');
      }
    },
    true,
  );

  function legacyDialog() {
    modal(
      '适配为新编排',
      `<div class="legacy-head">${icon('cycle')}<span><b>已识别为旧版内建模板</b><small>正向开发 · templateVersion 1 · 未发现用户改名或来源变化</small></span>${badge('仅在草稿中转换')}</div>
      <div class="legacy-compare">
        <section><h4>旧编排</h4><ul><li>7 个节点，提示词与执行器保留</li><li>true／false 字符串分支</li><li>右栏无输入输出声明</li><li>退回线只显示旧标签</li></ul></section>
        <section class="new"><h4>新编排</h4><ul><li>保留全部节点、位置、提示词与执行器</li><li>网关改为菱形类型化出线</li><li>补齐 JSON、文档与分层记忆端口</li><li>退回线可在线编辑并保留次数上限</li></ul></section>
      </div>
      <div class="legacy-checks">
        <label><input type="checkbox" checked>保留名称、说明与自定义节点</label>
        <label><input type="checkbox" checked>仅转换已知网关并补齐标准端口</label>
        <label><input type="checkbox" checked>不迁移历史运行，不覆盖其他窗口更新</label>
      </div>
      <div class="legacy-callout">${icon('scope')}保存前仍可逐节点检查；如模板已被改名、删除或结构不匹配，将停止自动适配并列出差异。</div>`,
      '<button data-close>稍后处理</button><button class="primary" id="confirmLegacyAdapt">放入草稿并预览</button>',
      'wide',
    );
  }

  function initialSelection() {
    if (query.get('scene') === 'reverse-host') {
      selected = { type: 'node', id: 'lld' };
      hostTab = query.get('hostTab') || 'outputs';
      hostPort = query.get('hostPort') || 'document_receipt';
      tab = 'outputs';
    } else if (query.get('scene') === 'refactor-host') {
      selected = { type: 'node', id: 'score' };
      hostTab = 'outputs';
      hostPort = 'score_projection';
      tab = 'outputs';
    } else if (query.get('scene') === 'refactor-return') {
      selected = { type: 'edge', id: 'e-gate-return' };
    } else if (query.get('scene') === 'forward-output') {
      selected = { type: 'node', id: 'work' };
      hostTab = 'outputs';
      hostPort = 'implementation';
      tab = 'outputs';
    } else {
      selected = selectionForTemplate(activeTemplate);
    }
  }

  loadTemplate(activeTemplate);
  initialSelection();
  render();
  requestAnimationFrame(fit);
  if (query.get('theme') === 'dark') document.body.classList.add('dark');
  if (query.get('state') === 'dirty') {
    mutate(() => {
      node('prepare').title = '理解需求与设计（已调整）';
    });
    renderInspector(true);
  }
  if (query.get('state') === 'legacy' || query.get('scene') === 'legacy') {
    document.querySelector('[data-template="forward"] em').textContent = '待适配';
    setTimeout(legacyDialog, 80);
  }
  if (query.get('state') === 'readonly') {
    $('#save').disabled = true;
    $('#discard').disabled = true;
    $('#saveState').textContent = '只读';
    showPanel(false);
  }
})();
