declare module "simple-mind-map" {
  export interface MapNode { isRoot: boolean; getData(key: string): unknown; setText(text: string): void }
  export default class MindMap {
    static usePlugin(plugin: unknown): typeof MindMap;
    constructor(options: Record<string, unknown>);
    renderer: { root: MapNode; activeNodeList: MapNode[]; textEdit: { hideEditTextBox(): void } };
    view: { fit(): void; enlarge(): void; narrow(): void };
    on(event: string, listener: (...args: any[]) => void): void;
    execCommand(command: string, ...args: unknown[]): void;
    getData(withConfig?: boolean): unknown;
    getSvgData(options?: Record<string, unknown>): { svgHTML: string };
    setLayout(layout: string): void;
    setThemeConfig(config: Record<string, unknown>): void;
    setMode(mode: "readonly" | "edit"): void;
    resize(): void;
    destroy(): void;
  }
}
declare module "simple-mind-map/src/plugins/Drag" { const Drag: unknown; export default Drag; }
