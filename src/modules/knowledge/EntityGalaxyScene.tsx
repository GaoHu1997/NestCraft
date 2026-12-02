import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { EntityGraphData } from '../../api/knowledge-entities';
import { createGalaxyEdges } from './entityGalaxyEdges';
import { entityGalaxyLayout } from './entityGalaxyLayout';

const palette = ['#9c9bf7', '#5ecbe7', '#f1b86b', '#78d6a4', '#f39bb5', '#89a8f2'];
export function entityKindColor(kind: string) {
  const known: Record<string, string> = { 产品: '#9c9bf7', 软件: '#9c9bf7', 能力: '#5ecbe7', 数据库: '#5ecbe7', 处理过程: '#f1b86b', 组织: '#78d6a4', 人物: '#f39bb5' };
  if (known[kind]) return known[kind];
  let hash = 0; for (const c of kind) hash = (hash * 31 + c.charCodeAt(0)) >>> 0; return palette[hash % palette.length];
}
interface Props { libraryId: string; graph: EntityGraphData; selected: string | null; pathEdges: string[]; fit: number; autoRotate?: boolean; onNode: (id: string) => void; onEdge: (id: string) => void; }

/** Real perspective WebGL scene. Rendering data is only an authorized query
 * result; graph traversal and path decisions live in the backend. */
