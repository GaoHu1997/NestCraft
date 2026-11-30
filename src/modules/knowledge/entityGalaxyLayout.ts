import type { EntityGraphData } from '../../api/knowledge-entities';
export type Point3 = [number, number, number];
const generations = new Map<string, Map<string, Point3>>();
function seed(text: string) { let h = 2166136261; for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }
function seededPoint(id: string, radius: number): Point3 { const a = seed(id) / 4294967296 * Math.PI * 2, y = seed(`${id}:y`) / 4294967296 * 2 - 1, r = Math.sqrt(1 - y * y); return [Math.cos(a) * r * radius, y * radius, Math.sin(a) * r * radius]; }

/** Same library/publication/entity keeps its position when a scoped query grows.
 * New nodes relax with bounded spring/repulsion forces around fixed known nodes.
 * No Math.random, array-index positions, whole-graph query or network access. */
export function entityGalaxyLayout(library: string, graph: EntityGraphData): Map<string, Point3> {
  const key = JSON.stringify([library, graph.generation, graph.sourceRevision]);
  let cached = generations.get(key);
  if (!cached) { cached = new Map(); generations.set(key, cached); if (generations.size > 4) generations.delete(generations.keys().next().value!); }
  const nodes = [...graph.nodes].sort((a, b) => a.id.localeCompare(b.id));
  const positions = new Map<string, Point3>();
  const fresh = new Set<string>();
  for (const node of nodes) {
    const previous = cached.get(node.id);
    if (previous) { positions.set(node.id, [...previous]); continue; }
    fresh.add(node.id);
    const point = seededPoint(`${key}:${node.id}`, 160), cluster = seededPoint(node.kind, 70);
    positions.set(node.id, point.map((n, i) => n + cluster[i]) as Point3);
  }
  const edges = graph.edges.filter(e => positions.has(e.source) && positions.has(e.target)).slice(0, 1000);
  // Existing positions are anchors. Thus changing filter, selection or depth
  // never shuffles known entities to new array-dependent coordinates.
  const points = nodes.map(node => positions.get(node.id)!);
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const springs = edges.map(edge => [index.get(edge.source)!, index.get(edge.target)!]);
  const movable = nodes.map(node => fresh.has(node.id));
  const force = new Float64Array(points.length * 3);
  for (let iteration = 0; iteration < 48 && fresh.size; iteration++) {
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
      const distance = Math.max(1, Math.sqrt(dx * dx + dy * dy + dz * dz)), weight = (distance - 110) * 0.025 / distance;
      const ai = i * 3, bi = j * 3;
      if (movable[i]) { force[ai] += dx * weight; force[ai+1] += dy * weight; force[ai+2] += dz * weight; }
      if (movable[j]) { force[bi] -= dx * weight; force[bi+1] -= dy * weight; force[bi+2] -= dz * weight; }
    }
    for (let i = 0; i < points.length; i++) if (movable[i]) {
      const position = points[i];
      for (let axis = 0; axis < 3; axis++) position[axis] += Math.max(-5, Math.min(5, force[i*3+axis] - position[axis] * 0.001));
    }
  }
  for (const [id, position] of positions) if (cached.size < 10000 || cached.has(id)) cached.set(id, [...position]);
  return positions;
}
