import { createRoot } from 'react-dom/client';
import { CardGraph, computeGraphLayout } from '../src/modules/knowledge/CardGraph';
import '../src/modules/knowledge/card-graph.css';
import type { CardAnchor, CardLink, CardType, KnowledgeCard } from '../src/api/knowledge-cards';

// CR-137 v3 微星节点验证夹具：真实 CardGraph + 隔离合成 IPC；不连接真实知识库或 Tauri 宿主。
const q = new URLSearchParams(location.search);
const state = q.get('state') ?? 'normal';
if (q.get('theme')) document.documentElement.dataset.theme = q.get('theme')!;

const HUB_METHOD = 'hub-method';
const HUB_CONCEPT = 'hub-concept';
const hubTitles: Record<string, string> = { [HUB_METHOD]: '分层检索法', [HUB_CONCEPT]: '证据锚点' };
const titles = ['先命中枢纽再展开案例', '案例：检索改造复盘', 'P95 延迟 84 毫秒', '离线缓存何时失效？', '模型抽取应后置', '全量命题化会膨胀', '锚点按内容重定位', '跨文档桥接需枢纽', '引用必须逐字命中', '知识卡片与切片区别', '撤回后不留检索痕迹', '候选卡需人工接受'];
const cardTypes: CardType[] = ['claim', 'case', 'data', 'question'];

const anchor = (id: string): CardAnchor => ({
  anchorId: `a-${id}`, noteId: `note-${id}`, relativeUri: `资料/${id}.md`, chunkOrdinal: 1,
  quote: '引用必须逐字命中，改删后应如实显示过期。', startByte: 0, endByte: 22, sourceHash: `h-${id}`, status: 'current',
});
const card = (id: string, cardType: CardType, title: string, hubIds: string[]): KnowledgeCard => ({
  cardId: id, libraryId: 'lib', relativeUri: `.cards/${id}.card.md`, cardType, subtype: 'verify', title,
  body: `这是「${title}」的合成验证正文，只用于检查节点尺寸、悬停与点选。`, qualifier: '合成验证条件',
  origin: 'rule', status: 'active', revision: 0, createdAt: 0, updatedAt: 0, anchors: [anchor(id)],
  entities: ['检索', '知识卡片'], hubIds,
});
const cards: KnowledgeCard[] = [
  card(HUB_METHOD, 'method', hubTitles[HUB_METHOD], []),
  card(HUB_CONCEPT, 'concept', hubTitles[HUB_CONCEPT], []),
  ...Array.from({ length: 12 }, (_, index) => {
    const number = index + 1;
    const id = `card-${String(number).padStart(2, '0')}`;
    return card(id, cardTypes[number % 4], titles[index], [number % 3 === 0 ? HUB_CONCEPT : HUB_METHOD]);
  }),
];
const link = (linkId: string, fromCardId: string, toCardId: string, predicate = 'supports'): CardLink => ({
  linkId, fromCardId, predicate, toCardId, rationale: '合成验证关系', scope: 'intra', status: 'active',
});
const links: CardLink[] = [
  link('l01', HUB_METHOD, 'card-01', 'uses_method'),
  link('l02', HUB_METHOD, 'card-05', 'uses_method'),
  link('l03', HUB_METHOD, 'card-07', 'uses_method'),
  link('l04', HUB_METHOD, 'card-08', 'uses_method'),
  link('l05', HUB_CONCEPT, 'card-03', 'defines'),
  link('l06', HUB_CONCEPT, 'card-06', 'defines'),
  link('l07', HUB_CONCEPT, 'card-09', 'defines'),
  link('l08', HUB_CONCEPT, 'card-12', 'defines'),
  link('l09', 'card-01', 'card-02', 'exemplifies'),
  link('l10', 'card-04', 'card-05', 'qualifies'),
  link('l11', 'card-07', 'card-11', 'supports'),
  link('l12', 'card-08', 'card-09', 'supports'),
  link('l13', 'card-10', 'card-11', 'contrasts_with'),
  link('l14', 'card-02', 'card-06', 'contradicts'),
];

const graphLayout = computeGraphLayout(cards, links);
(window as any).__test = {
  cards,
  links,
  hubIds: [HUB_METHOD, HUB_CONCEPT],
  titles,
  hubTitles,
  positions: [...graphLayout.positions.entries()],
  initialView: { yaw: -0.44, pitch: 0.21, dist: 495 },
};
(window as any).__TAURI_INTERNALS__ = {
  transformCallback: (_fn: unknown) => 1,
  unregisterCallback: () => {},
  invoke: async (command: string) => {
    if (state === 'denied') throw 'KB_ACCESS_DENIED';
    if (command === 'kb_cards_graph') return state === 'empty' ? { cards: [], links: [], hubs: [] } : { cards, links, hubs: [HUB_METHOD, HUB_CONCEPT] };
    if (command === 'kb_card_review_queue') return [];
    if (command === 'kb_card_recheck') return { checked: 0, relocated: 0, stale: 0, failed: 0 };
    if (command === 'kb_cards_auto_run') return { documentsTotal: 0, documentsDone: 0, documentsAttempted: 0, documentsSkipped: 0, documentsRemaining: 0, created: 0, skippedDuplicate: 0, failed: [], cancelled: false };
    if (command === 'kb_card_recycle_list' || command === 'kb_card_hub_members') return [];
    return null;
  },
};

function App() {
  return <main className="stage"><CardGraph libraryId="lib" noteId="note-card-07" notePath="资料/card-07.md" onOpen={() => {}} /></main>;
}
createRoot(document.getElementById('root')!).render(<App />);
