import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { EntityGraphData } from '../../api/knowledge-entities';
import { createGalaxyEdges } from './entityGalaxyEdges';
import { entityGalaxyGroups, entityGalaxyLayout } from './entityGalaxyLayout';

interface Props {
  libraryId: string;
  graph: EntityGraphData;
  visible?: boolean;
  selected?: string;
  onNode: (id: string, trigger: HTMLElement) => void;
}

function themeToken(name: string, fallback: string, host: HTMLElement) {
  const value = getComputedStyle(host).getPropertyValue(name).trim();
  return value || fallback;
}

function themeNodeColor(kind: string, host: HTMLElement, group?: number) {
  if (group !== undefined) {
    const themed = [['--primary-strong', '#2b6cf6'], ['--violet', '#6f5bd6'], ['--teal', '#0f9f8f'], ['--warning', '#b76a00']];
    const [token, fallback] = themed[group % themed.length];
    return themeToken(token, fallback, host);
  }
  const token = ({
    产品: '--violet', 软件: '--primary-strong', 能力: '--teal', 数据库: '--teal',
    处理过程: '--warning', 组织: '--success', 人物: '--danger',
  } as Record<string, string>)[kind];
  let hash = 0;
  for (const char of kind) hash = Math.imul(hash ^ char.charCodeAt(0), 31) >>> 0;
  const fallback = ['#2b6cf6', '#6f5bd6', '#0f9f8f', '#b76a00'][hash % 4];
  return themeToken(token ?? ['--primary-strong', '--violet', '--teal', '--warning'][hash % 4], fallback, host);
}

function nodeSize(degree: number) {
  return degree >= 12 ? 12 : degree >= 8 ? 8 : degree >= 3 ? 5 : 3;
}

/** Theme-aware WebGL graph. Only canvas gestures change the camera; details are
 * rendered outside this scene so opening or closing the side panel keeps the view. */
