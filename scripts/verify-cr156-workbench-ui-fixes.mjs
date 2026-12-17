import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(path, 'utf8');
let checks = 0;
const check = (label, condition) => { assert.ok(condition, label); checks++; };

const ws = read('src/modules/projects/Workspace.tsx');
const css = read('src/modules/projects/projects.css');
const ed = read('src/modules/editor/index.tsx');
const wb = read('src/modules/servers/Workbench.tsx');
const st = read('src/store/app.tsx');
const sprite = read('public/ui/icon-sprite.svg');
const hostList = read('src/modules/servers/HostList.tsx');

/* 1. 设计页左轨：文字 mark 恢复为 UI-CR073 设计稿图标 */
check('设计页左轨不再使用文字 mark', !ws.includes('design-rail-mark') && !css.includes('design-rail-mark'));
check('设计页四分区图标与 UI-CR073 一致',
  /key: "PRD".*icon: "fileText"/.test(ws) && /key: "UI".*icon: "layers"/.test(ws)
  && /key: "LLD".*icon: "code"/.test(ws) && /key: "DB".*icon: "database"/.test(ws));
check('设计页左轨使用 Icon 渲染', /DESIGN_SECTIONS\.map\(item => .*<Icon name=\{item\.icon\}/.test(ws));
check('设计页左轨保留名称与切换', /<span>\{item\.label\}<\/span>/.test(ws) && /onClick=\{\(\) => setSection\(item\.key\)\}/.test(ws));
check('四个图标名存在于 sprite', ['fileText', 'layers', 'code', 'database'].every(name => sprite.includes(`id="${name}"`)));

/* 2. 编码区左栏：资源管理与 Git 管理共享同一宽度控制器 */
check('CodePane 不再使用独立的 code-git 控制器', !ws.includes('"code-git"') && !ws.includes('gitPane'));
check('CodePane 共享 leftPane 默认 351', /const leftPane = usePaneWidth\(`code:\$\{project\.id\}:\$\{project\.rootUri\}`, "files", \{ default: 351,/.test(ws));
check('CodePane 复用文件树宽度键', ws.includes('`code:${project.id}:${project.rootUri}`, "files"'));
check('CodePane 将 leftPane 传给 CodeArea', ws.includes('<CodeArea rootUri={project.rootUri} projectId={project.id} hideTree={leftTab === "git"} visible={visible} leftPane={leftPane} />'));
check('Git 面板与 ResizeHandle 使用 leftPane', /<div \{\.\.\.leftPane\.paneProps\}[^\n]*code-git-panel[^\n]*<ResizeHandle pane=\{leftPane\}/.test(ws));
check('CodeArea 接受可选 leftPane', ed.includes('leftPane?: PaneWidthController') && ed.includes('const treePane = leftPane ?? ownTreePane'));
check('hideTree 时文件树隐藏（共享控制器）', ed.includes('hidden={hideTree || !treePane.visible}'));

/* 3. 服务器工作台：切换页签不断开；断开后切回不自动重连 */
check('Workbench 不再在可见性 cleanup 中断开连接', !wb.includes('serverDisconnect(') && !/import \{[^}]*serverDisconnect/.test(wb));
check('visible cleanup 不再取消连接序号', !/return \(\) => \{\s*loadSeq\.current \+= 1;\s*connectSeq\.current \+= 1;/.test(wb));
check('connect current() 不依赖 visible', wb.includes('const current = () => mounted.current && currentHostId.current === hostId && seq === connectSeq.current && remoteAllowed();'));
check('openSeq 来源为 windows 的 server:<hostId>', wb.includes('item.key === `server:${hostId}`') && wb.includes('windowState?.openSeq'));
check('handledOpenSeq 控制自动试连重置', wb.includes('handledOpenSeq.current === openSeq') && wb.includes('handledOpenSeq.current = openSeq'));
check('windowOpen=false 才取消进行中的连接', wb.includes('if (windowOpen) return;') && wb.includes('connectSeq.current += 1;'));
check('未连接状态与重新连接按钮', wb.includes('未连接') && wb.includes('重新连接') && wb.includes('disconnected'));
check('connPhase connecting 严格判断', wb.includes('const connecting = !connected && connPhase === "connecting"'));
check('store 的 openSeq 只在 openObject 自增', st.includes('openSeq?: number') && /const openSeq = \+\+openSeqCounter\.current;/.test(st));
check('closeWindow 仍会断开 server:', /if \(key\.startsWith\("server:"\)\)/.test(st) && /api\.serverDisconnect\(hostId\)/.test(st));
check('从列表打开仍走 openObject（自动试连）', hostList.includes('openObject({ page: "server", hostId: h.id })'));

console.log(`CR-156 工作区三项界面修正源码断言 ${checks}/${checks} 通过；未验证浏览器视觉、动态滚动或真实 SSH。`);
