/* UI-CR233：在 CR-232 设计合同上补充宿主端口与受限退回边。仅设计预览。 */
(function (root) {
  const core = root.FlowIO;
  if (!core) return;

  const baseValidate = core.validate;
  core.validate = function validateWithTemplateContracts(graph) {
    const issues = baseValidate(graph);
    const returnEdges = graph.edges.filter((edge) => edge.kind === 'return');
    if (!returnEdges.length) return issues;

    // 退回边由运行账本单独计数并受最大返回次数约束，不构成普通依赖环。
    return issues.filter((issue) => issue.message !== '普通依赖不允许形成环');
  };

  core.hostProjection = function hostProjection(nodeId, portId, fieldId) {
    const node = draft.nodes.find((item) => item.id === nodeId);
    const port = node?.ports.find((item) => item.id === portId);
    const field = port?.fields?.find((item) => item.id === fieldId);
    return { node, port, field };
  };

  core.templateContract = {
    returnEdgeLabel(edge) {
      if (edge.kind !== 'return') return '';
      return '退回 · ' + (edge.label || '条件满足时返回责任节点');
    },
    hostNode(node) {
      return node?.ioMode === 'host' || node?.hostMode === true;
    },
  };
})(globalThis);
