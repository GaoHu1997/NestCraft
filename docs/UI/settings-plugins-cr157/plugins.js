/* UI-CR157-v1：设置中心 · 插件统一管理交互原型（仅设计演示，不接真实网络或后端） */
(() => {
  'use strict';

  const LOGOS = {
    // ONLYOFFICE 官方三色叠片标志（红 #FF6F3D / 绿 #8CC63F / 蓝 #26A9E0）
    onlyoffice: `<svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M16 4L28 10.2L16 16.4L4 10.2L16 4Z" fill="#FF6F3D"/>
      <path d="M16 11.4L28 17.6L16 23.8L4 17.6L16 11.4Z" fill="#8CC63F" fill-opacity="0.95"/>
      <path d="M16 18.2L28 24.4L16 30.6L4 24.4L16 18.2Z" fill="#26A9E0" fill-opacity="0.96"/>
    </svg>`,
    // BAAI BGE（FlagEmbedding）官方风格向量标识
    bge: `<svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="28" height="28" rx="8" fill="#1D4ED8"/>
      <path d="M9.5 11.5L16 7.8L22.5 11.5V19L16 22.7L9.5 19V11.5Z" stroke="#93C5FD" stroke-width="1.6"/>
      <circle cx="16" cy="15.2" r="2.6" fill="#FFFFFF"/>
      <circle cx="16" cy="7.8" r="1.7" fill="#60A5FA"/>
      <circle cx="22.5" cy="19" r="1.7" fill="#38BDF8"/>
      <circle cx="9.5" cy="19" r="1.7" fill="#A5B4FC"/>
      <path d="M16 10.4V12.6M18.3 16.5L20.9 18M13.7 16.5L11.1 18" stroke="#E0F2FE" stroke-width="1.4" stroke-linecap="round"/>
      <text x="16" y="27.6" text-anchor="middle" fill="#DBEAFE" font-size="6.2" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">BGE</text>
    </svg>`,
  };

  const ICONS = {
    zap: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
    check: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`,
    folder: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`,
    refresh: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`,
    download: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
    play: `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
    stop: `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>`,
    trash: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>`,
  };

  const PHASE_LABEL = {
    checking: '检测中',
    missing: '未安装',
    downloading: '下载中',
    extracting: '解包中',
    starting: '启动中',
    ready: '运行中',
    readyPassive: '已就绪',
    stopped: '已停止',
    uninstalling: '卸载中',
    error: '下载失败',
  };

  function cloneBasePlugins() {
    return [
      {
        id: 'onlyoffice',
        name: 'ONLYOFFICE Document Server',
        shortName: 'ONLYOFFICE',
        logoKey: 'onlyoffice',
        logoClass: 'onlyoffice',
        logoNote: '采用 ONLYOFFICE 官方三色叠片标志（Community · AGPL-3.0 保留品牌归属）',
        version: '10.0.0.169',
        subtitle: '全知识库共享 · Office 文档内嵌阅读与编辑',
        description: '为所有知识库提供 Word、Excel、PowerPoint 内嵌阅读与就地编辑能力；文档服务仅在本机回环运行，旧版 DOC/XLS/PPT 编辑前自动生成新副本并保留原件。',
        scope: '全知识库共享',
        category: '文档引擎',
        sizeShort: '约 874 MiB',
        sizeDetail: '主包约 874 MiB（916,210,008 B），字体与解包运行目录另计',
        license: 'ONLYOFFICE Community · AGPL-3.0（保留原生品牌与法律通知）',
        githubAccel: true,
        sourceTag: '支持 GitHub 加速（同软件更新）',
        dir: 'D:\\devlop\\NestCraft\\data\\office\\onlyoffice\\runtime\\{app}',
        managed: true,
        hasServiceControl: true,
        phase: 'ready',
        installed: true,
        running: true,
        progress: { percent: 0, file: '', doneMb: 0, totalMb: 873.8, speed: '', route: '' },
        error: '',
        capabilities: [
          '所有知识库直接内嵌阅读与编辑 DOCX / XLSX / PPTX，无需跳出外部软件',
          '文档服务仅在本机受管进程运行，正文数据不上传至外部云端',
          '支持应用级统一启停、重新检查与安全卸载（卸载保留知识库文档）',
        ],
        routes: [
          { label: '官方直链（主包）', url: 'https://download.onlyoffice.com/install/documentserver/windows/onlyoffice-documentserver.exe', status: '待命', tone: '' },
          { label: 'GitHub Release 直连', url: 'https://github.com/ONLYOFFICE/DocumentServer/releases/download/v10.0.0/onlyoffice-documentserver.exe', status: '直连优先', tone: '' },
          { label: 'GitHub 加速镜像 1（同更新器）', url: 'https://github-proxy.lixxing.top/https://github.com/ONLYOFFICE/DocumentServer/…', status: '自动回退', tone: '' },
          { label: 'GitHub 加速镜像 2（解包工具同源）', url: 'https://github.dpik.top/https://github.com/jrathlev/InnoUnpacker-Windows-GUI/…', status: '自动回退', tone: '' },
        ],
        sha256: '5106656fe128…531d1cc5（主包与解包工具均执行完整 SHA-256 校验）',
      },
      {
        id: 'model',
        name: 'BGE 中文语义模型',
        shortName: 'BGE 语义模型',
        logoKey: 'bge',
        logoClass: 'bge',
        logoNote: '采用 BAAI / FlagEmbedding BGE 向量标志风格（BAAI/bge-small-zh-v1.5 · MIT）',
        version: 'bge-small-zh-v1.5 · int8',
        subtitle: '全知识库共享 · 本机 512 维语义向量检索',
        description: '基于 ONNX Runtime 在本机生成 512 维中文文本向量，与关键词检索进行 RRF 混合排序；所有正文仅在本地推理，未安装时自动降级为关键词检索。',
        scope: '全知识库共享',
        category: '本地 AI 模型',
        sizeShort: '约 34 MB',
        sizeDetail: '约 34 MB 下载（含模型、分词器与 onnxruntime.dll）/ 约 42 MB 落盘',
        license: 'BAAI/bge-small-zh-v1.5 · MIT；ONNX Runtime · MIT',
        githubAccel: false,
        sourceTag: 'HF Mirror 官方镜像源',
        dir: 'D:\\devlop\\NestCraft\\data\\semantic\\model',
        managed: true,
        hasServiceControl: false,
        phase: 'missing',
        installed: false,
        running: false,
        progress: { percent: 0, file: '', doneMb: 0, totalMb: 34.0, speed: '', route: '' },
        error: '',
        capabilities: [
          '为全部知识库提供本地中文语义召回与关键词混合检索（RRF）',
          '为知识图谱提供可选的轻量向量相近层，无需调用云端嵌入接口',
          '单次下载全局生效，不重复占用每个知识库的存储空间',
        ],
        routes: [
          { label: 'HuggingFace 国内镜像（优先）', url: 'https://hf-mirror.com/Xenova/bge-small-zh-v1.5/resolve/main/onnx/model_quantized.onnx', status: '首选镜像', tone: '' },
          { label: 'HuggingFace 官方源（回退）', url: 'https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main/onnx/model_quantized.onnx', status: '自动回退', tone: '' },
        ],
        sha256: 'model_quantized.onnx / tokenizer.json / onnxruntime.dll 逐文件校验',
      },
    ];
  }

  const state = {
    scene: 'default',
    tab: 'all', // installed | available | all
    query: '',
    plugins: cloneBasePlugins(),
    drawerId: null,
    confirmRemoveId: null,
    notice: '',
    theme: 'light',
    narrow: false,
    mode: 'settings', // settings | kb-handoff
  };

  let simTimer = null;

  function stopSim() {
    if (simTimer) {
      clearInterval(simTimer);
      simTimer = null;
    }
  }

  function isInstalledPlugin(p) {
    return ['ready', 'stopped', 'starting', 'uninstalling'].includes(p.phase);
  }

  function isAvailablePlugin(p) {
    return !isInstalledPlugin(p);
  }

  function phaseLabel(p) {
    if (p.phase === 'ready') return p.hasServiceControl ? PHASE_LABEL.ready : PHASE_LABEL.readyPassive;
    return PHASE_LABEL[p.phase] || p.phase;
  }

  function applyScene(scene) {
    stopSim();
    state.scene = scene;
    state.confirmRemoveId = null;
    state.notice = '';
    state.query = '';
    state.narrow = false;
    state.mode = 'settings';
    state.plugins = cloneBasePlugins();
    state.drawerId = null;
    state.tab = 'all';

    const oo = state.plugins[0];
    const bge = state.plugins[1];

    if (scene === 'installed-tab') {
      state.tab = 'installed';
    } else if (scene === 'available-tab') {
      state.tab = 'available';
    } else if (scene === 'detail-installed') {
      state.drawerId = 'onlyoffice';
    } else if (scene === 'detail-downloading') {
      oo.phase = 'downloading';
      oo.installed = false;
      oo.running = false;
      oo.progress = {
        percent: 46,
        file: 'onlyoffice-documentserver.exe',
        doneMb: 402.1,
        totalMb: 873.8,
        speed: '18.6 MB/s',
        route: 'GitHub 加速镜像（github-proxy.lixxing.top）',
      };
      oo.routes[0].status = '超时跳过'; oo.routes[0].tone = 'fail';
      oo.routes[1].status = '直连超时'; oo.routes[1].tone = 'fail';
      oo.routes[2].status = '当前传输中 · 18.6 MB/s'; oo.routes[2].tone = 'active';
      state.drawerId = 'onlyoffice';
    } else if (scene === 'detail-error') {
      oo.phase = 'error';
      oo.installed = false;
      oo.running = false;
      oo.error = '下载失败（已尝试 4 个源，含直连与 3 个 GitHub 加速镜像）：连接超时；已下载缓存保留，可点击重试继续。';
      oo.routes[0].status = '连接重置'; oo.routes[0].tone = 'fail';
      oo.routes[1].status = '超时'; oo.routes[1].tone = 'fail';
      oo.routes[2].status = '502 网关不可用'; oo.routes[2].tone = 'fail';
      oo.routes[3].status = '超时'; oo.routes[3].tone = 'fail';
      state.drawerId = 'onlyoffice';
    } else if (scene === 'all-installed') {
      bge.phase = 'ready';
      bge.installed = true;
      state.tab = 'available';
    } else if (scene === 'empty-search') {
      state.query = 'latex';
    } else if (scene === 'kb-handoff') {
      oo.phase = 'missing';
      oo.installed = false;
      oo.running = false;
      state.mode = 'kb-handoff';
    } else if (scene === 'narrow') {
      state.narrow = true;
    } else if (scene === 'dark') {
      state.theme = 'dark';
    }

    if (scene !== 'dark') {
      // keep user theme unless explicitly switched by scene selector to dark
    }
    syncTheme();
    render();
  }

  function syncTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
  }

  function startDemoDownload(pluginId) {
    const p = state.plugins.find(item => item.id === pluginId);
    if (!p) return;
    stopSim();
    p.phase = 'downloading';
    p.installed = false;
    p.running = false;
    p.error = '';
    p.progress = {
      percent: 12,
      file: p.id === 'onlyoffice' ? 'onlyoffice-documentserver.exe' : 'model_quantized.onnx',
      doneMb: p.id === 'onlyoffice' ? 104.8 : 4.1,
      totalMb: p.id === 'onlyoffice' ? 873.8 : 34.0,
      speed: p.githubAccel ? '21.4 MB/s' : '12.8 MB/s',
      route: p.githubAccel ? 'GitHub 加速镜像（github-proxy.lixxing.top）' : 'HuggingFace 镜像（hf-mirror.com）',
    };
    if (p.githubAccel && p.routes.length >= 3) {
      p.routes[0].status = '已跳过'; p.routes[0].tone = '';
      p.routes[1].status = '直连超时'; p.routes[1].tone = 'fail';
      p.routes[2].status = '加速传输中'; p.routes[2].tone = 'active';
    } else if (p.routes.length >= 1) {
      p.routes[0].status = '镜像传输中'; p.routes[0].tone = 'active';
    }
    state.notice = `已开始下载 ${p.shortName}，切换 Tab 或关闭设置不会中断任务。`;
    render();

    simTimer = setInterval(() => {
      if (p.phase === 'downloading') {
        p.progress.percent = Math.min(100, p.progress.percent + 22);
        p.progress.doneMb = Number((p.progress.totalMb * p.progress.percent / 100).toFixed(1));
        if (p.progress.percent >= 100) {
          p.phase = 'extracting';
          p.progress.file = p.id === 'onlyoffice' ? '校验 SHA-256 并解包组件…' : '校验 SHA-256 并准备推理运行时…';
        }
      } else if (p.phase === 'extracting') {
        stopSim();
        p.phase = 'ready';
        p.installed = true;
        p.running = p.hasServiceControl;
        p.progress.percent = 100;
        p.routes.forEach((r, idx) => {
          r.status = idx === (p.githubAccel ? 2 : 0) ? '校验通过' : '待命';
          r.tone = idx === (p.githubAccel ? 2 : 0) ? 'ok' : '';
        });
        state.notice = `${p.shortName} 已安装就绪，可在全部知识库中使用。`;
      }
      render();
    }, 850);
  }

  function filteredPlugins() {
    const q = state.query.trim().toLowerCase();
    return state.plugins.filter(p => {
      if (state.tab === 'installed' && !isInstalledPlugin(p)) return false;
      if (state.tab === 'available' && !isAvailablePlugin(p)) return false;
      if (!q) return true;
      return `${p.name} ${p.shortName} ${p.subtitle} ${p.description} ${p.category} ${p.version}`.toLowerCase().includes(q);
    });
  }

  function renderCard(p) {
    const busy = ['downloading', 'extracting', 'starting', 'uninstalling'].includes(p.phase);
    const installed = isInstalledPlugin(p);
    const primaryBtn = (() => {
      if (busy) {
        return `<button class="btn sm" type="button" disabled>${phaseLabel(p)}…</button>`;
      }
      if (installed) {
        if (p.hasServiceControl) {
          const nextAction = p.phase === 'stopped' ? 'start' : 'stop';
          const label = p.phase === 'stopped' ? '启动服务' : '停止服务';
          return `<button class="btn sm ${p.phase === 'stopped' ? 'primary' : ''}" type="button" data-card-action="${nextAction}" data-id="${p.id}">${p.phase === 'stopped' ? ICONS.play : ICONS.stop}${label}</button>`;
        }
        return `<button class="btn sm" type="button" data-card-action="recheck" data-id="${p.id}">${ICONS.refresh}检查</button>`;
      }
      return `<button class="btn sm primary" type="button" data-card-action="install" data-id="${p.id}">${ICONS.download}${p.phase === 'error' ? '重试下载' : '立即安装'}</button>`;
    })();

    return `
      <article class="plug-card ${state.drawerId === p.id ? 'is-selected' : ''} ${p.phase === 'error' ? 'is-error' : ''}" data-open-detail="${p.id}" tabindex="0" role="button" aria-label="查看 ${p.name} 详情">
        <div class="plug-card-head">
          <div class="plug-logo ${p.logoClass}">${LOGOS[p.logoKey]}</div>
          <div class="plug-title-wrap">
            <div class="plug-title-row">
              <h3>${p.shortName}</h3>
              <span class="plug-ver">${p.version}</span>
            </div>
            <div class="plug-subtitle">${p.subtitle}</div>
          </div>
          <span class="plug-badge" data-state="${p.phase}"><span class="dot"></span>${phaseLabel(p)}</span>
        </div>

        <p class="plug-desc">${p.description}</p>

        <div class="plug-tags">
          <span class="plug-tag">${p.category}</span>
          <span class="plug-tag">${p.scope}</span>
          <span class="plug-tag">${p.sizeShort}</span>
          <span class="plug-tag ${p.githubAccel ? 'accel' : ''}">${p.githubAccel ? ICONS.zap : ''}${p.sourceTag}</span>
        </div>

        ${busy && (p.phase === 'downloading' || p.phase === 'extracting') ? `
          <div class="plug-card-progress" role="status">
            <div class="plug-progress-top">
              <span>${p.phase === 'extracting' ? '解包与校验' : '正在下载'} · ${p.progress.file}</span>
              <b>${p.progress.percent}%</b>
            </div>
            <div class="plug-bar"><span style="width:${p.progress.percent}%"></span></div>
            <div class="plug-progress-sub">
              <span>${p.progress.doneMb} / ${p.progress.totalMb} MB${p.progress.speed ? ' · ' + p.progress.speed : ''}</span>
              <span>${p.progress.route}</span>
            </div>
          </div>
        ` : ''}

        ${p.phase === 'error' && p.error ? `<div class="plug-card-error" role="alert">${p.error}</div>` : ''}

        <div class="plug-card-foot">
          <span class="plug-foot-meta">${installed ? '本机受管组件 · 全部知识库可用' : '按需安装 · 一次安装全库共享'}</span>
          <div class="plug-foot-actions">
            <button class="btn sm ghost" type="button" data-card-action="detail" data-id="${p.id}">详情</button>
            ${primaryBtn}
          </div>
        </div>
      </article>
    `;
  }

  function renderDrawer() {
    const backdrop = document.getElementById('drawer-backdrop');
    if (!state.drawerId) {
      backdrop.hidden = true;
      backdrop.innerHTML = '';
      return;
    }
    const p = state.plugins.find(item => item.id === state.drawerId);
    if (!p) {
      backdrop.hidden = true;
      backdrop.innerHTML = '';
      return;
    }

    const busy = ['downloading', 'extracting', 'starting', 'uninstalling'].includes(p.phase);
    const installed = isInstalledPlugin(p);

    backdrop.hidden = false;
    backdrop.innerHTML = `
      <aside class="plug-drawer" role="region" aria-label="${p.name} 插件详情">
        <header class="plug-drawer-head">
          <div class="plug-drawer-crumb">插件 <span>/</span> <b>${p.shortName}</b></div>
          <button class="btn sm ghost" type="button" id="drawer-close" aria-label="关闭详情">关闭</button>
        </header>

        <div class="plug-drawer-scroll" id="drawer-scroll">
          <div class="plug-detail-hero">
            <div class="plug-logo lg ${p.logoClass}">${LOGOS[p.logoKey]}</div>
            <div class="plug-detail-hero-info">
              <h3>
                ${p.name}
                <span class="plug-badge" data-state="${p.phase}"><span class="dot"></span>${phaseLabel(p)}</span>
              </h3>
              <p>${p.subtitle} · ${p.version}</p>
            </div>
          </div>

          <div class="plug-detail-actions">
            ${installed ? `
              ${p.hasServiceControl ? `<button class="btn ${p.phase === 'stopped' ? 'primary' : ''}" type="button" disabled="${busy}" data-detail-action="${p.phase === 'stopped' ? 'start' : 'stop'}">${p.phase === 'stopped' ? ICONS.play : ICONS.stop}${p.phase === 'stopped' ? '启动文档服务' : '停止文档服务'}</button>` : ''}
              <button class="btn" type="button" data-detail-action="recheck">${ICONS.refresh}重新检查</button>
              <button class="btn" type="button" data-detail-action="reveal">${ICONS.folder}打开安装目录</button>
              <button class="btn danger" type="button" data-detail-action="ask-remove">${ICONS.trash}卸载</button>
            ` : `
              <button class="btn primary" type="button" ${busy ? 'disabled' : ''} data-detail-action="install">${ICONS.download}${busy ? phaseLabel(p) + '…' : p.phase === 'error' ? '重试下载' : '立即安装'}</button>
              <button class="btn" type="button" disabled data-detail-action="reveal">${ICONS.folder}打开安装目录</button>
            `}
          </div>

          ${state.confirmRemoveId === p.id ? `
            <div class="plug-confirm" role="alert">
              <span>卸载受管插件 <b>${p.shortName}</b>？知识库原件与索引均会保留。</span>
              <div class="plug-confirm-btns">
                <button class="btn sm" type="button" data-detail-action="cancel-remove">取消</button>
                <button class="btn sm danger-solid" type="button" data-detail-action="confirm-remove">确认卸载</button>
              </div>
            </div>
          ` : ''}

          ${state.notice ? `<div class="plug-accel-strip" role="status" style="margin:0">${ICONS.check}<span>${state.notice}</span></div>` : ''}

          ${(p.phase === 'downloading' || p.phase === 'extracting') ? `
            <section class="plug-section plug-download-box" role="status">
              <h4>
                <span>下载与安装进度</span>
                <span class="plug-badge" data-state="${p.phase}">${p.progress.percent}%</span>
              </h4>
              <div class="plug-progress-top">
                <span>${p.progress.file}</span>
                <b>${p.progress.doneMb} / ${p.progress.totalMb} MB</b>
              </div>
              <div class="plug-bar"><span style="width:${p.progress.percent}%"></span></div>
              <div class="plug-progress-sub">
                <span>当前线路：${p.progress.route}</span>
                <span>${p.progress.speed || '解包校验中'}</span>
              </div>
              <div style="font-size:11px;color:var(--set-muted)">下载任务在后台保持，切换设置页或关闭弹窗不会中断；完成后执行 SHA-256 校验。</div>
            </section>
          ` : ''}

          ${p.phase === 'error' && p.error ? `<div class="plug-card-error" role="alert">${p.error}</div>` : ''}

          <section class="plug-section">
            <h4>
              <span>下载源与加速策略</span>
              <span class="plug-tag ${p.githubAccel ? 'accel' : ''}">${p.githubAccel ? ICONS.zap + '同软件更新加速' : '官方镜像源'}</span>
            </h4>
            <div style="font-size:11.5px;color:var(--set-ink-2);line-height:1.6">
              ${p.githubAccel
                ? '含 GitHub 资源的安装包与解包工具统一复用软件更新器加速策略：直连优先，失败自动回退内置加速镜像；传输线路仅负责搬运，落盘前严格校验 SHA-256。'
                : '模型与推理运行时优先从国内镜像拉取，失败自动回退官方源，落盘前逐文件核验 SHA-256。'}
            </div>
            <div class="plug-route-list">
              ${p.routes.map(r => `
                <div class="plug-route-row ${r.tone === 'active' ? 'is-active' : ''}">
                  <div class="plug-route-main">
                    <b>${r.label}</b>
                    <code>${r.url}</code>
                  </div>
                  <span class="plug-route-status ${r.tone}">${r.status}</span>
                </div>
              `).join('')}
            </div>
          </section>

          <section class="plug-section">
            <h4>能力与影响范围</h4>
            <ul class="plug-cap-list">
              ${p.capabilities.map(c => `<li>${ICONS.check}<span>${c}</span></li>`).join('')}
            </ul>
          </section>

          <section class="plug-section">
            <h4>组件与许可信息</h4>
            <dl class="plug-meta">
              <dt>版本</dt><dd><code>${p.version}</code></dd>
              <dt>适用范围</dt><dd>${p.scope}（统一管理，不在单个知识库重复展示）</dd>
              <dt>预计占用</dt><dd>${p.sizeDetail}</dd>
              <dt>校验策略</dt><dd>${p.sha256}</dd>
              <dt>开源许可</dt><dd>${p.license}</dd>
              <dt>Logo 归属</dt><dd>${p.logoNote}</dd>
              <dt>安装位置</dt><dd><code>${p.installed ? p.dir : '未安装（安装后写入应用受管数据目录）'}</code></dd>
            </dl>
          </section>
        </div>
      </aside>
    `;

    // fix disabled attr on non-busy buttons rendered via template
    backdrop.querySelectorAll('button[disabled="false"]').forEach(btn => btn.removeAttribute('disabled'));
    backdrop.querySelector('#drawer-close')?.addEventListener('click', () => {
      state.drawerId = null;
      state.confirmRemoveId = null;
      render();
    });
    backdrop.querySelectorAll('[data-detail-action]').forEach(btn => {
      btn.addEventListener('click', () => handleAction(p.id, btn.getAttribute('data-detail-action')));
    });
  }

  function handleAction(id, action) {
    const p = state.plugins.find(item => item.id === id);
    if (!p) return;

    if (action === 'detail') {
      state.drawerId = p.id;
      state.confirmRemoveId = null;
      render();
      return;
    }
    if (action === 'install') {
      startDemoDownload(p.id);
      return;
    }
    if (action === 'stop') {
      p.phase = 'stopped';
      p.running = false;
      state.notice = `${p.shortName} 文档服务已停止；下次打开 Office 文档或点击启动时恢复。`;
      render();
      return;
    }
    if (action === 'start') {
      p.phase = 'ready';
      p.running = true;
      state.notice = `${p.shortName} 文档服务已启动就绪。`;
      render();
      return;
    }
    if (action === 'recheck') {
      state.notice = `已完成 ${p.shortName} 完整性与运行态检查：${phaseLabel(p)}。`;
      render();
      return;
    }
    if (action === 'reveal') {
      state.notice = `演示提示：正式软件将打开目录 ${p.dir}`;
      render();
      return;
    }
    if (action === 'ask-remove') {
      state.confirmRemoveId = p.id;
      render();
      return;
    }
    if (action === 'cancel-remove') {
      state.confirmRemoveId = null;
      render();
      return;
    }
    if (action === 'confirm-remove') {
      p.phase = 'missing';
      p.installed = false;
      p.running = false;
      p.error = '';
      state.confirmRemoveId = null;
      state.notice = `已卸载 ${p.shortName}，知识库文档与索引均已保留。`;
      render();
    }
  }

  function render() {
    const stage = document.getElementById('stage');
    const settingsModal = document.getElementById('settings-modal');
    const kbShell = document.getElementById('kb-handoff-shell');

    stage.classList.toggle('is-narrow', state.narrow);
    settingsModal.hidden = state.mode !== 'settings';
    kbShell.hidden = state.mode !== 'kb-handoff';

    const installedCount = state.plugins.filter(isInstalledPlugin).length;
    const availableCount = state.plugins.filter(isAvailablePlugin).length;
    const allCount = state.plugins.length;
    const activeDownloads = state.plugins.filter(p => p.phase === 'downloading' || p.phase === 'extracting').length;

    const navBadge = document.getElementById('nav-plugin-badge');
    if (navBadge) {
      navBadge.hidden = activeDownloads === 0;
      navBadge.textContent = String(activeDownloads);
    }

    document.getElementById('count-installed').textContent = String(installedCount);
    document.getElementById('count-available').textContent = String(availableCount);
    document.getElementById('count-all').textContent = String(allCount);

    document.querySelectorAll('.plug-tab').forEach(btn => {
      btn.setAttribute('aria-selected', String(btn.dataset.tab === state.tab));
    });

    const searchInput = document.getElementById('plug-search');
    if (searchInput && searchInput.value !== state.query) searchInput.value = state.query;

    const list = filteredPlugins();
    const grid = document.getElementById('plug-grid');
    const empty = document.getElementById('plug-empty');

    if (list.length === 0) {
      grid.hidden = true;
      grid.innerHTML = '';
      empty.hidden = false;
      if (state.query.trim()) {
        empty.innerHTML = `
          <b>未找到匹配「${state.query.trim()}」的插件</b>
          <p>请检查关键词，或清除搜索查看当前分类下的全部受管插件。</p>
          <button class="btn sm" type="button" id="clear-search-btn">清除搜索</button>
        `;
        empty.querySelector('#clear-search-btn')?.addEventListener('click', () => {
          state.query = '';
          render();
        });
      } else if (state.tab === 'available') {
        empty.innerHTML = `
          <b>所有受管插件均已安装</b>
          <p>当前没有待安装的插件，你可以切换到「已安装」管理服务或检查更新。</p>
          <button class="btn sm" type="button" id="goto-installed-btn">查看已安装</button>
        `;
        empty.querySelector('#goto-installed-btn')?.addEventListener('click', () => {
          state.tab = 'installed';
          render();
        });
      } else {
        empty.innerHTML = `
          <b>当前暂无已安装插件</b>
          <p>你可以切换到「未安装」按需下载 ONLYOFFICE 或本地语义模型，安装后全知识库共享。</p>
          <button class="btn sm primary" type="button" id="goto-available-btn">前往未安装</button>
        `;
        empty.querySelector('#goto-available-btn')?.addEventListener('click', () => {
          state.tab = 'available';
          render();
        });
      }
    } else {
      empty.hidden = true;
      grid.hidden = false;
      grid.innerHTML = list.map(renderCard).join('');
      grid.querySelectorAll('[data-open-detail]').forEach(card => {
        card.addEventListener('click', e => {
          if (e.target.closest('button')) return;
          state.drawerId = card.getAttribute('data-open-detail');
          state.confirmRemoveId = null;
          render();
        });
        card.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') {
            if (e.target.closest('button')) return;
            e.preventDefault();
            state.drawerId = card.getAttribute('data-open-detail');
            state.confirmRemoveId = null;
            render();
          }
        });
      });
      grid.querySelectorAll('[data-card-action]').forEach(btn => {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          handleAction(btn.getAttribute('data-id'), btn.getAttribute('data-card-action'));
        });
      });
    }

    renderDrawer();
  }

  function bindEvents() {
    document.querySelectorAll('.plug-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        state.tab = btn.dataset.tab;
        render();
      });
    });

    document.getElementById('plug-search')?.addEventListener('input', e => {
      state.query = e.target.value;
      render();
    });

    document.getElementById('refresh-all-btn')?.addEventListener('click', () => {
      state.notice = '已刷新全部插件状态与安装路径检测（演示数据）。';
      render();
    });

    document.getElementById('drawer-backdrop')?.addEventListener('click', e => {
      if (e.target === e.currentTarget) {
        state.drawerId = null;
        state.confirmRemoveId = null;
        render();
      }
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && state.drawerId) {
        state.drawerId = null;
        state.confirmRemoveId = null;
        render();
      }
    });

    document.getElementById('kb-jump-settings')?.addEventListener('click', () => {
      state.mode = 'settings';
      state.tab = 'all';
      state.drawerId = 'onlyoffice';
      state.notice = '已从知识库跳转至「设置 → 插件」并定位到 ONLYOFFICE。';
      const select = document.getElementById('scene-select');
      if (select) select.value = 'default';
      render();
    });

    document.getElementById('scene-select')?.addEventListener('change', e => {
      applyScene(e.target.value);
    });

    document.getElementById('theme-toggle')?.addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      syncTheme();
    });

    document.getElementById('kb-preview-toggle')?.addEventListener('click', () => {
      if (state.mode === 'settings') {
        applyScene('kb-handoff');
        const select = document.getElementById('scene-select');
        if (select) select.value = 'kb-handoff';
      } else {
        applyScene('default');
        const select = document.getElementById('scene-select');
        if (select) select.value = 'default';
      }
    });
  }

  function initFromQuery() {
    const params = new URLSearchParams(location.search);
    const theme = params.get('theme');
    if (theme === 'dark' || theme === 'light') state.theme = theme;
    const scene = params.get('scene') || 'default';
    const select = document.getElementById('scene-select');
    if (select && [...select.options].some(o => o.value === scene)) {
      select.value = scene;
    }
    applyScene(scene);
  }

  bindEvents();
  initFromQuery();
})();