export function EntityGalaxyScene({ libraryId, graph, visible = true, selected = '', onNode }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const announcement = useRef<HTMLSpanElement>(null);
  const onNodeRef = useRef(onNode);
  onNodeRef.current = onNode;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const invalidate = useRef<() => void>(() => {});
  const [failure, setFailure] = useState('');
  const cameraState = useRef<{ position: number[]; target: number[] } | null>(null);
  const publication = JSON.stringify([libraryId, graph.generation, graph.sourceRevision]);
  const cameraPublication = useRef('');

  useEffect(() => {
    const element = host.current, labelLayer = labels.current;
    if (!element || !labelLayer || !visible) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); }
    catch {
      setFailure('三维绘图暂不可用。');
      element.dataset.webgl = 'unavailable';
      return;
    }
    setFailure('');
    element.dataset.webgl = 'ready';
    const canvas = renderer.domElement;
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', '三维知识图谱');
    canvas.setAttribute('aria-describedby', 'ekg-graph-help');
    element.prepend(canvas);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearAlpha(0);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(48, 1, 1, 10000);
    // Canvas and visible labels share wheel input. A label's click does not start a drag.
    const controls = new OrbitControls(camera, element);
    controls.minDistance = 36;
    controls.maxDistance = 7000;

    const positions = entityGalaxyLayout(libraryId, graph);
    const { groups } = entityGalaxyGroups(graph.nodes, graph.edges);
    const pointMap = new Map([...positions].map(([id, position]) => [id, new THREE.Vector3(...position)]));
    const bounds = new THREE.Box3().setFromPoints([...pointMap.values()]);
    const center = pointMap.size ? bounds.getCenter(new THREE.Vector3()) : new THREE.Vector3();
    const radius = Math.max(45, ...[...pointMap.values()].map(position => position.distanceTo(center)));
    const direction = new THREE.Vector3(.25, .23, 1).normalize();
    const baseDistance = Math.max(radius * 2.65, 490);
    const cameraCanRestore = Boolean(cameraState.current && cameraPublication.current === libraryId);
    if (cameraCanRestore && cameraState.current) {
      camera.position.fromArray(cameraState.current.position);
      controls.target.fromArray(cameraState.current.target);
    } else {
      camera.position.copy(center).addScaledVector(direction, baseDistance);
      controls.target.copy(center);
    }
    cameraPublication.current = libraryId;

    scene.add(new THREE.AmbientLight(0xffffff, 1.75));
    const light = new THREE.DirectionalLight(0xffffff, 1.9);
    light.position.set(100, 200, 300);
    scene.add(light);

    const theme = {
      primary: themeToken('--primary-strong', '#2b6cf6', element),
    };
    const nodeColors = () => new Map(graph.nodes.map(node => [node.id, themeNodeColor(node.kind, element, groups.get(node.id))]));
    const initialColors = nodeColors();
    const nodeGeometry = new THREE.SphereGeometry(1, 20, 14);
    const materials = new Map([...new Set(initialColors.values())].map(color => [color, new THREE.MeshStandardMaterial({ color, metalness: .08, roughness: .46, emissive: color, emissiveIntensity: .12 })]));
    const nodesByColor = new Map<string, string[]>();
    for (const node of graph.nodes) {
      const key = `${node.kind}:${groups.get(node.id) ?? 'unassigned'}`;
      const members = nodesByColor.get(key) ?? [];
      members.push(node.id);
      nodesByColor.set(key, members);
    }

    const neighborSets = new Map<string, Set<string>>();
    for (const edge of graph.edges) {
      if (edge.source === edge.target) continue;
      for (const [from, to] of [[edge.source, edge.target], [edge.target, edge.source]]) {
        const neighbors = neighborSets.get(from) ?? new Set<string>();
        neighbors.add(to); neighborSets.set(from, neighbors);
      }
    }
    const degrees = new Map([...neighborSets].map(([id, neighbors]) => [id, neighbors.size]));
    const bases = new Map(graph.nodes.map(node => [node.id, nodeSize(degrees.get(node.id) ?? 0)]));
    const batches = new Map<string, { batch: THREE.InstancedMesh; index: number }>();
    const pickables: THREE.Object3D[] = [];
    const matrix = new THREE.Matrix4();
    function setSize(id: string, size: number) {
      const instance = batches.get(id), point = pointMap.get(id);
      if (!instance || !point) return;
      matrix.makeScale(size, size, size).setPosition(point);
      instance.batch.setMatrixAt(instance.index, matrix);
      instance.batch.instanceMatrix.needsUpdate = true;
    }
    for (const ids of nodesByColor.values()) {
      const color = initialColors.get(ids[0])!;
      const batch = new THREE.InstancedMesh(nodeGeometry, materials.get(color)!, ids.length);
      batch.userData.nodes = ids;
      batch.frustumCulled = false;
      ids.forEach((id, index) => {
        batches.set(id, { batch, index });
        setSize(id, bases.get(id)!);
      });
      scene.add(batch);
      pickables.push(batch);
    }

    const edges = graph.edges.flatMap(edge => {
      const from = pointMap.get(edge.source), to = pointMap.get(edge.target);
      if (!from || !to || from.distanceToSquared(to) <= 1) return [];
      if (edge.directed === false) {
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([from, to]), new THREE.LineDashedMaterial({ color: themeToken('--muted-2', '#a4abb5', element), dashSize: 7, gapSize: 5, transparent: true, opacity: .6 }));
        line.computeLineDistances();
        scene.add(line);
        return [];
      }
      return [{ from: from.toArray(), to: to.toArray(), type: edge.predicate, id: edge.id, highlighted: false }];
    });
    const edgeStyle = createGalaxyEdges(edges);
    edgeStyle.line.material.blending = THREE.NormalBlending;
    edgeStyle.line.material.opacity = .27;
    function paintEdges(primary: string) {
      const color = new THREE.Color(primary);
      for (const attribute of [edgeStyle.line.geometry.getAttribute('color'), edgeStyle.markers.geometry.getAttribute('color')]) {
        for (let i = 0; i < attribute.count; i++) attribute.setXYZ(i, color.r, color.g, color.b);
        attribute.needsUpdate = true;
      }
    }
    paintEdges(theme.primary);
    scene.add(edgeStyle.line, edgeStyle.markers);
    edgeStyle.markers.userData.decorative = true;

    const nodeMap = new Map(graph.nodes.map(node => [node.id, node]));
    const ranked = [...graph.nodes].sort((a, b) => (degrees.get(b.id) ?? 0) - (degrees.get(a.id) ?? 0) || a.id.localeCompare(b.id));
    const labelEntries = new Map<string, { button: HTMLButtonElement; width: number; height: number }>();
    for (const node of ranked) {
      const button = document.createElement('button');
      button.className = 'ekg-galaxy-label';
      button.type = 'button';
      button.textContent = node.label;
      button.setAttribute('aria-label', `${node.label} · ${node.kind}`);
      button.setAttribute('aria-pressed', 'false');
      button.style.visibility = 'hidden';
      button.onpointerdown = event => { if (event.button === 0 && event.pointerType !== 'touch') event.stopPropagation(); };
      button.onclick = () => onNodeRef.current(node.id, button);
      labelLayer.append(button);
      labelEntries.set(node.id, { button, width: Math.max(30, button.getBoundingClientRect().width), height: Math.max(18, button.getBoundingClientRect().height) });
      button.style.visibility = '';
      button.hidden = true;
    }

    let dirty = true;
    let keyboardNode: string | undefined;

    const ray = new THREE.Raycaster();
    let pointer: [number, number] | null = null;
    const pointerDown = (event: PointerEvent) => {
      pointer = event.target === canvas && event.isPrimary && event.button === 0 ? [event.clientX, event.clientY] : null;
    };
    const pointerCancel = () => { pointer = null; };
    const pointerUp = (event: PointerEvent) => {
      if (!pointer || Math.hypot(event.clientX - pointer[0], event.clientY - pointer[1]) > 5) { pointer = null; return; }
      pointer = null;
      const box = canvas.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2((event.clientX - box.left) / box.width * 2 - 1, -(event.clientY - box.top) / box.height * 2 + 1), camera);
      const hit = ray.intersectObjects(pickables, false)[0];
      if (!hit || hit.instanceId == null) return;
      const id = hit.object.userData.nodes?.[hit.instanceId];
      if (id && nodeMap.has(id)) { keyboardNode = id; onNodeRef.current(id, canvas); }
    };
    element.addEventListener('pointerdown', pointerDown);
    element.addEventListener('pointercancel', pointerCancel);
    element.addEventListener('pointerup', pointerUp);

    let width = 0, height = 0, initialDistance = baseDistance, firstMeasure = true;
    const measure = () => {
      width = element.clientWidth;
      height = element.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      edgeStyle.resize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      const aspect = width / height;
      const zoom = firstMeasure ? 1 : camera.position.distanceTo(controls.target) / initialDistance;
      initialDistance = Math.max(490, radius / (Math.sin(THREE.MathUtils.degToRad(24)) * Math.min(1, aspect)) * 1.08);
      if (firstMeasure && !cameraCanRestore) {
        camera.position.copy(center).addScaledVector(direction, initialDistance);
        controls.target.copy(center);
      } else if (!firstMeasure) {
        const offset = camera.position.clone().sub(controls.target).normalize();
        camera.position.copy(controls.target).addScaledVector(offset, initialDistance * zoom);
      }
      firstMeasure = false;
      controls.update();
      dirty = true;
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(element);

    const projected = new THREE.Vector3();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let paintTime = 0;
    let stopped = false;
    controls.addEventListener('change', () => { dirty = true; });
    const draw = () => {
      if (stopped) return;
      frame = requestAnimationFrame(draw);
      const now = performance.now();
      const animate = !reducedMotion.matches && edges.length > 0 && now - paintTime > 1000 / 24;
      if (!width || !height || document.hidden || (!animate && !dirty)) return;
      if (animate) edgeStyle.setTime(now / 1000);
      paintTime = now;
      const refreshLabels = dirty;
      dirty = false;
      if (!refreshLabels) { renderer.render(scene, camera); return; }
      const zoom = initialDistance / Math.max(1, camera.position.distanceTo(controls.target));
      const maxLabels = zoom >= 1.65 ? 12 : zoom >= 1.2 ? 7 : width <= 520 ? 3 : 4;
      const preferred = selectedRef.current || (document.activeElement === canvas ? keyboardNode : '');
      const ordered = preferred ? [nodeMap.get(preferred), ...ranked.filter(node => node.id !== preferred)].filter((node): node is NonNullable<typeof node> => Boolean(node)) : ranked;
      const visibleIds = new Set<string>(), boxes: Array<[number, number, number, number]> = [];
      for (const node of ordered) {
        if (visibleIds.size >= maxLabels) break;
        const point = pointMap.get(node.id)!;
        projected.copy(point).project(camera);
        if (projected.z > 1 || projected.z < -1) continue;
        const label = labelEntries.get(node.id)!;
        const x = (projected.x + 1) * width / 2;
        const nodeRadius = (bases.get(node.id) ?? 3) * height / Math.max(120, camera.position.distanceTo(point)) * 1.2;
        const y = (1 - projected.y) * height / 2 + Math.max(9, Math.min(18, nodeRadius)) + 4;
        const rect: [number, number, number, number] = [x - label.width / 2 - 6, y - 2, x + label.width / 2 + 6, y + label.height + 2];
        if (rect[0] < 4 || rect[2] > width - 4 || rect[1] < 4 || rect[3] > height - 4) continue;
        if (boxes.some(([left, top, right, bottom]) => rect[0] < right && rect[2] > left && rect[1] < bottom && rect[3] > top)) continue;
        boxes.push(rect);
        visibleIds.add(node.id);
        label.button.style.left = `${x}px`;
        label.button.style.top = `${y}px`;
      }
      for (const node of graph.nodes) {
        const label = labelEntries.get(node.id)!;
        label.button.hidden = !visibleIds.has(node.id);
        label.button.setAttribute('aria-pressed', String(node.id === selectedRef.current));
        setSize(node.id, (bases.get(node.id) ?? 3) * (node.id === preferred ? 1.32 : 1));
      }
      renderer.render(scene, camera);
    };
    invalidate.current = () => { dirty = true; };
    frame = requestAnimationFrame(draw);

    let previousTheme = `${document.documentElement.dataset.theme ?? 'light'}`;
    const updateTheme = () => {
      const nextTheme = `${document.documentElement.dataset.theme ?? 'light'}`;
      if (previousTheme === nextTheme) return;
      previousTheme = nextTheme;
      onThemeChange();
    };
    const themeObserver = new MutationObserver(updateTheme);
    const onThemeChange = () => {
      const nextPrimary = themeToken('--primary-strong', '#2b6cf6', element);
      const nextMuted = new THREE.Color(themeToken('--muted-2', '#a4abb5', element));
      (edgeStyle.line.material as THREE.LineBasicMaterial).vertexColors = true;
      paintEdges(nextPrimary);
      scene.traverse(object => {
        if (!(object instanceof THREE.Line) || object === edgeStyle.line || object instanceof THREE.LineSegments) return;
        const material = object.material as THREE.LineDashedMaterial;
        material.color.copy(nextMuted);
        material.needsUpdate = true;
      });
      const mapping = nodeColors();
      for (const ids of nodesByColor.values()) {
        const id = ids[0];
        const instance = batches.get(id)!;
        const color = mapping.get(id)!;
        const replacement = materials.get(color) ?? new THREE.MeshStandardMaterial({ color, metalness: .08, roughness: .46, emissive: color, emissiveIntensity: .12 });
        if (!materials.has(color)) materials.set(color, replacement);
        instance.batch.material = replacement;
      }
      dirty = true;
    };
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    const onFocus = () => { dirty = true; };
    canvas.addEventListener('focus', onFocus);
    canvas.addEventListener('blur', onFocus);
    const onKeyDown = (event: KeyboardEvent) => {
      if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'Enter', ' '].includes(event.key)) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        const node = nodeMap.get(keyboardNode ?? selectedRef.current) ?? ranked[0];
        if (node) onNodeRef.current(node.id, canvas);
        return;
      }
      event.preventDefault();
      const current = ranked.findIndex(node => node.id === keyboardNode);
      const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1;
      const node = ranked[event.key === 'Home' || current < 0 ? 0 : (current + step + ranked.length) % ranked.length];
      if (!node) return;
      keyboardNode = node.id;
      if (announcement.current) announcement.current.textContent = node.label;
      dirty = true;
    };
    canvas.addEventListener('keydown', onKeyDown);

    const onLost = (event: Event) => { event.preventDefault(); stopped = true; cancelAnimationFrame(frame); setFailure('三维绘图上下文已中断。'); element.dataset.webgl = 'lost'; };
    const onRestored = () => { stopped = false; setFailure(''); element.dataset.webgl = 'ready'; dirty = true; frame = requestAnimationFrame(draw); };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    return () => {
      invalidate.current = () => {};
      stopped = true;
      cameraState.current = { position: camera.position.toArray(), target: controls.target.toArray() };
      cancelAnimationFrame(frame);
      themeObserver.disconnect();
      resize.disconnect();
      controls.dispose();
      element.removeEventListener('pointerdown', pointerDown);
      element.removeEventListener('pointercancel', pointerCancel);
      element.removeEventListener('pointerup', pointerUp);
      canvas.removeEventListener('focus', onFocus);
      canvas.removeEventListener('blur', onFocus);
      canvas.removeEventListener('keydown', onKeyDown);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      scene.traverse(object => {
        if (object instanceof THREE.InstancedMesh) object.dispose();
        const mesh = object as THREE.Mesh;
        mesh.geometry?.dispose();
        if (mesh.material) for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) material.dispose();
      });
      materials.forEach(material => material.dispose());
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      labelLayer.replaceChildren();
    };
  }, [libraryId, publication, graph, visible]);

  useEffect(() => {
    invalidate.current();
  }, [selected]);

  return <div className="ekg-galaxy-viewport" ref={host} aria-label="可旋转三维知识图谱">
    <div className="ekg-galaxy-labels" ref={labels} />
    <span ref={announcement} className="ekg-sr-only" role="status" />
    <span id="ekg-graph-help" className="ekg-sr-only">拖动旋转，右键拖动平移，滚轮缩放。聚焦画布后可用方向键选择节点、回车查看详情。</span>
    {failure && <p className="ekg-webgl-failure" role="alert">{failure}</p>}
  </div>;
}