export function EntityGalaxyScene({ libraryId, graph, selected, pathEdges, fit, autoRotate = false, onNode, onEdge }: Props) {
  const host = useRef<HTMLDivElement>(null), labels = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onNode, onEdge }); callbacks.current = { onNode, onEdge };
  const [failure, setFailure] = useState('');
  const cameraState = useRef<{ position: number[]; target: number[] } | null>(null);
  const cameraPublication = useRef('');
  const orbit = useRef<OrbitControls | null>(null);
  const previousFit = useRef(fit);
  const autoRotateRef = useRef(autoRotate);
  autoRotateRef.current = autoRotate;
  const selection = useRef(selected); selection.current = selected;
  const paintSelection = useRef<(id: string | null) => void>(() => {});
  useEffect(() => {
    const element = host.current, layer = labels.current; if (!element || !layer) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false }); } catch { setFailure('三维绘图不可用，请通过实体清单和关系证据继续浏览。'); element.dataset.webgl = 'unavailable'; return; }
    setFailure(''); element.dataset.webgl = 'ready'; element.prepend(renderer.domElement);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); renderer.setClearColor('#080e18');
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(48, 1, 1, 10000);
    const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true; controls.dampingFactor = 0.12; controls.minDistance = 40; controls.maxDistance = 4000;
    controls.autoRotateSpeed = 0.55;
    controls.autoRotate = autoRotateRef.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    orbit.current = controls;
    const layout = entityGalaxyLayout(libraryId, graph);
    const bounds = new THREE.Box3().setFromPoints([...layout.values()].map(p => new THREE.Vector3(...p)));
    const center = layout.size ? bounds.getCenter(new THREE.Vector3()) : new THREE.Vector3();
    const radius = Math.max(45, ...[...layout.values()].map(p => new THREE.Vector3(...p).distanceTo(center)));
    const publication = JSON.stringify([libraryId, graph.generation, graph.sourceRevision]);
    if (cameraState.current && previousFit.current === fit && cameraPublication.current === publication) { camera.position.fromArray(cameraState.current.position); controls.target.fromArray(cameraState.current.target); }
    else { camera.position.copy(center).add(new THREE.Vector3(radius * 0.75, radius * 0.6, radius * 2.35)); controls.target.copy(center); }
    previousFit.current = fit; cameraPublication.current = publication;
    scene.add(new THREE.AmbientLight(0xffffff, 1.7)); const light = new THREE.DirectionalLight(0xffffff, 2.2); light.position.set(100, 200, 300); scene.add(light);
    const positions = new Map<string, THREE.Vector3>();
    graph.nodes.forEach(node => { positions.set(node.id, new THREE.Vector3(...layout.get(node.id)!)); });
    const degree = new Map<string, number>();
    graph.edges.forEach(edge => {
      degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1);
      degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1);
    });
    const baseSize = new Map(graph.nodes.map(node => [node.id, Math.min(13, 5.5 + Math.log2(1 + (degree.get(node.id) ?? 0)) * 1.35)]));
    const pickable: THREE.Object3D[] = [], labelObjects: { button: HTMLButtonElement; position: THREE.Vector3 }[] = [];
    const nodeGroups = new Map<string, string[]>(), buttons = new Map<string, HTMLButtonElement>();
    const instances = new Map<string, { batch: THREE.InstancedMesh; index: number }>();
    const matrix = new THREE.Matrix4();
    graph.nodes.forEach(node => {
      const color = entityKindColor(node.kind), ids = nodeGroups.get(color) ?? []; ids.push(node.id); nodeGroups.set(color, ids);
      const button = document.createElement('button'); button.type = 'button'; button.textContent = node.label; button.title = `${node.label} · ${node.kind}`; button.setAttribute('aria-pressed', 'false'); button.onclick = () => callbacks.current.onNode(node.id); layer.append(button); buttons.set(node.id, button); labelObjects.push({ button, position: positions.get(node.id)! });
    });
    function setNodeSize(id: string, size: number) {
      const instance = instances.get(id); if (!instance) return;
      matrix.makeScale(size, size, size).setPosition(positions.get(id)!);
      instance.batch.setMatrixAt(instance.index, matrix); instance.batch.instanceMatrix.needsUpdate = true;
    }
    for (const [color, ids] of nodeGroups) {
      const batch = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 20, 14), new THREE.MeshStandardMaterial({ color, metalness: 0.15, roughness: 0.35, emissive: color, emissiveIntensity: 0.18 }), ids.length);
      batch.userData.nodes = ids; batch.frustumCulled = false;
      ids.forEach((id, index) => { instances.set(id, { batch, index }); setNodeSize(id, baseSize.get(id) ?? 8); }); scene.add(batch); pickable.push(batch);
    }
    const path = new Set(pathEdges), edgeIds: string[] = [];
    const strokes = createGalaxyEdges(graph.edges.flatMap(edge => {
      const from = positions.get(edge.source), to = positions.get(edge.target);
      if (!from || !to || from.distanceToSquared(to) <= 1) return [];
      if (edge.directed === false) {
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([from, to]), new THREE.LineDashedMaterial({ color: '#b49cfa', dashSize: 7, gapSize: 5, transparent: true, opacity: 0.75 }));
        line.computeLineDistances();
        line.userData.undirectedId = edge.id;
        scene.add(line); pickable.push(line);
        return [];
      }
      edgeIds.push(edge.id);
      return [{ from: from.toArray(), to: to.toArray(), type: edge.predicate, highlighted: path.has(edge.id), id: `${edge.source}:${edge.target}:${edge.predicate}` }];
    }));
    strokes.line.userData.edgeIds = edgeIds;
    scene.add(strokes.line, strokes.markers); pickable.push(strokes.line);
    let painted: string | null = null, dirty = true;
    paintSelection.current = id => {
      if (painted) { setNodeSize(painted, baseSize.get(painted) ?? 8); buttons.get(painted)?.setAttribute('aria-pressed', 'false'); }
      if (id) { setNodeSize(id, (baseSize.get(id) ?? 8) * 1.45); buttons.get(id)?.setAttribute('aria-pressed', 'true'); }
      painted = id; dirty = true;
    };
    paintSelection.current(selection.current);
    const ray = new THREE.Raycaster(); ray.params.Line = { threshold: 5 }; let down: [number, number] | null = null;
    const pointerDown = (event: PointerEvent) => { down = [event.clientX, event.clientY]; };
    const pointerUp = (event: PointerEvent) => {
      if (!down || Math.hypot(event.clientX - down[0], event.clientY - down[1]) > 5) return;
      const box = renderer.domElement.getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2((event.clientX - box.left) / box.width * 2 - 1, -(event.clientY - box.top) / box.height * 2 + 1), camera);
      const hit = ray.intersectObjects(pickable, false)[0]; if (!hit) return;
      const node = hit.object.userData.nodes?.[hit.instanceId ?? -1];
      const edge = hit.object.userData.undirectedId ?? hit.object.userData.edgeIds?.[hit.instanceId ?? Math.floor((hit.index ?? -2) / 2)];
      if (node) callbacks.current.onNode(node); else if (edge) callbacks.current.onEdge(edge);
    };
    let frame = 0;
    const lost = (event: Event) => { event.preventDefault(); cancelAnimationFrame(frame); lastFrame = null; setFailure('三维绘图上下文已丢失，请通过实体清单和关系证据继续浏览。'); element.dataset.webgl = 'lost'; };
    const restored = () => { setFailure(''); element.dataset.webgl = 'ready'; dirty = true; draw(performance.now()); };
    renderer.domElement.addEventListener('pointerdown', pointerDown); renderer.domElement.addEventListener('pointerup', pointerUp); renderer.domElement.addEventListener('webglcontextlost', lost); renderer.domElement.addEventListener('webglcontextrestored', restored);
    let width = 1, height = 1, hasViewport = false;
    const measure = () => {
      hasViewport = element.clientWidth > 0 && element.clientHeight > 0;
      if (!hasViewport) return;
      width = element.clientWidth; height = element.clientHeight;
      renderer.setSize(width, height, false); strokes.resize(width, height);
      camera.aspect = width / height; camera.updateProjectionMatrix(); dirty = true;
    };
    measure(); const resize = new ResizeObserver(measure); resize.observe(element);
    const projected = new THREE.Vector3();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let lastFrame: number | null = null, elapsed = 0, markerPaintTime = 0;
    const resetClock = () => { lastFrame = null; };
    document.addEventListener('visibilitychange', resetClock);
    reducedMotion.addEventListener('change', resetClock);
    const draw = (now: number) => {
      const moving = controls.update();
      const animateMarkers = hasViewport && edgeIds.length > 0 && !document.hidden && !reducedMotion.matches;
      if (animateMarkers && lastFrame !== null) elapsed += Math.min(.1, Math.max(0, now - lastFrame) / 1000);
      lastFrame = animateMarkers ? now : null;
      const refreshLabels = moving || dirty;
      if (hasViewport && !document.hidden && (refreshLabels || (animateMarkers && elapsed - markerPaintTime >= 1 / 24))) {
        if (animateMarkers) { strokes.setTime(elapsed); markerPaintTime = elapsed; }
        dirty = false; renderer.render(scene, camera);
        if (refreshLabels) labelObjects.forEach(({ button, position }) => { projected.copy(position).project(camera); button.style.left = `${(projected.x * 0.5 + 0.5) * width}px`; button.style.top = `${(-projected.y * 0.5 + 0.5) * height + 20}px`; button.style.display = Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 || projected.z > 1 ? 'none' : ''; });
      }
      frame = requestAnimationFrame(draw);
    }; draw(performance.now());
    return () => {
      cameraState.current = { position: camera.position.toArray(), target: controls.target.toArray() };
      orbit.current = null;
      cancelAnimationFrame(frame); resize.disconnect(); controls.dispose();
      document.removeEventListener('visibilitychange', resetClock); reducedMotion.removeEventListener('change', resetClock);
      renderer.domElement.removeEventListener('pointerdown', pointerDown); renderer.domElement.removeEventListener('pointerup', pointerUp); renderer.domElement.removeEventListener('webglcontextlost', lost); renderer.domElement.removeEventListener('webglcontextrestored', restored);
      paintSelection.current = () => {};
      scene.traverse(object => { const renderable = object as THREE.Mesh; if (object instanceof THREE.InstancedMesh) object.dispose(); renderable.geometry?.dispose(); if (renderable.material) for (const material of Array.isArray(renderable.material) ? renderable.material : [renderable.material]) material.dispose(); });
      renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove(); layer.replaceChildren();
    };
  }, [libraryId, graph, pathEdges, fit]);
  useEffect(() => {
    if (!orbit.current) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    orbit.current.autoRotate = autoRotate && !reduced;
  }, [autoRotate]);
  useEffect(() => paintSelection.current(selected), [selected]);
  return <div className="ekg-galaxy-viewport" ref={host} aria-label="可旋转三维实体图"><div className="ekg-galaxy-labels" ref={labels} />{failure ? <p className="ekg-webgl-failure" role="alert">{failure}</p> : <span className="ekg-galaxy-hint">拖动旋转 · 右键平移 · 滚轮缩放 · 点击节点或关系查看证据</span>}</div>;
}
