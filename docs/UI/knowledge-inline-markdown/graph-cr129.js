/* UI-CR129-v1 · 可操作合成样例。Three.js 许可见 vendor/three/LICENSE。 */
(() => {
  const { THREE: Three, OrbitControls } = window.NestGalaxyEngine;
  const groups = [
    { title: '知识库', color: '--primary-strong', origin: [-23, 2, 40], subjects: ['技术架构', '知识图谱', 'AI 授权', '全文索引', '自动同步', '检索工具', '原文定位', '派生知识', '本地目录', '实体证据', '发布版本', '权限校验'] },
    { title: '产品计划', color: '--violet', origin: [-142, 77, -45], subjects: ['本周目标', '排期与分工', '需求验证', '迭代范围', '需求来源', '项目角色', '交付安排', '用户场景', '里程碑'] },
    { title: '发布检查', color: '--teal', origin: [133, 66, -40], subjects: ['发布前检查', '版本记录', '构建验证', '运行环境', '差异检查', '发布条件', '恢复预案', '操作记录', '交付清单'] },
    { title: '验收清单', color: '--fic-folder', origin: [77, -113, 8], subjects: ['需求核对', '正常流程', '异常场景', '可用性', '布局检查', '权限回归', '主题检查', '节点查看', '同步状态'] }
  ];
  const sources = ['architecture', 'markdown', 'release', 'acceptance'];
  const nodes = [], edges = [];
  groups.forEach(({ title, subjects, color, origin }, group) => {
    const parentId = nodes.length;
    nodes.push({ id: parentId, group, title, color, kind: group ? '文档' : '主题', position: origin });
    subjects.forEach((subject, index) => {
      const angle = index * 2.39996 + group * .82;
      const radius = 29 + (index % 4) * 9;
      const id = nodes.length;
      const position = [origin[0] + radius * Math.cos(angle), origin[1] + radius * Math.sin(angle), origin[2] + (index % 5 - 2) * 25];
      nodes.push({ id, group, title: subject, color, kind: '章节', position });
      edges.push([parentId, id]);
      if (index > 2 && index % 3) edges.push([id - 2, id]);
    });
    if (group) edges.push([0, parentId]);
  });
  nodes.forEach(node => {
    node.related = edges.filter(edge => edge.includes(node.id)).map(edge => nodes[edge.find(id => id !== node.id)]);
    node.radius = node.related.length >= 12 ? 12 : node.related.length >= 8 ? 8 : node.related.length >= 3 ? 5 : 3;
  });
  const ranked = [...nodes].sort((a, b) => b.related.length - a.related.length || a.id - b.id);
  const messages = {
    empty: '暂无知识图谱。', loading: '正在读取知识图谱…', failed: '暂时无法读取知识图谱。',
    denied: '当前无权查看知识图谱。', unsupported: '此环境暂时无法显示三维图谱。', building: '正在建立知识图谱…'
  };
  const fixture = document.getElementById('graph-scene');
  let current;

  function mount(host) {
    const stage = host.querySelector('.kb-graph');
    const badge = stage.querySelector('.kb-graph-sync');
    const state = stage.querySelector('.kb-graph-state');
    const panel = stage.querySelector('.kb-graph-details');
    const detailBody = panel.querySelector('.kb-graph-detail-body');
    const close = panel.querySelector('button');
    const labelLayer = stage.querySelector('.kb-graph-labels');
    const announcement = stage.querySelector('.kb-graph-announcement');
    badge.hidden = !['syncing', 'building'].includes(fixture.value);

    function showState(key) {
      state.hidden = false;
      state.querySelector('p').textContent = messages[key];
      state.querySelector('button').hidden = key !== 'failed';
      state.querySelector('button').onclick = () => { fixture.value = 'ready'; fixture.dispatchEvent(new Event('change')); };
    }
    if (fixture.value in messages) { showState(fixture.value); return; }

    let renderer;
    try { renderer = new Three.WebGLRenderer({ antialias: true, alpha: true }); }
    catch { showState('unsupported'); return; }

    const canvas = renderer.domElement;
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', '三维知识图谱');
    canvas.setAttribute('aria-describedby', 'kb-graph-instructions');
    stage.prepend(canvas);
    renderer.setClearAlpha(0);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    const scene = new Three.Scene();
    const camera = new Three.PerspectiveCamera(45, 1, 1, 4000);
    const controls = new OrbitControls(camera, canvas);
    controls.minDistance = 100;
    const direction = new Three.Vector3(.25, .23, 1).normalize();
    const geometry = new Three.SphereGeometry(1, 20, 14);
    const positions = nodes.map(node => new Three.Vector3(...node.position));
    const theme = getComputedStyle(stage);
    const materials = new Map(groups.map(({ color }) => [color, new Three.MeshStandardMaterial({ color: theme.getPropertyValue(color).trim(), roughness: .52 })]));
    const highlightMaterial = new Three.MeshStandardMaterial({ color: theme.getPropertyValue('--primary').trim() });
    const nodeMeshes = nodes.map(node => {
      const mesh = new Three.Mesh(geometry, materials.get(node.color));
      mesh.position.copy(positions[node.id]);
      mesh.scale.setScalar(node.radius);
      mesh.userData.node = node;
      scene.add(mesh);
      return mesh;
    });
    const edgeGeometry = new Three.BufferGeometry().setFromPoints(edges.flatMap(([from, to]) => [positions[from], positions[to]]));
    const edgeMaterial = new Three.LineBasicMaterial({ color: theme.getPropertyValue('--primary-strong').trim(), transparent: true, opacity: .24 });
    const light = new Three.DirectionalLight(0xffffff, 2.3);
    light.position.set(-150, 240, 270);
    scene.add(new Three.LineSegments(edgeGeometry, edgeMaterial), new Three.AmbientLight(0xffffff, 1.65), light);
    const labels = new Map(nodes.map(node => {
      const label = document.createElement('button');
      label.className = 'kb-graph-label';
      label.textContent = node.title;
      label.style.visibility = 'hidden';
      label.onclick = () => openNode(node, label);
      labelLayer.append(label);
      const width = label.getBoundingClientRect().width || Math.min(124, node.title.length * 12 + 10);
      label.hidden = true;
      label.style.visibility = '';
      return [node.id, { label, width }];
    }));
    let selected, keyboardNode, returnFocus, start, frame, width = 0, height = 0, fitDistance;
    let needsDraw = true;
    const invalidate = () => { needsDraw = true; };
    controls.addEventListener('change', invalidate);
    canvas.onfocus = canvas.onblur = invalidate;

    function openNode(node, focusTarget) {
      selected = node;
      returnFocus = focusTarget;
      panel.querySelector('h2').textContent = node.title;
      detailBody.querySelector('[data-node-kind]').textContent = `${node.kind} · ${node.related.length} 个相邻节点`;
      detailBody.querySelector('[data-node-source]').textContent = `${['技术架构', '产品计划', '发布检查', '验收清单'][node.group]}.md · 合成样例`;
      const list = detailBody.querySelector('ul');
      list.replaceChildren(...node.related.map(neighbor => {
        const item = document.createElement('li');
        item.textContent = neighbor.title;
        return item;
      }));
      detailBody.querySelector('button').onclick = () => window.kbReview.openDocument(sources[node.group]);
      detailBody.scrollTop = 0;
      panel.hidden = false;
      close.focus({ preventScroll: true });
      invalidate();
    }

    function closePanel() {
      selected = undefined;
      panel.hidden = true;
      (returnFocus && !returnFocus.hidden && returnFocus.isConnected ? returnFocus : canvas).focus({ preventScroll: true });
      invalidate();
    }
    close.onclick = closePanel;
    stage.onkeydown = event => {
      if (event.key === 'Escape' && !panel.hidden) { event.preventDefault(); closePanel(); }
      if (event.target !== canvas) return;
      if (['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].includes(event.key)) {
        event.preventDefault();
        const index = ranked.indexOf(keyboardNode);
        const step = ['ArrowUp', 'ArrowRight'].includes(event.key) ? 1 : -1;
        keyboardNode = ranked[index < 0 ? 0 : (index + step + ranked.length) % ranked.length];
        announcement.textContent = keyboardNode.title;
        invalidate();
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openNode(keyboardNode || ranked[0], canvas);
      }
    };

    const ray = new Three.Raycaster();
    canvas.onpointerdown = event => { start = event.button === 0 && event.isPrimary ? [event.clientX, event.clientY] : undefined; };
    canvas.onpointercancel = () => { start = undefined; };
    canvas.onpointerup = event => {
      if (!start) return;
      const moved = Math.hypot(event.clientX - start[0], event.clientY - start[1]);
      start = undefined;
      if (moved > 5) return;
      const rect = canvas.getBoundingClientRect();
      ray.setFromCamera(new Three.Vector2((event.clientX - rect.left) / width * 2 - 1, 1 - (event.clientY - rect.top) / height * 2), camera);
      const hit = ray.intersectObjects(nodeMeshes, false)[0];
      if (hit) { keyboardNode = hit.object.userData.node; openNode(keyboardNode, canvas); }
    };

    const resize = new ResizeObserver(() => {
      width = stage.clientWidth;
      height = stage.clientHeight;
      if (!width || !height) return;
      const aspect = width / height;
      const zoom = fitDistance ? camera.position.distanceTo(controls.target) / fitDistance : 1;
      if (!fitDistance) camera.position.copy(direction);
      const offset = camera.position.clone().sub(controls.target).normalize();
      fitDistance = Math.max(505, 480 / aspect);
      controls.maxDistance = fitDistance * 2.6;
      camera.position.copy(controls.target).addScaledVector(offset, fitDistance * zoom);
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
      controls.update();
      invalidate();
    });
    resize.observe(stage);

    const projection = new Three.Vector3();
    function draw() {
      frame = requestAnimationFrame(draw);
      if (!needsDraw || !width || !height) return;
      needsDraw = false;
      renderer.render(scene, camera);
      const scale = fitDistance / camera.position.distanceTo(controls.target);
      const limit = scale >= 1.65 ? 12 : scale >= 1.2 ? 7 : width < 550 ? 3 : 4;
      const priority = selected || (document.activeElement === canvas && keyboardNode);
      const candidates = priority ? [priority, ...ranked.filter(node => node !== priority)] : ranked;
      const visible = new Set();
      const occupied = [];
      for (const node of candidates) {
        const { width: labelWidth, label } = labels.get(node.id);
        if (visible.size >= limit) break;
        projection.copy(positions[node.id]).project(camera);
        const x = (projection.x + 1) * width / 2;
        const distance = camera.position.distanceTo(positions[node.id]);
        const y = (1 - projection.y) * height / 2 + Math.min(20, node.radius * height / distance * 1.2) + 4;
        const box = [x - labelWidth / 2 - 6, y - 2, x + labelWidth / 2 + 6, y + 22];
        if (projection.z > 1 || projection.z < -1 || box[0] < 4 || box[2] > width - 4 || box[1] < 4 || box[3] > height - 4) continue;
        if (occupied.some(([l, t, r, b]) => box[0] < r && box[2] > l && box[1] < b && box[3] > t)) continue;
        occupied.push(box);
        visible.add(node.id);
        label.style.left = `${x}px`;
        label.style.top = `${y}px`;
      }
      nodes.forEach(node => {
        const { label } = labels.get(node.id);
        if (label.hidden === visible.has(node.id)) label.hidden = !visible.has(node.id);
        if (node === selected) label.setAttribute('aria-pressed', 'true');
        else if (label.hasAttribute('aria-pressed')) label.removeAttribute('aria-pressed');
        const material = node === priority ? highlightMaterial : materials.get(node.color);
        if (nodeMeshes[node.id].material !== material) nodeMeshes[node.id].material = material;
      });
    }
    current = {
      setSyncing(active) { badge.hidden = !active; },
      updateTheme() {
        materials.forEach((material, color) => material.color.set(theme.getPropertyValue(color).trim()));
        edgeMaterial.color.set(theme.getPropertyValue('--primary-strong').trim());
        highlightMaterial.color.set(theme.getPropertyValue('--primary').trim());
        invalidate();
      },
      inspect: () => {
        const center = positions[0].clone().project(camera);
        return { nodes: nodes.length, sizes: [...new Set(nodes.map(node => node.radius))], camera: camera.position.toArray(), distance: camera.position.distanceTo(controls.target), target: controls.target.toArray(), hub: [(center.x + 1) * width / 2, (1 - center.y) * height / 2] };
      },
      dispose() {
        cancelAnimationFrame(frame);
        resize.disconnect();
        controls.dispose();
        geometry.dispose(); edgeGeometry.dispose(); edgeMaterial.dispose(); highlightMaterial.dispose();
        materials.forEach(material => material.dispose());
        renderer.dispose();
        canvas.remove();
      }
    };
    draw();
  }

  window.kbGraphDesign = {
    render() {
      return `<section class="kb-graph" aria-label="知识图谱画布" data-design-version="UI-CR129-v1">
        <p class="kb-graph-instructions" id="kb-graph-instructions">拖动旋转，右键拖动平移，滚轮缩放。点击节点，或用方向键选中节点后按回车查看详情。</p>
        <div class="kb-graph-labels"></div><div class="kb-graph-announcement" role="status"></div>
        <div class="kb-graph-sync" role="status" hidden>自动同步中</div>
        <aside class="kb-graph-details" aria-labelledby="kb-graph-node-title" hidden>
          <header><h2 id="kb-graph-node-title"></h2><button type="button" aria-label="关闭节点详情">×</button></header>
          <div class="kb-graph-detail-body" tabindex="0" aria-label="节点详情内容"><p data-node-kind></p><p data-node-source></p><h3>关联节点</h3><ul></ul><button type="button">打开来源文档</button></div>
        </aside>
        <div class="kb-graph-state" hidden><p role="status"></p><button type="button" hidden>重试</button></div>
      </section>`;
    },
    mount,
    unmount() { current?.dispose(); current = undefined; },
    inspect() { return current?.inspect(); }
  };

  fixture.onchange = () => {
    if (document.getElementById('workspace-view').hidden || document.getElementById('workspace-detail').dataset.tool !== 'graph') return;
    if (current && ['ready', 'syncing'].includes(fixture.value)) current.setSyncing(fixture.value === 'syncing');
    else window.knowledgeDesign.refreshGraph();
  };
  new MutationObserver(() => current?.updateTheme()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
})();
