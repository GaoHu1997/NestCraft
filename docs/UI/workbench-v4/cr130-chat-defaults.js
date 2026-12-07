/* UI-CR130-v1：会话默认值设计演示。状态仅保存在本页合成夹具中。 */
window.CR130 = (() => {
  const { D, store } = UI;
  let lastModel = null;
  const modelKey = m => m.modelId || m.id || m.name;
  const providerKey = p => p.id || p.name;
  const platformOptions = () => window.CR079?.platformPermissions || [];
  const cliOptions = id => (window.CR099?.permissions[id] || []).filter(p => p.enabled !== false);
  const savedPlatform = () => platformOptions().find(p => p.id === (D.settings.general.chat?.defaultPermission ?? 'limited'));
  const savedCli = id => cliOptions(id).find(p => p.id === (D.settings.clis.find(c => c.id === id)?.permission ?? 'default'));

  function availableModels() {
    return D.ai.modelCatalog.providers.flatMap(provider => {
      if (provider.enabled === false || provider.available === false) return [];
      return AIPanel.visibleModels(provider).filter(model => model.on !== false && model.enabled !== false && model.available !== false)
        .map(model => ({ provider, model }));
    });
  }
  function currentRef() {
    const current = D.ai.modelCatalog.current;
    const match = availableModels().find(({ provider, model }) => provider.name === current.provider && model.name === current.model);
    if (!match) return null;
    return { providerId: providerKey(match.provider), modelId: modelKey(match.model), level: current.level };
  }
  function rememberModel() {
    const ref = currentRef();
    if (ref) lastModel = ref;
    const session = AIPanel.activeSession();
    if (session) session.modelChoice = { ...D.ai.modelCatalog.current };
  }
  function resolveModel(ref = lastModel) {
    const list = availableModels();
    const match = ref ? list.find(({ provider, model }) => providerKey(provider) === ref.providerId && modelKey(model) === ref.modelId) : list[0];
    if (!match) return { provider: '', model: '', level: '—' };
    const { provider, model } = match;
    const levels = CR074.efforts(model);
    const level = [ref?.level, model.defaultEffort, model.defaultLevel, levels[0]].find(item => levels.includes(item)) ?? '—';
    return { provider: provider.name, model: model.name, level };
  }
  function applyPermission(session, runtime) {
    const platform = runtime === 'platform';
    const name = (platform ? savedPlatform() : savedCli(runtime))?.name || '请选择权限';
    if (platform) store.platformPermission = name;
    else store.aiPermission = name;
    if (session) session.permissionChoice = name;
  }
  function choosePermission(name, platform) {
    if (platform) store.platformPermission = name;
    else store.aiPermission = name;
    const session = AIPanel.activeSession();
    if (session) session.permissionChoice = name;
  }
  function restoreSession(session) {
    if (!session) return;
    if (session.modelChoice) D.ai.modelCatalog.current = { ...session.modelChoice };
    if (session.permissionChoice) {
      if (store.aiRunner === 'platform') store.platformPermission = session.permissionChoice;
      else store.aiPermission = session.permissionChoice;
    } else if (session.runner === 'platform' && !session.messages?.length) {
      applyPermission(session, 'platform');
    }
  }
  function startSession(session) {
    session.runner = store.aiRunner = 'platform';
    session.cli = store.aiCli = null;
    session.modelChoice = resolveModel();
    D.ai.modelCatalog.current = { ...session.modelChoice };
    if (session.state) session.state.aiRunner = 'platform';
    applyPermission(session, 'platform');
  }
  if (new URLSearchParams(location.search).get('demo') === 'session-defaults') {
    document.addEventListener('DOMContentLoaded', () => {
      // Start this review with an empty CLI route configuration. It permits exercising
      // the permission field without resolving unrelated legacy fixture model slots.
      for (const cli of D.settings.clis.filter(c => c.installed)) {
        cli.slots = [];
        cli.fallback = { model: '', effort: '' };
      }
      const project = D.projects.find(p => p.id === 'PRJ-1042');
      UI.openWindow('project', project.id, project.name);
      store.projectTab = 'workbench';
      AIPanel.newSession();
    }, { once: true });
  }
  return { applyPermission, choosePermission, cliOptions, currentRef, rememberModel, resolveModel, restoreSession, startSession };
})();
