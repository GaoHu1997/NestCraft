/*!
MIT License
  
  Copyright (c) 2025 DeusData
  
  Permission is hereby granted, free of charge, to any person obtaining a copy
  of this software and associated documentation files (the "Software"), to deal
  in the Software without restriction, including without limitation the rights
  to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
  copies of the Software, and to permit persons to whom the Software is
  furnished to do so, subject to the following conditions:
  
  The above copyright notice and this permission notice shall be included in all
  copies or substantial portions of the Software.
  
  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
  IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
  FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
  LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
  SOFTWARE.

Screen-space edge shader adapted from https://github.com/DeusData/codebase-memory-mcp
Revision d5e39e5a4838bbc6988dae487dbdb75fa914b64f, graph-ui/src/graph/EdgePulseLayer.tsx.
*/
import * as T from 'three';
const vertexShader = `
uniform float uTime;
uniform vec2 uViewport;
uniform float uArrowScale;
attribute vec3 arrowStart;
attribute vec3 arrowEnd;
attribute vec4 arrowFlow;
attribute vec3 color;
varying vec3 vColor;
varying float vAlpha;
bool clipPlane(float a, float b, inout vec2 range) {
    if (a < 0.0 && b < 0.0) return false;
    if (a < 0.0) range.x = max(range.x, a / (a - b));
    if (b < 0.0) range.y = min(range.y, a / (a - b));
    return range.x <= range.y;
}
void main() {
    float head = 0.04 + fract(uTime / 6.0 + arrowFlow.z) * 0.92;
    float fraction = clamp((head - arrowFlow.x) / max(0.000001, arrowFlow.y - arrowFlow.x), 0.0, 1.0);
    vec4 a = projectionMatrix * modelViewMatrix * vec4(arrowStart, 1.0);
    vec4 b = projectionMatrix * modelViewMatrix * vec4(arrowEnd, 1.0);
    // Clip before dividing by w. Near-camera crossings must not flip direction
    // or create giant triangles when a source is behind the camera.
    vec2 range = vec2(0.0, 1.0);
    bool visible = clipPlane(a.w - 0.0001, b.w - 0.0001, range);
    visible = clipPlane(a.w + a.z, b.w + b.z, range) && visible;
    visible = clipPlane(a.w - a.z, b.w - b.z, range) && visible;
    visible = clipPlane(a.w + a.x, b.w + b.x, range) && visible;
    visible = clipPlane(a.w - a.x, b.w - b.x, range) && visible;
    visible = clipPlane(a.w + a.y, b.w + b.y, range) && visible;
    visible = clipPlane(a.w - a.y, b.w - b.y, range) && visible;
    if (!visible) {
        gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
        vColor = color; vAlpha = 0.0;
        return;
    }
    vec4 clippedA = mix(a, b, range.x), clippedB = mix(a, b, range.y);
    vec2 direction = (clippedB.xy / max(0.0001, clippedB.w) - clippedA.xy / max(0.0001, clippedA.w)) * uViewport * 0.5;
    float screenLength = length(direction);
    bool safeProjection = a.w > 0.0001 && b.w > 0.0001 && a.z >= -a.w && b.z >= -b.w;
    // Measure original divided endpoints directly: the clipped world-space
    // fraction is not a linear screen-space fraction under perspective.
    float projectedSegment = screenLength;
    if (safeProjection) projectedSegment = length((b.xy / b.w - a.xy / a.w) * uViewport * 0.5);
    float edgeLength = safeProjection ? projectedSegment / max(0.000001, arrowFlow.y - arrowFlow.x) : screenLength;
    bool closeUp = !safeProjection || edgeLength > max(uViewport.x, uViewport.y) * 1.5;
    bool headHere = head >= arrowFlow.x && head < arrowFlow.y && fraction >= range.x && fraction <= range.y;
    vec4 center = mix(a, b, fraction);
    if (closeUp && screenLength > 64.0) {
        // Long edges need a marker in their visible span rather than spending
        // most of the animation off-screen. Require at least 64 visible pixels
        // per fallback marker so curve tessellation cannot flood the view.
        float progress = fract(uTime * 42.0 / max(24.0, screenLength) + arrowFlow.z + arrowFlow.x);
        vec3 from = clippedA.xyz / max(0.0001, clippedA.w);
        vec3 to = clippedB.xyz / max(0.0001, clippedB.w);
        center = vec4(mix(from, to, 0.04 + progress * 0.92), 1.0);
        headHere = true;
    }
    direction = screenLength > 0.0001 ? direction / screenLength : vec2(1.0, 0.0);
    vec2 normal = vec2(-direction.y, direction.x);
    // Distant, subpixel edges must not grow arrow-shaped spikes. Keep the
    // screen cap, then taper the marker with its projected relationship.
    float markerReach = range.x > 0.0 || range.y < 1.0 ? min(edgeLength, screenLength) : edgeLength;
    float arrowScale = min(uArrowScale, max(0.15, markerReach * 0.08));
    vec2 pixelOffset = (direction * position.x + normal * position.y) * arrowScale;
    center.xy += pixelOffset * 2.0 / max(uViewport, vec2(1.0)) * center.w;
    gl_Position = center;
    vColor = color;
    vAlpha = visible && headHere && screenLength > 0.01 ? arrowFlow.w * smoothstep(2.0, 12.0, markerReach) : 0.0;
}`;
const fragmentShader = `
varying vec3 vColor;
varying float vAlpha;
void main() {
    if (vAlpha <= 0.0) discard;
    gl_FragColor = vec4(vColor, vAlpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`;

