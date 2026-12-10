// UI-CR145-v1：合成场景，只演示控件、状态、焦点与草稿；没有真实 Git 或 AI 调用。
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const path = 'C:\\示例\\栖造\\chat-worktrees\\60182b07\\checkout';
const missing = '会话的 Worktree 已失效，请恢复原目录或新建会话。';
const checkoutError = '无法创建 Worktree。请检查 Git 仓库及目录权限后重试。';
let state = 'local';
let demo = 'local';
let operation = 0;

function show(next) {
  state = next;
  const checked = ['draft', 'creating', 'ready', 'missing'].includes(state);
  const location = ['ready', 'missing'].includes(state);
  $('worktree').checked = checked;
  $('worktree').disabled = !['local', 'draft'].includes(state);
  $('option').hidden = state === 'unsupported';
  $('option').title = ({ local: '从当前 Git 提交创建独立目录，不带入未提交改动。', draft: '下次发送时创建独立目录。', creating: '正在准备 Worktree。', ready: '此会话固定使用独立目录。', missing, used: '已开始的会话不能切换工作区，请新建会话。', unavailable: '项目需要至少一条 Git 提交。' })[state] || '';
  $('worktree').setAttribute('aria-label', 'worktree');
  $('worktree').setAttribute('aria-description', $('option').title);
  $('branch-wrap').hidden = checked || state === 'unavailable';
  $('status').hidden = !['draft', 'creating'].includes(state);
  $('status').textContent = state === 'creating' ? '准备中…' : '首发创建';
  $('location').hidden = !location;
  $('location').textContent = state === 'missing' ? '目录失效' : '工作目录';
  $('location').toggleAttribute('data-missing', state === 'missing');
  $('location').title = `${state === 'missing' ? missing + '\n' : ''}${path}\n起点 4fa8c21 · 点击复制路径`;
  $('location').setAttribute('aria-label', `${$('location').textContent}，复制 Worktree 路径`);
  $('send').disabled = state === 'creating';
}
function useFixture(name) {
  operation++;
  demo = name;
  $('feedback').hidden = true;
  $('notice').hidden = true;
  $('prompt').value = ['draft', 'failed', 'missing'].includes(name) ? '请检查当前工作区。' : '';
  show(name === 'failed' ? 'draft' : name);
}
function select(id, value) {
  if ([...$(id).options].some(option => option.value === value)) $(id).value = value;
}
function appearance() {
  document.documentElement.dataset.theme = $('theme').value;
  document.querySelector('.chat-frame').dataset.layout = $('layout').value;
}
function setBranches(open) {
  $('branches').hidden = !open;
  $('branch').setAttribute('aria-expanded', open);
  if (!open) return;
  const rect = $('branch').getBoundingClientRect();
  $('branches').style.left = `${Math.max(8, rect.right - $('branches').offsetWidth)}px`;
  $('branches').style.top = `${rect.bottom + 6}px`;
}
for (const id of ['scenario', 'layout', 'theme']) select(id, query.get(id));
appearance();
useFixture($('scenario').value);
$('scenario').addEventListener('change', e => useFixture(e.target.value));
$('layout').addEventListener('change', appearance);
$('theme').addEventListener('change', appearance);
$('new').addEventListener('click', () => { $('scenario').value = 'local'; useFixture('local'); });
$('worktree').addEventListener('change', e => { $('feedback').hidden = true; setBranches(false); show(e.target.checked ? 'draft' : 'local'); });
$('branch').addEventListener('click', () => setBranches($('branches').hidden));
for (const name of ['main', ...Array.from({ length: 24 }, (_, i) => `feature/exemple-${i + 1}`)]) {
  const item = document.createElement('button'); item.type = 'button'; item.className = `ai-branch-item${name === 'main' ? ' on' : ''}`;
  item.role = 'menuitem'; item.textContent = name; item.addEventListener('click', () => setBranches(false)); $('branches').append(item);
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('branches').hidden) { setBranches(false); $('branch').focus(); } });
$('location').addEventListener('click', () => { $('notice').hidden = false; $('notice').textContent = `已复制 Worktree 路径：${path}（演示）`; });
$('send').addEventListener('click', () => {
  function error(text) { $('feedback').textContent = `${text}（草稿已保留，可修改后重试）`; $('feedback').hidden = false; }
  if (state === 'missing') return error(missing);
  if (! $('prompt').value.trim()) return;
  if (state === 'draft') {
    show('creating');
    const ticket = ++operation;
    setTimeout(() => {
      if (ticket !== operation) return;
      if (demo === 'failed') { demo = 'draft'; show('draft'); error(checkoutError); return; }
      $('feedback').hidden = true; show('ready'); $('prompt').value = '';
    }, 500);
  } else if (state !== 'creating') {
    $('prompt').value = ''; if (state === 'local') show('used');
  }
});
