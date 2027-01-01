/* UI-CR232-v4：纯设计数据合同，不接正式存储／模型／记忆服务。 */
(function (root) {
  const layers = [
    { id: '00-scan', title: '扫描与资料', detail: '入口、范围与来源索引' },
    { id: '10-requirements', title: '需求与规则', detail: '目标、约束与待确认项' },
    { id: '20-review', title: '评审与反馈', detail: '结论、异议与补证要求' },
    { id: '30-designs', title: '设计与方案', detail: '设计决定与版本引用' },
    { id: '40-acceptance', title: '验收与证据', detail: '验收结果及证据位置' },
    { id: '90-handoffs', title: '节点交接', detail: '进度、未决事项与后续入口' },
  ];
  const field = (id, type = 'string') => ({ id, name: id, type, required: true });
  const json = (id, name, alias, fields) => ({
    id,
    name,
    alias,
    kind: 'json',
    purpose: 'intermediate',
    required: true,
    fields,
  });
  const doc = (id, name, alias, purpose = 'intermediate') => ({
    id,
    name,
    alias,
    kind: 'document',
    purpose,
    required: true,
    format: 'Markdown',
    location: purpose === 'final' ? 'project' : 'run',
    path: purpose === 'final' ? 'docs/output/' + name : '中间文档/' + name,
  });
  const memory = (id, layers) => ({
    id,
    name: '运行分层记忆',
    alias: 'working_memory',
    kind: 'memory',
    purpose: 'handoff',
    required: true,
    layers,
  });
  const ref = (nodeId, portId, fieldId) => ({ nodeId, portId, ...(fieldId ? { fieldId } : {}) });
  const input = (id, alias, kind, source, options = {}) => ({
    id,
    alias,
    kind,
    sources: [source],
    required: true,
    read: kind === 'json' ? 'value' : 'on_demand',
    aggregation: 'single',
    ...options,
  });
  function fixture(withPlanner = false) {
    const graph = {
      nodes: [
        {
          id: 'start',
          kind: 'start',
          title: '开始',
          x: 339,
          y: 24,
          inputs: [],
          ports: [
            {
              id: 'request',
              name: '本次任务',
              alias: 'request',
              kind: 'json',
              purpose: 'intermediate',
              required: true,
              fields: [field('text')],
            },
          ],
        },
        {
          id: 'collect',
          kind: 'task',
          title: '整理资料与记忆',
          x: 239,
          y: 92,
          prompt: '梳理 {{request}} 中的目标和限制，标注来源，整理资料与交接记录。',
          inputs: [input('req', 'request', 'json', ref('start', 'request', 'text'))],
          ports: [
            json('requirements', '需求资料', 'requirements', [field('text')]),
            doc('discovery', '资料整理.md', 'discovery_note'),
            memory('context', ['00-scan', '10-requirements', '90-handoffs']),
          ],
        },
        {
          id: 'analyze',
          kind: 'task',
          title: '需求分析',
          x: 239,
          y: 204,
          prompt:
            '根据 {{requirements}} 提炼预约规则。\n结合 {{reference_doc}} 和 {{working_context}} 核对证据。\n发现规则冲突或缺少依据时，将 needs_review 置为 true，并在分析文档中列出待复核项。',
          inputs: [
            input('req', 'requirements', 'json', ref('collect', 'requirements', 'text')),
            input('reference', 'reference_doc', 'document', ref('collect', 'discovery'), {
              required: false,
            }),
            input('context', 'working_context', 'memory', ref('collect', 'context'), {
              layers: ['00-scan', '90-handoffs'],
            }),
          ],
          ports: [
            json('decision', '分流决策', 'decision', [
              field('summary'),
              field('needs_review', 'boolean'),
              field('confidence', 'number'),
            ]),
            doc('analysis', '需求分析过程.md', 'analysis_note'),
            memory('context', ['10-requirements', '90-handoffs']),
          ],
        },
        { id: 'gate', kind: 'gateway', title: '是否需要复核？', x: 335, y: 318, inputs: [], ports: [] },
        {
          id: 'deliver',
          kind: 'output',
          title: '生成交付文档',
          x: 68,
          y: 434,
          prompt: '根据 {{decision}}、{{analysis_doc}} 与 {{context}} 整理最终交付文档。',
          inputs: [
            input('decision', 'decision', 'json', ref('analyze', 'decision')),
            input('analysis', 'analysis_doc', 'document', ref('analyze', 'analysis')),
            input('context', 'context', 'memory', ref('analyze', 'context'), {
              layers: ['10-requirements', '90-handoffs'],
            }),
          ],
          ports: [doc('report', '需求分析报告.md', 'report', 'final')],
        },
        {
          id: 'review',
          kind: 'review',
          title: '独立复核与补充',
          x: 410,
          y: 434,
          prompt: '复核 {{analysis_doc}}；按 {{context}} 的索引回读来源并补充待确认内容。',
          inputs: [
            input('analysis', 'analysis_doc', 'document', ref('analyze', 'analysis')),
            input('context', 'context', 'memory', ref('analyze', 'context'), {
              layers: ['10-requirements', '90-handoffs'],
            }),
          ],
          ports: [
            doc('reviewed', '复核后需求分析.md', 'reviewed_report', 'final'),
            memory('context', ['20-review', '90-handoffs']),
          ],
        },
        {
          id: 'join',
          kind: 'join',
          title: '汇聚已激活分支',
          x: 335,
          y: 560,
          inputs: [
            input('reports', 'branch_reports', 'document', ref('deliver', 'report'), {
              aggregation: 'collect',
              sources: [ref('deliver', 'report'), ref('review', 'reviewed')],
              activeOnly: true,
            }),
          ],
          ports: [],
        },
        { id: 'end', kind: 'end', title: '结束', x: 339, y: 641, inputs: [], ports: [] },
      ],
      edges: [
        { id: 'e1', from: 'start', to: 'collect' },
        { id: 'e2', from: 'collect', to: 'analyze' },
        { id: 'e3', from: 'analyze', to: 'gate' },
        {
          id: 'e4',
          from: 'gate',
          to: 'deliver',
          source: ref('analyze', 'decision', 'needs_review'),
          expectedType: 'boolean',
          op: 'eq',
          value: 'false',
        },
        { id: 'e5', from: 'gate', to: 'review', fallback: true },
        { id: 'e6', from: 'deliver', to: 'join' },
        { id: 'e7', from: 'review', to: 'join' },
        { id: 'e8', from: 'join', to: 'end' },
      ],
    };
    if (withPlanner) {
      graph.nodes[0].collaboration = {
        version: 1,
        featureId: 'FEAT-031',
        maxCalls: 64,
        autoRecovery: false,
        dynamic: true,
      };
      for (const item of graph.nodes.slice(2)) item.y += 112;
      graph.nodes.splice(2, 0, {
        id: 'plan',
        kind: 'task',
        title: '核对后续计划',
        x: 239,
        y: 204,
        coordinationRole: 'planner',
        prompt: '依据 {{requirements}} 检查预约流程是否遗漏必要的校验步骤，只提出当前范围内的调整。',
        inputs: [input('req', 'requirements', 'json', ref('collect', 'requirements', 'text'))],
        ports: [],
      });
      graph.edges[1].to = 'plan';
      graph.edges.splice(2, 0, { id: 'e-plan', from: 'plan', to: 'analyze' });
    }
    for (const n of graph.nodes) {
      if (['task', 'review', 'output'].includes(n.kind)) {
        Object.assign(n, { files: [], cli: 'Codex', effort: '项目默认' });
      }
      for (const i of n.inputs) rememberTypes(graph, i);
    }
    for (const e of graph.edges.filter((e) => e.source)) e.fallback = false;
    return graph;
  }
  function upstream(graph, id, seen = new Set()) {
    for (const e of graph.edges.filter((e) => e.to === id)) {
      if (!seen.has(e.from)) {
        seen.add(e.from);
        upstream(graph, e.from, seen);
      }
    }
    return seen;
  }
  function resolve(graph, source) {
    if (!source) return null;
    const node = graph.nodes.find((n) => n.id === source.nodeId);
    const port = node?.ports.find((p) => p.id === source.portId);
    if (!port) return null;
    const field = source.fieldId ? port.fields?.find((f) => f.id === source.fieldId) : null;
    if (source.fieldId && !field) return null;
    return {
      node,
      port,
      field,
      type: field?.type || port.kind,
      path: [node.id, port.alias, field?.name].filter(Boolean).join('.'),
    };
  }
  function sources(graph, id) {
    return [...upstream(graph, id)].flatMap((nodeId) => {
      const node = graph.nodes.find((n) => n.id === nodeId);
      return (node?.ports || []).flatMap((port) => [
        { ref: ref(nodeId, port.id), ...resolve(graph, ref(nodeId, port.id)) },
        ...(port.kind === 'json'
          ? (port.fields || []).map((f) => ({
              ref: ref(nodeId, port.id, f.id),
              ...resolve(graph, ref(nodeId, port.id, f.id)),
            }))
          : []),
      ]);
    });
  }
  function rememberTypes(graph, i) {
    i.expectedTypes = i.sources.map((s) => resolve(graph, s)?.type);
  }
  function renameInput(n, original, replacement) {
    if (!n.prompt || original === replacement) return;
    n.prompt = n.prompt.replace(/\{\{\s*([a-zA-Z_]\w*)\s*\}\}/g, (token, name) =>
      name === original ? '{{' + replacement + '}}' : token,
    );
  }
  function validate(graph) {
    const issues = [];
    let location = {};
    const issue = (nodeId, message) => issues.push({ nodeId, message, ...location });
    const nodes = graph.nodes;
    const startNode = nodes.find((n) => n.kind === 'start');
    const settings = startNode?.collaboration;
    if (settings != null) {
      if (settings.version !== 1) issue(startNode.id, '暂不支持此协作版本，请保留原配置并核对版本');
      if (!/^FEAT-[0-9]{3,}$/.test(settings.featureId))
        issues.push({
          nodeId: startNode.id,
          control: 'featureId',
          message: '特性编号应为 FEAT- 后接至少 3 位数字，例如 FEAT-031',
        });
      if (!Number.isInteger(settings.maxCalls) || settings.maxCalls < 1 || settings.maxCalls > 4096)
        issues.push({
          nodeId: startNode.id,
          control: 'maxCalls',
          message: '累计调用上限应为 1～4096 的整数',
        });
    }
    if (nodes.filter((n) => n.kind === 'start').length !== 1)
      issue('start', '流程需要且只能有一个开始节点');
    if (nodes.filter((n) => n.kind === 'end').length !== 1) issue('end', '流程需要且只能有一个结束节点');
    for (const n of nodes) {
      location = {};
      const reachable = upstream(graph, n.id),
        aliases = new Set();
      if (!n.title.trim()) issue(n.id, '请填写节点名称');
      if (n.coordinationRole === 'planner') {
        location = { tab: 'prompt' };
        if (n.kind !== 'task' || settings?.dynamic !== true)
          issue(n.id, '协调节点需要开始节点允许后续计划，并使用 AI 执行节点');
        if (n.cli === '平台主代理') issue(n.id, '协调节点应使用已授权的 CLI');
        if (n.ports.length) issue(n.id, '计划提案不能与业务输出共用，请改回普通执行或单独配置协调节点');
        location = {};
      }
      if (n.kind !== 'start' && !graph.edges.some((e) => e.to === n.id)) issue(n.id, '缺少上游连线');
      if (n.kind !== 'end' && !graph.edges.some((e) => e.from === n.id)) issue(n.id, '缺少下游连线');
      for (const i of n.inputs || []) {
        location = { tab: 'inputs', inputId: i.id };
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(i.alias) || aliases.has(i.alias))
          issue(n.id, '输入变量名无效或重复');
        aliases.add(i.alias);
        if (!i.sources?.length) issue(n.id, '输入未绑定来源：' + i.alias);
        if (i.aggregation === 'single' && i.sources?.length !== 1)
          issue(n.id, '单来源输入只能绑定一个来源');
        for (const [idx, s] of (i.sources || []).entries()) {
          const r = resolve(graph, s);
          if (!r || !reachable.has(s.nodeId)) {
            issue(n.id, '输入来源失效或不属于可达上游：' + i.alias);
            continue;
          }
          if (i.kind !== r.port.kind) issue(n.id, '输入类型与上游输出不匹配：' + i.alias);
          if (i.expectedTypes?.[idx] && i.expectedTypes[idx] !== r.type)
            issue(n.id, '字段类型已变化：' + i.alias);
          if (
            i.kind === 'memory' &&
            (!i.layers?.length || i.layers.some((l) => !r.port.layers?.includes(l)))
          )
            issue(n.id, '记忆层选择为空或不在上游声明范围：' + i.alias);
        }
      }
      location = { tab: 'prompt' };
      if (['task', 'review', 'output'].includes(n.kind) && !n.prompt?.trim()) issue(n.id, '填写任务提示词');
      const variables = new Set(
        Array.from((n.prompt || '').matchAll(/\{\{\s*([a-zA-Z_]\w*)\s*\}\}/g), (match) => match[1]),
      );
      for (const name of variables)
        if (!aliases.has(name)) issue(n.id, '提示词中的 {{' + name + '}} 缺少输入绑定');
      const portAliases = new Set();
      for (const p of n.ports || []) {
        location = { tab: 'outputs', portId: p.id };
        if (!p.name.trim()) issue(n.id, '请填写输出名称');
        if (p.kind === 'json' && !p.fields?.length)
          issue(n.id, '请为 ' + p.name + ' 定义至少一个 JSON 字段');
        if (p.kind !== 'memory' && !['intermediate', 'final'].includes(p.purpose))
          issue(n.id, '请选择中间产物或最终交付');
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(p.alias) || portAliases.has(p.alias))
          issue(n.id, '输出引用名无效或重复');
        portAliases.add(p.alias);
        if (
          p.kind === 'memory' &&
          (p.purpose !== 'handoff' ||
            !p.layers.length ||
            p.layers.some((l) => !layers.some((x) => x.id === l)))
        )
          issue(n.id, '运行记忆必须保留为本次运行交接，并至少选择一个已定义层');
        if (p.kind === 'document') {
          const normalized = String(p.path || '')
            .split(String.fromCharCode(92))
            .join('/');
          const suffix = { Markdown: '.md', DOCX: '.docx', PDF: '.pdf', HTML: '.html' }[p.format];
          if (suffix && !normalized.toLowerCase().endsWith(suffix)) issue(n.id, '文件扩展名应为 ' + suffix);
          if (
            !normalized.trim() ||
            normalized.startsWith('/') ||
            normalized.includes(':') ||
            normalized.split('/').includes('..')
          )
            issue(n.id, '文档位置必须是所选范围内的相对路径');
        }
        const seen = new Set();
        for (const f of p.fields || []) {
          if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(f.name) || seen.has(f.name))
            issue(n.id, 'JSON字段名称无效或重复');
          seen.add(f.name);
        }
      }
      location = {};
      if (n.kind === 'gateway' && graph.edges.filter((e) => e.from === n.id).length < 2)
        issue(n.id, '条件网关至少需要两条出线');
      if (n.kind === 'join' && graph.edges.filter((e) => e.to === n.id).length === 1)
        issue(n.id, '汇聚需要至少两条上游连线');
      if (n.kind === 'parallel') {
        const count = graph.edges.filter((e) => e.from === n.id).length;
        if (count === 1 || count > 6) issue(n.id, '并行网关需要 2～6 条无条件出线');
      }
      if (n.kind === 'gateway' && graph.edges.filter((e) => e.from === n.id && e.fallback).length !== 1)
        issue(n.id, '条件网关必须有且仅有一条默认分支');
    }
    for (const e of graph.edges) {
      location = { edgeId: e.id };
      if (!nodes.some((n) => n.id === e.from) || !nodes.some((n) => n.id === e.to)) {
        issue(e.to, '存在悬空连线');
        continue;
      }
      if (nodes.find((n) => n.id === e.from).kind === 'gateway' && !e.fallback) {
        const r = resolve(graph, e.source);
        if (
          !r ||
          !upstream(graph, e.from).has(e.source.nodeId) ||
          !r.field ||
          !['boolean', 'number', 'string'].includes(r.type)
        ) {
          issue(e.from, '条件必须引用可达上游的JSON标量字段');
          continue;
        }
        if (!['eq', 'ne', 'gte', 'contains'].includes(e.op)) issue(e.from, '请选择条件比较方式');
        if (e.expectedType !== r.type) {
          issue(e.from, '字段 ' + r.field.name + ' 已改为 ' + r.type + '，请按新类型重设条件');
          continue;
        }
        if (
          (r.type === 'boolean' && !['true', 'false'].includes(e.value)) ||
          (r.type === 'number' && (e.value.trim() === '' || !Number.isFinite(Number(e.value))))
        )
          issue(e.from, '条件值与字段类型不匹配');
        if ((e.op === 'gte' && r.type !== 'number') || (e.op === 'contains' && r.type !== 'string'))
          issue(e.from, '比较方式不支持当前字段类型');
      }
    }
    location = {};
    const visiting = new Set(),
      visited = new Set();
    function walk(id) {
      if (visiting.has(id)) {
        issue(id, '普通依赖不允许形成环');
        return;
      }
      if (visited.has(id)) return;
      visiting.add(id);
      graph.edges.filter((e) => e.from === id).forEach((e) => walk(e.to));
      visiting.delete(id);
      visited.add(id);
    }
    nodes.forEach((n) => walk(n.id));
    const start = nodes.find((n) => n.kind === 'start'),
      end = nodes.find((n) => n.kind === 'end');
    if (start && end) {
      const ancestors = upstream(graph, end.id);
      for (const n of nodes) {
        if (
          n.id !== start.id &&
          graph.edges.some((e) => e.to === n.id) &&
          !upstream(graph, n.id).has(start.id)
        )
          issue(n.id, '无法从开始到达');
        if (n.id !== end.id && graph.edges.some((e) => e.from === n.id) && !ancestors.has(n.id))
          issue(n.id, '无法到达结束');
      }
    }
    return issues;
  }
  function consumers(graph, nodeId, portId) {
    return graph.nodes.flatMap((n) =>
      (n.inputs || [])
        .filter((i) => i.sources.some((s) => s.nodeId === nodeId && s.portId === portId))
        .map((i) => ({ node: n, input: i })),
    );
  }
  root.FlowIO = {
    rememberTypes,
    renameInput,
    layers,
    fixture,
    upstream,
    resolve,
    sources,
    validate,
    consumers,
    ref,
  };
})(globalThis);