interface EdgeStroke {
  from: number[];
  to: number[];
  type: string;
  highlighted: boolean;
  id: string;
}

const palette = ['#579fc7', '#ad7acf', '#72b877', '#49b8b0', '#d58c60', '#8294d7', '#71a089', '#84939d'];
const triangle = [[1, 0], [-.65, .4], [-.65, -.4]];

function phase(id: string) {
  let hash = 2166136261;
  for (const c of id) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619) >>> 0;
  return hash / 4294967296;
}

export function createGalaxyEdges(edges: EdgeStroke[]) {
  const position: number[] = [], start: number[] = [], end: number[] = [];
  const triangleColors: number[] = [], flow: number[] = [], linePositions: number[] = [], lineColors: number[] = [];
  const focused = edges.some(edge => edge.highlighted);
  for (const { from, to, type, highlighted, id } of edges) {
    const color = new T.Color(highlighted ? '#ffd475' : palette[Math.floor(phase(type) * palette.length)]);
    const intensity = highlighted ? .85 : focused ? .24 : .62;
    const rgb = [color.r, color.g, color.b], lineRgb = rgb.map(c => c * intensity);
    linePositions.push(...from, ...to);
    lineColors.push(...lineRgb, ...lineRgb);
    const motion = phase(id), alpha = (highlighted ? .75 : focused ? .24 : .65) * .3;
    for (const [x, y] of triangle) {
      position.push(x, y, 0); start.push(...from); end.push(...to); triangleColors.push(...rgb);
      flow.push(0, 1, motion, alpha);
    }
  }
  const attribute = (data: number[], size: number) => new T.Float32BufferAttribute(data, size);
  const line = new T.LineSegments(new T.BufferGeometry().setAttribute('position', attribute(linePositions, 3)).setAttribute('color', attribute(lineColors, 3)),
    new T.LineBasicMaterial({ vertexColors: true, transparent: true, blending: T.AdditiveBlending, depthWrite: false, toneMapped: false }));
  const uniforms = { uTime: { value: 0 }, uViewport: { value: new T.Vector2(1, 1) }, uArrowScale: { value: 1.2 } };
  const geometry = new T.BufferGeometry().setAttribute('position', attribute(position, 3)).setAttribute('arrowStart', attribute(start, 3))
    .setAttribute('arrowEnd', attribute(end, 3)).setAttribute('color', attribute(triangleColors, 3)).setAttribute('arrowFlow', attribute(flow, 4));
  const markers = new T.Mesh(geometry, new T.ShaderMaterial({ uniforms, vertexShader, fragmentShader, transparent: true, depthWrite: false, side: T.DoubleSide }));
  markers.frustumCulled = false; markers.renderOrder = 4;
  return {
    line, markers,
    setTime(time: number) { uniforms.uTime.value = time; },
    resize(width: number, height: number) {
      uniforms.uViewport.value.set(width, height);
      uniforms.uArrowScale.value = Math.min(2.7, Math.max(1.2, Math.min(width, height) * .0054));
    },
  };
}
