import type { EntityGraphData } from '../../api/knowledge-entities';
export type Point3 = [number, number, number];
const generations = new Map<string, Map<string, Point3>>();
function seed(text: string) { let h = 2166136261; for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }
function seededPoint(id: string, radius: number): Point3 { const a = seed(id) / 4294967296 * Math.PI * 2, y = seed(`${id}:y`) / 4294967296 * 2 - 1, r = Math.sqrt(1 - y * y); return [Math.cos(a) * r * radius, y * radius, Math.sin(a) * r * radius]; }

export function entityGalaxyGroups(nodes: EntityGraphData['nodes'], edges: EntityGraphData['edges']) {
  const adjacency = new Map<string, Set<string>>(nodes.map(node => [node.id, new Set()]));
  for (const { source, target } of edges) {
    if (source === target) continue;
    adjacency.get(source)?.add(target);
    adjacency.get(target)?.add(source);
  }
  const ranked = [...nodes].sort((a, b) => adjacency.get(b.id)!.size - adjacency.get(a.id)!.size || a.id.localeCompare(b.id));
  const roots = ranked.filter(node => adjacency.get(node.id)!.size >= 4).slice(0, Math.ceil(Math.sqrt(nodes.length) / 2));
  if (roots.length < 2) return { roots: [], groups: new Map<string, number>() };
  const groups = new Map(roots.map((node, index) => [node.id, index]));
  let frontier = roots.map(node => node.id);
  while (frontier.length) {
    const next: string[] = [];
    for (const id of frontier) for (const neighbor of adjacency.get(id) ?? []) {
      if (groups.has(neighbor) || !adjacency.has(neighbor)) continue;
      groups.set(neighbor, groups.get(id)!);
      next.push(neighbor);
    }
    frontier = next;
  }
  return { roots, groups };
}

/** Same library/publication/entity keeps its position when a scoped query grows.
 * New nodes relax with bounded spring/repulsion forces around fixed known nodes.
 * No Math.random, array-index positions, whole-graph query or network access. */
export function entityGalaxyLayout(library: string, graph: EntityGraphData): Map<string, Point3> {
  const key = JSON.stringify([library, graph.generation, graph.sourceRevision]);
  let cached = generations.get(key);
  if (!cached) { cached = new Map(); generations.set(key, cached); if (generations.size > 4) generations.delete(generations.keys().next().value!); }
  const nodes = [...graph.nodes].sort((a, b) => a.id.localeCompare(b.id));
  const edges = graph.edges.filter(e => e.source !== e.target).slice(0, 1000);
  const { roots, groups } = entityGalaxyGroups(nodes, edges);
  const anchors = roots.map((node, index): Point3 => {
    if (!index) return [0, 0, 20];
    const angle = -2.55 + (index - 1) * Math.PI * 2 / Math.max(1, roots.length - 1);
    return [Math.cos(angle) * 145, -Math.sin(angle) * 112, seededPoint(node.id, 44)[2]];
  });
  const anchorByNode = new Map(roots.map((node, index) => [node.id, anchors[index]]));
  const memberCounts = new Map<number, number>();
  for (const group of groups.values()) memberCounts.set(group, (memberCounts.get(group) ?? 0) + 1);
  const positions = new Map<string, Point3>();
  const fresh = new Set<string>();
  for (const node of nodes) {
    const previous = cached.get(node.id);
    if (previous) { positions.set(node.id, [...previous]); continue; }
    const anchor = anchorByNode.get(node.id);
    if (anchor) { positions.set(node.id, [...anchor]); continue; }
    fresh.add(node.id);
    const group = groups.get(node.id);
    if (group !== undefined) {
      const spread = Math.min(118, 22 + Math.sqrt(memberCounts.get(group) ?? 1) * 9);
      const point = seededPoint(node.id, spread);
      positions.set(node.id, point.map((value, axis) => value + anchors[group][axis]) as Point3);
      continue;
    }
    const point = seededPoint(`${key}:${node.id}`, 160), cluster = seededPoint(node.kind, 70);
    positions.set(node.id, point.map((n, i) => n + cluster[i]) as Point3);
  }
  // Existing positions are anchors. Thus changing filter, selection or depth
  // never shuffles known entities to new array-dependent coordinates.
  const points = nodes.map(node => positions.get(node.id)!);
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const springs = edges.filter(edge => index.has(edge.source) && index.has(edge.target)).map(edge => [index.get(edge.source)!, index.get(edge.target)!]);
  const movable = nodes.map(node => fresh.has(node.id));
  const force = new Float64Array(points.length * 3);
  const groupByIndex = nodes.map(node => groups.get(node.id));
  for (let iteration = 0; iteration < 32 && fresh.size; iteration++) {
    force.fill(0);
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      if (!movable[i] && !movable[j]) continue;
      const a = points[i], b = points[j], dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
      const squared = Math.max(1, dx * dx + dy * dy + dz * dz), weight = 4500 / (Math.sqrt(squared) * (squared + 80));
      const ai = i * 3, bi = j * 3;
      if (movable[i]) { force[ai] += dx * weight; force[ai+1] += dy * weight; force[ai+2] += dz * weight; }
      if (movable[j]) { force[bi] -= dx * weight; force[bi+1] -= dy * weight; force[bi+2] -= dz * weight; }
    }
    for (const [i, j] of springs) {
      if (!movable[i] && !movable[j]) continue;
      const a = points[i], b = points[j], dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const sameGroup = groupByIndex[i] !== undefined && groupByIndex[i] === groupByIndex[j];
      const distance = Math.max(1, Math.sqrt(dx * dx + dy * dy + dz * dz));
      const weight = (distance - (sameGroup ? 44 : 105)) * (sameGroup ? .032 : .012) / distance;
      const ai = i * 3, bi = j * 3;
      if (movable[i]) { force[ai] += dx * weight; force[ai+1] += dy * weight; force[ai+2] += dz * weight; }
      if (movable[j]) { force[bi] -= dx * weight; force[bi+1] -= dy * weight; force[bi+2] -= dz * weight; }
    }
    for (let i = 0; i < points.length; i++) if (movable[i]) {
      const position = points[i];
      const group = groupByIndex[i];
      for (let axis = 0; axis < 3; axis++) {
        const offset = position[axis] - (group === undefined ? 0 : anchors[group][axis]);
        position[axis] += Math.max(-5, Math.min(5, force[i*3+axis] - offset * (group === undefined ? .001 : .022)));
      }
    }
  }
  for (const [id, position] of positions) if (cached.size < 10000 || cached.has(id)) cached.set(id, [...position]);
  return positions;
}
