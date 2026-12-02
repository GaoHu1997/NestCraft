/* UI-CR108-v2: source order and synthetic model capabilities; no provider requests. */
window.CR108Modalities = (() => {
  const { D } = UI;
  const fields = [["text", "文本"], ["vision", "图片"], ["imageGen", "生图"]];
  const library = {
    "tierflow-pro": { text: true, vision: true, imageGen: false },
    "tierflow-image": { text: false, vision: false, imageGen: true },
    "tierflow-image-pro": { text: false, vision: false, imageGen: true },
  };

  if (new URLSearchParams(location.search).get("modelDemo") === "modalities") {
    const examples = [
      ["demo-vendor", "上游优先", { text: true, vision: false, imageGen: false }, { text: false, vision: true, imageGen: true }],
      ["demo-library", "模态库回退 · 生图", null, { text: false, vision: false, imageGen: true }],
      ["demo-partial", "部分缺项回退", { text: true }, { text: false, vision: true, imageGen: false }],
      ["demo-manual", "保留手动模态", { text: false, vision: true, imageGen: true }, { text: false, vision: false, imageGen: true }],
      ["demo-unknown-image", "未命中 · 不按名称猜", null, null],
      ["demo-invalid", "无效字段回退", { imageGen: "unknown" }, { imageGen: true }],
      ["demo-explicit-false", "上游明确不支持", { imageGen: false }, { imageGen: true }],
    ];
    const provider = D.settings.providers.find(p => p.enabled);
    provider.models = examples.map(([id, name, vendor, known]) => {
      if (known) library[id] = known;
      if (vendor) D.settings.endpointSignals[id] = { modalityFlags: vendor };
      return { id, name, modalities: id === "demo-explicit-false" ? ["生图"] : ["文本"], visionUnknown: true, thinking: id === "demo-vendor",
        levels: id === "demo-vendor" ? ["low", "high"] : [], defaultLevel: "跟随记忆", on: true,
        context: null, maxOutput: null, modalitiesManual: id === "demo-manual" };
    });
  }

  function apply(models) {
    let updated = 0, unknown = 0;
    for (const model of models) {
      if (model.modalitiesManual) continue;
      const signal = D.settings.endpointSignals[model.id];
      const known = library[model.id];
      const selected = new Set(model.modalities);
      const sources = { ...model.modalitySources };
      let hits = 0;
      for (const [key, label] of fields) {
        const explicit = signal?.modalityFlags?.[key];
        const complete = Array.isArray(signal?.modalities) && signal.modalities.every(x => fields.some(f => f[1] === x));
        const vendor = typeof explicit === "boolean" ? explicit : complete ? signal.modalities.includes(label) : undefined;
        const value = vendor ?? known?.[key];
        if (typeof value !== "boolean") continue;
        value ? selected.add(label) : selected.delete(label);
        sources[key] = vendor !== undefined ? "供应商" : "模态库";
        hits++;
      }
      if (hits) {
        model.modalities = [...selected]; model.modalitySources = sources;
        if (sources.vision) model.visionUnknown = false;
        updated++;
      } else unknown++;
    }
    return { updated, unknown };
  }
  return { apply };
})();
