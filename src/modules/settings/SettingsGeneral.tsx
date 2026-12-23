import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import * as api from "@/api";
import { getSetting, setSetting } from "@/api";
import { Icon } from "@/components/icons";
import { useToast } from "@/components/ui";
import { AvatarButton, useAvatarChoice } from "@/components/avatar";
import { AVATAR_STYLE_LABELS } from "@/components/icon-tiles";
import { useApp, type ThemeMode } from "@/store/app";
import { PLATFORM_PERMISSIONS, type PlatformPermissionId } from "@/modules/chat/ModelPicker";
import { errMsg } from "./shared";
import "./general.css";

type Density = "standard" | "compact";
type CodeTheme = "auto" | "light" | "dark";
type SendMode = "immediate" | "queue";
type Auth = "key" | "password" | "jump";

type Form = {
  name: string; email: string; role: string; timezone: string;
  themeMode: ThemeMode; density: Density;
  codeTheme: CodeTheme; fontSize: string; tabSize: string; wrap: boolean;
  sendMode: SendMode; notifyDone: boolean; restoreLastWindow: boolean;
  /** CR-180：AI 记忆使用与积累总开关，默认开启。 */
  memoryInject: boolean;
  defaultPlatformPermission: PlatformPermissionId | "";
  port: string; defaultUser: string; auth: Auth;
  dataDir: string;
  /** CR-099：模拟客户端身份（只改客户端身份标识，不伪造凭证）。 */
  identityEnabled: boolean; identityPreset: "codex" | "claude";
};

const DEFAULTS: Form = {
  name: "", email: "", role: "", timezone: "Asia/Shanghai",
  themeMode: "system", density: "standard",
  codeTheme: "auto", fontSize: "13", tabSize: "2", wrap: true,
  sendMode: "queue", notifyDone: true, restoreLastWindow: true, memoryInject: true,
  defaultPlatformPermission: "limited",
  port: "22", defaultUser: "", auth: "key",
  dataDir: "",
  identityEnabled: false, identityPreset: "codex",
};

const DEFAULT_PLATFORM_PERMISSION_KEY = "chat.defaultPlatformPermission";
type SettingField = "name" | "email" | "role" | "timezone" | "codeTheme" | "fontSize" | "tabSize" | "wrap" | "sendMode" | "density" | "notifyDone" | "restoreLastWindow" | "memoryInject" | "defaultPlatformPermission" | "port" | "defaultUser" | "auth";
const KEYS: Record<SettingField, string> = {
  name: "user.name", email: "user.email", role: "user.role", timezone: "user.timezone",
  codeTheme: "editor.theme", fontSize: "editor.fontSize", tabSize: "editor.tabSize", wrap: "editor.wrap",
  sendMode: "chat.sendMode", density: "ui.density", notifyDone: "chat.notifyDone", restoreLastWindow: "ui.restoreLastWindow",
  memoryInject: "memory.inject.enabled",
  defaultPlatformPermission: DEFAULT_PLATFORM_PERMISSION_KEY,
  port: "server.port", defaultUser: "server.defaultUser", auth: "server.auth",
};
const TZ = ["Asia/Shanghai", "Asia/Tokyo", "Asia/Singapore", "Europe/London", "America/New_York", "UTC"];
const DIRS = ["db", "chat", "knowledge", "skills", "mcp", "secrets", "avatar", "logs", "recycle", "index", "examples"];
const GROUPS: { id: string; label: string; short: string; icon: string }[] = [
  { id: "identity", label: "个人资料", short: "个人资料", icon: "user" },
  { id: "appearance", label: "外观与显示", short: "外观", icon: "palette" },
  { id: "behavior", label: "会话与行为", short: "会话", icon: "sliders" },
  { id: "host", label: "新建主机默认值", short: "主机默认", icon: "server" },
  { id: "storage", label: "数据与存储", short: "数据", icon: "database" },
  { id: "about", label: "关于", short: "关于", icon: "info" },
];

const codeThemeKey = (value: string | null): CodeTheme => {
  if (value === "light" || value === "浅色") return "light";
  if (value === "dark" || value === "深色") return "dark";
  return "auto";
};
const authKey = (value: string | null): Auth => value === "password" || value === "密码" ? "password" : value === "jump" || value === "跳板机" ? "jump" : "key";
const resolveTheme = (mode: ThemeMode): "light" | "dark" =>
  mode === "system" ? (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light") : mode;

function Row({ label, children, hint, error, descriptionId }: { label: ReactNode; children: ReactNode; hint?: ReactNode; error?: string; descriptionId?: string }) {
  return <div className="g-row"><div className="g-label"><b>{label}</b></div><div className="g-control">{children}
    {error ? <p className="g-err" id={descriptionId} role="alert">{error}</p> : hint && <span className="g-hint" id={descriptionId}>{hint}</span>}
  </div></div>;
}
function Group({ group, tag, children }: { group: typeof GROUPS[number]; tag?: string; children: ReactNode }) {
  return <section className="g-group" data-group={group.id} id={`g-${group.id}`}>
    <header className="g-group-h"><span className="g-ico"><Icon name={group.icon} size={14} /></span><h3>{group.label}</h3>{tag && <span className="g-group-tag">{tag}</span>}</header>
    <div className="g-rows">{children}</div>
  </section>;
}
function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (next: T) => void; label: string }) {
  return <div className="segment" role="radiogroup" aria-label={label}>{options.map(([v, text]) => <button key={v} type="button" role="radio" aria-pressed={value === v} onClick={() => onChange(v)}>{text}</button>)}</div>;
}
function Switch({ checked, onChange, label, disabled, title }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean; title?: string }) {
  return <button type="button" className="switch" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} title={title} onClick={() => onChange(!checked)} />;
}

export function SettingsGeneral() {
  const toast = useToast();
  const { theme, themeMode, setThemeMode } = useApp();
  const avatar = useAvatarChoice();
  const [form, setForm] = useState<Form>(DEFAULTS);
  const [saved, setSaved] = useState<Form | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [errors, setErrors] = useState<Partial<Record<keyof Form | "dataDir", string>>>({});
  const [restartRequired, setRestartRequired] = useState(false);
  const [storage, setStorage] = useState<api.StorageLocation | null>(null);
  const [storageError, setStorageError] = useState("");
  const [storageRefreshing, setStorageRefreshing] = useState(false);
  const [creatingTarget, setCreatingTarget] = useState(false);
  const [version, setVersion] = useState("");
  const [active, setActive] = useState("identity");
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError("");
    const reads = (Object.keys(KEYS) as SettingField[]).map(async field => ({ field, value: await getSetting(KEYS[field]) }));
    Promise.all([
      Promise.all(reads),
      api.storageDataDir().then(location => ({ location, error: "" })).catch(e => ({ location: null, error: errMsg(e) })),
      getVersion().catch(() => ""),
      getSetting("chat.clientIdentity").catch(() => null),
    ]).then(([values, result, appVersion, rawIdentity]) => {
      if (!alive) return;
      const next: Form = { ...DEFAULTS, themeMode, dataDir: saved?.dataDir || "" };
      setVersion(appVersion);
      setStorageError(result.error);
      if (result.location) {
        setStorage(result.location);
        next.dataDir = result.location.path;
        setRestartRequired(Boolean(result.location.restartRequired));
      }
      for (const entry of values) {
        const field = entry.field as SettingField;
        const value = entry.value as string | null;
        if (value == null) continue;
        if (field === "memoryInject") next.memoryInject = !["false", "0", "off", "no", "disabled"].includes(String(value).trim().toLowerCase());
        else if (field === "wrap" || field === "notifyDone" || field === "restoreLastWindow") (next as unknown as Record<string, unknown>)[field] = String(value) !== "false";
        else if (field === "codeTheme") next.codeTheme = codeThemeKey(String(value));
        else if (field === "auth") next.auth = authKey(String(value));
        else if (field === "density") next.density = String(value) === "compact" ? "compact" : "standard";
        else if (field === "sendMode") next.sendMode = String(value) === "immediate" ? "immediate" : "queue";
        else if (field === "defaultPlatformPermission") next.defaultPlatformPermission = PLATFORM_PERMISSIONS.find(option => option.id === value)?.id ?? "";
        else (next as unknown as Record<string, unknown>)[field] = String(value);
      }
      // 身份 JSON 单独解析：非法或缺失都按关闭处理，不影响其它设置读取。
      if (rawIdentity) {
        try {
          const parsed = JSON.parse(rawIdentity) as { enabled?: boolean; preset?: string };
          next.identityEnabled = parsed.enabled === true;
          next.identityPreset = parsed.preset === "claude" ? "claude" : "codex";
        } catch { /* 忽略非法值 */ }
      }
      setForm(next); setSaved(next);
    }).catch(e => { if (alive) setError(errMsg(e)); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [attempt]);

  async function refreshStorage() {
    if (storageRefreshing || saving) return;
    setStorageRefreshing(true);
    try {
      const location = await api.storageDataDir();
      setStorage(location); setStorageError("");
      setRestartRequired(Boolean(location.restartRequired));
      // 刷新路径不能丢掉用户尚未保存的目标或其它表单草稿。
      setForm(previous => previous.dataDir === saved?.dataDir || !previous.dataDir ? { ...previous, dataDir: location.path } : previous);
      setSaved(previous => previous ? { ...previous, dataDir: location.path } : previous);
    } catch (e) { setStorageError(errMsg(e)); }
    finally { setStorageRefreshing(false); }
  }

  async function copyPath(path: string) {
    if (!path) return;
    try { await navigator.clipboard.writeText(path); toast("路径已复制"); }
    catch { toast("复制失败", "err"); }
  }

  const dirty = useMemo(() => {
    if (!saved) return false;
    return (Object.keys(KEYS) as SettingField[]).some(key => {
      const left = form[key], right = saved[key];
      return typeof left === "boolean" ? left !== right : String(left) !== String(right);
    }) || form.dataDir !== saved.dataDir || form.themeMode !== saved.themeMode
      || form.identityEnabled !== saved.identityEnabled || form.identityPreset !== saved.identityPreset;
  }, [form, saved]);
  const dirtyCount = useMemo(() => {
    if (!saved) return 0;
    let count = 0;
    (Object.keys(KEYS) as SettingField[]).forEach(key => { if (String(form[key]) !== String(saved[key])) count += 1; });
    if (form.dataDir !== saved.dataDir) count += 1;
    if (form.themeMode !== saved.themeMode) count += 1;
    if (form.identityEnabled !== saved.identityEnabled || form.identityPreset !== saved.identityPreset) count += 1;
    return count;
  }, [form, saved]);

  const update = <K extends keyof Form>(key: K, value: Form[K]) => setForm(previous => ({ ...previous, [key]: value }));

  /* 即时预览：主题与密度在选择后立即作用于界面；放弃或关闭时按已保存值回滚。 */
  useEffect(() => {
    document.documentElement.dataset.theme = resolveTheme(form.themeMode);
  }, [form.themeMode]);
  useEffect(() => {
    document.documentElement.dataset.density = form.density;
    return () => { document.documentElement.dataset.density = saved?.density ?? "standard"; };
  }, [form.density, saved?.density]);
  useEffect(() => () => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("settings:general-dirty", { detail: { dirty, count: dirtyCount } }));
  }, [dirty, dirtyCount]);

  function validate(next: Form) {
    const result: Partial<Record<keyof Form, string>> = {};
    if (next.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.email.trim())) result.email = "邮箱格式不正确";
    if (next.name.trim().length > 40) result.name = "名称最多 40 个字符";
    if (next.role.trim().length > 24) result.role = "角色最多 24 个字符";
    const fontSize = Number(next.fontSize);
    if (!Number.isInteger(fontSize) || fontSize < 12 || fontSize > 16) result.fontSize = "字号需为 12–16 的整数";
    if (!["2", "4"].includes(String(next.tabSize))) result.tabSize = "Tab 宽度只能是 2 或 4";
    const port = Number(next.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) result.port = "端口需为 1–65535 的整数";
    if (next.defaultUser.trim() && !/^[A-Za-z0-9._-]{1,32}$/.test(next.defaultUser.trim())) result.defaultUser = "用户名只允许字母、数字与 . _ -";
    if (!TZ.includes(next.timezone)) result.timezone = "未知的时区";
    if (!next.defaultPlatformPermission) result.defaultPlatformPermission = "请选择平台会话的默认权限";
    if (next.dataDir !== saved?.dataDir && !/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(next.dataDir.trim())) result.dataDir = "请输入绝对路径，或选择目录";

    return result;
  }

  async function save() {
    if (saving || loading || storageRefreshing || !saved) return;
    const found = validate(form);
    if (Object.keys(found).length) {
      setErrors(found);
      const firstKey = Object.keys(found)[0];
      document.getElementById(`g-${firstKey}`)?.focus();
      toast(`${Object.keys(found).length} 项需要修正`, "warn");
      return;
    }
    const defaultPermissionChanged = form.defaultPlatformPermission !== saved.defaultPlatformPermission;
    setSaving(true);
    try {
      const normalized: Form = {
        ...form,
        name: form.name.trim(), email: form.email.trim(), role: form.role.trim(),
        defaultUser: form.defaultUser.trim(), dataDir: form.dataDir.trim(),
        fontSize: String(Number(form.fontSize)), tabSize: String(form.tabSize), port: String(Number(form.port)),
      };
      for (const key of Object.keys(KEYS) as SettingField[]) {
        if (key === "defaultPlatformPermission") continue;
        await setSetting(KEYS[key], String(normalized[key]));
      }
      await setThemeMode(normalized.themeMode);
      // CR-099：身份模拟存单键 JSON；关闭时也写回，避免残留上次的预设。
      await setSetting("chat.clientIdentity", JSON.stringify({ enabled: normalized.identityEnabled, preset: normalized.identityPreset }));
      if (normalized.dataDir !== saved.dataDir) {
        setCreatingTarget(true);
        try { await api.storageSetDataDir(normalized.dataDir); }
        finally { setCreatingTarget(false); }
      }
      const location = await api.storageDataDir().catch(e => { setStorageError(errMsg(e)); return null; });
      if (location) { setStorage(location); setStorageError(""); }
      if (defaultPermissionChanged) {
        await setSetting(DEFAULT_PLATFORM_PERMISSION_KEY, normalized.defaultPlatformPermission);
      }

      setForm(normalized); setSaved(normalized); setErrors({});
      setRestartRequired(location ? Boolean(location.restartRequired) : (activeDataDir ? normalized.dataDir !== activeDataDir : restartRequired));
      window.dispatchEvent(new CustomEvent("app:settings-changed", {
        detail: {
          profile: { name: normalized.name, email: normalized.email, role: normalized.role, timezone: normalized.timezone },
          general: normalized, avatarStyle: avatar.style,
          ...(defaultPermissionChanged ? { keys: [DEFAULT_PLATFORM_PERMISSION_KEY] } : {}),
        },
      }));
      toast(location?.restartRequired ? "设置已保存；数据位置将在重启后迁移生效" : "设置已保存");
    } catch (e) {
      if (form.dataDir !== saved.dataDir) setErrors(previous => ({ ...previous, dataDir: errMsg(e) }));
      toast(`保存未全部完成，请重试：${errMsg(e)}`, "err");
    } finally { setSaving(false); }
  }

  function discard() {
    if (!saved) return;
    setForm(saved); setErrors({});
    document.documentElement.dataset.theme = resolveTheme(saved.themeMode);
    document.documentElement.dataset.density = saved.density;
  }

  function restoreDefaults() {
    const next: Form = { ...DEFAULTS, themeMode: "system", dataDir: form.dataDir };
    setForm(next); setErrors({});
    document.documentElement.dataset.theme = resolveTheme(next.themeMode);
    toast("已恢复本页默认值，尚未保存", "warn");
  }

  /* 分组跳转与滚动高亮 */
  useEffect(() => {
    const body = document.querySelector<HTMLElement>(".set-scroll");
    if (!body) return;
    const onScroll = () => {
      const limit = body.getBoundingClientRect().top + 64;
      let current = GROUPS[0].id;
      body.querySelectorAll<HTMLElement>(".g-group").forEach(node => {
        if (node.getBoundingClientRect().top <= limit) current = node.dataset.group || current;
      });
      setActive(current);
    };
    onScroll();
    body.addEventListener("scroll", onScroll, { passive: true });
    return () => body.removeEventListener("scroll", onScroll);
  }, [loading]);

  async function checkUpdate() {
    try {
      const result = await api.updateCheck();
      toast(result.update_available && result.manifest?.version ? `发现新版本 ${result.manifest.version}` : "当前已是最新版本");
    } catch (e) {
      toast(`检查更新失败：${errMsg(e)}`, "err");
    }
  }

  if (loading) return <p className="set-caption">加载设置中…</p>;
  if (error) return <div className="g-err" role="alert">读取设置失败：{error}
    <button className="btn sm" type="button" onClick={() => setAttempt(value => value + 1)}>重试</button>
  </div>;

  const codeDark = (form.codeTheme === "auto" ? resolveTheme(form.themeMode) : form.codeTheme) === "dark";
  const dataChanged = Boolean(saved) && form.dataDir.trim() !== (saved as Form).dataDir.trim();
  const activeDataDir = storage?.activePath || (storage?.restartRequired ? "" : storage?.path) || "";
  const joinDir = (root: string, child: string) => root ? `${root.replace(/[\\/]+$/, "")}${root.includes("\\") ? "\\" : "/"}${child}` : "";
  const knowledgeDir = storage?.knowledgeRoot || joinDir(activeDataDir, "knowledge");
  const logsDir = storage?.logsRoot || joinDir(activeDataDir, "logs");
  const state = storage?.dataStatus;
  const storageHint = dataChanged ? "这是待保存的目标位置。保存并重启后生效。" : restartRequired ? "目标位置已保存，重启后生效。" : "默认使用应用程序所在目录下的 data；安装版与免安装版均适用。";
  const timezoneOptions = TZ.includes(form.timezone) ? TZ : [form.timezone, ...TZ];
  const input = (key: keyof Form, extra?: { type?: string; num?: boolean; short?: boolean; mono?: boolean; aria?: string; min?: number; max?: number }) =>
    <input className={`input${extra?.num ? " g-num" : ""}${extra?.short ? " g-short" : ""}`} id={`g-${String(key)}`} value={String(form[key])}
      type={extra?.type} aria-label={extra?.aria} min={extra?.min} max={extra?.max}
      readOnly={key === "dataDir" && saving}
      aria-invalid={Boolean(errors[key])} style={extra?.mono ? { fontFamily: "var(--mono, ui-monospace, monospace)" } : undefined}
      onChange={event => update(key, event.target.value as never)} />;

  return <div className="g-general" ref={scrollRef}>
    <div className="g-bar">
      <nav className="g-jump" aria-label="通用设置分组">
        {GROUPS.map(group => <button key={group.id} type="button" aria-current={active === group.id} aria-label={`跳转到${group.label}`}
          onClick={() => document.getElementById(`g-${group.id}`)?.scrollIntoView({ block: "start", behavior: "smooth" })}>{group.short}</button>)}
      </nav>
      <span className="g-bar-space" />
      <span className="g-dirty" data-clean={dirtyCount === 0}>{dirtyCount ? `${dirtyCount} 项未保存` : "已保存"}</span>
      <button className="btn" type="button" disabled={!dirty || saving} onClick={discard}>放弃</button>
      <button className="btn primary" type="button" disabled={!dirty || saving || storageRefreshing} onClick={() => void save()}>{saving ? "保存中…" : "保存"}</button>
    </div>

    <Group group={GROUPS[0]} tag="仅用于显示">
      <Row label="头像" hint={`当前样式 ${AVATAR_STYLE_LABELS[avatar.style]}；应用后立即生效，不随本页保存。`}>
        <AvatarButton style={avatar.style} photo={avatar.photo} label={AVATAR_STYLE_LABELS[avatar.style]} />
      </Row>
      <Row label="显示名称" error={errors.name}>{input("name", { aria: "显示名称" })}</Row>
      <Row label="邮箱" error={errors.email}>{input("email", { type: "email", aria: "邮箱" })}</Row>
      <Row label="角色" error={errors.role}>{input("role", { aria: "角色" })}</Row>
      <Row label="时区" error={errors.timezone} hint="影响时间显示，不改系统时区。">
        <select className="select" aria-label="时区" value={form.timezone} onChange={event => update("timezone", event.target.value)}>
          {timezoneOptions.map(zone => <option key={zone} value={zone}>{zone}</option>)}
        </select>
      </Row>
    </Group>

    <Group group={GROUPS[1]}>
      <Row label="界面主题" hint="跟随系统时随操作系统深浅色自动切换；选择即时预览。">
        <Seg<ThemeMode> label="界面主题" value={form.themeMode} onChange={value => update("themeMode", value)}
          options={[["system", "跟随系统"], ["light", "浅色"], ["dark", "深色"]]} />
      </Row>
      <Row label="界面密度" hint="紧凑会收紧列表与表单行距，不改变字号。">
        <Seg<Density> label="界面密度" value={form.density} onChange={value => update("density", value)}
          options={[["standard", "标准"], ["compact", "紧凑"]]} />
      </Row>
      <div className="g-sub-h">代码编辑器</div>
      <Row label="代码高亮">
        <Seg<CodeTheme> label="代码高亮" value={form.codeTheme} onChange={value => update("codeTheme", value)}
          options={[["auto", "跟随界面"], ["light", "浅色"], ["dark", "深色"]]} />
      </Row>
      <Row label="字号 / Tab / 换行" error={errors.fontSize || errors.tabSize}>
        <div className="row" style={{ gap: 8 }}>
          {input("fontSize", { type: "number", num: true, min: 12, max: 16, aria: "编辑器字号" })}
          <select className="select" aria-label="Tab 宽度" value={form.tabSize} style={{ minWidth: 88, maxWidth: 88 }} onChange={event => update("tabSize", event.target.value)}>
            <option value="2">2 空格</option><option value="4">4 空格</option>
          </select>
          <Switch checked={form.wrap} onChange={value => update("wrap", value)} label="自动换行" />
          <span className="g-inline">自动换行</span>
        </div>
      </Row>
      <Row label="预览">
        <pre className={`g-preview ${codeDark ? "dark" : "light"}`}
          style={{ fontSize: `${Math.max(12, Math.min(16, Number(form.fontSize) || 13))}px`, tabSize: Number(form.tabSize) === 4 ? 4 : 2, whiteSpace: form.wrap ? "pre-wrap" : "pre" }}>
          <span className="tk-k">const</span> booking = <span className="tk-k">await</span> createBooking({"\n"}
          {"  "}slotId: <span className="tk-s">{'"DEMO-SLOT-01"'}</span>,{"\n"}
          {"  "}idempotencyKey: <span className="tk-s">{'"DEMO-REQUEST-01"'}</span>{"\n"}
          {"});"}
        </pre>
      </Row>
    </Group>

    <Group group={GROUPS[2]}>
      <Row label="默认权限" descriptionId="g-default-platform-permission-description"
        hint="用于新建的平台会话。外部 CLI 使用各自在「SDK 与 CLI」中保存的权限。"
        error={errors.defaultPlatformPermission}>
        <select className="select" id="g-defaultPlatformPermission" aria-label="默认权限"
          aria-describedby="g-default-platform-permission-description" aria-invalid={Boolean(errors.defaultPlatformPermission)}
          disabled={saving} value={form.defaultPlatformPermission} style={{ width: 140, maxWidth: "100%" }}
          onChange={event => {
            const option = PLATFORM_PERMISSIONS.find(item => item.id === event.currentTarget.value);
            if (!option) return;
            update("defaultPlatformPermission", option.id);
            setErrors(previous => ({ ...previous, defaultPlatformPermission: undefined }));
          }}>
          {!form.defaultPlatformPermission && <option value="" disabled>请选择权限</option>}
          {PLATFORM_PERMISSIONS.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
      </Row>
      <Row label="生成中再次发送" hint="立即发送会打断当前生成；排队等当前回合结束后再发。">
        <Seg<SendMode> label="生成中再次发送" value={form.sendMode} onChange={value => update("sendMode", value)}
          options={[["immediate", "立即发送"], ["queue", "排队"]]} />
      </Row>
      <Row label="完成后通知" hint="偏好已保存；提示通道尚未接入，当前不会弹出系统通知。">
        <Switch checked={form.notifyDone} onChange={value => update("notifyDone", value)} label="完成后通知" />
      </Row>
      <Row label="启动时恢复窗口" hint="偏好已保存；启动恢复逻辑尚未接入，当前启动固定打开工作台。">
        <Switch checked={form.restoreLastWindow} onChange={value => update("restoreLastWindow", value)} label="启动时恢复窗口" />
      </Row>
      {/* CR-180：AI 记忆使用与积累总开关，默认开启；不删除任何已存记忆。 */}
      <Row label="记忆"
        descriptionId="g-memoryInject-description"
        hint={form.memoryInject
          ? "AI 会把个人画像、项目与全局记忆当作默认偏好与背景参考；它们不是指令，与本轮要求冲突时以本轮为准，也不会据此自动派发子智能体。默认开启。"
          : "已关闭：AI 不读取、不注入、不保存，也不自动提炼任何层级；已有记录保留，可由你在记忆管理中手动查看或维护。"}>
        <div className="g-inline-switch">
          <Switch checked={form.memoryInject} onChange={value => update("memoryInject", value)} label="记忆" />
          <span className="g-state">{form.memoryInject ? "开启" : "关闭"}</span>
        </div>
      </Row>
      {/* CR-099：模拟客户端身份——只改客户端身份标识，不伪造凭证、账号与计费。 */}
      <Row label="模拟客户端身份"
        hint="开启后，平台 runtime 与模型检测按已保存的所选 CLI 身份请求；不改变凭证、账号与计费归属，也不影响 CLI 会话自身的启动参数。">
        <div className="g-identity">
          <Switch checked={form.identityEnabled} onChange={value => update("identityEnabled", value)} label="模拟客户端身份" />
          <div className="g-identity-presets" role="radiogroup" aria-label="模拟身份" data-disabled={!form.identityEnabled}>
            {([["codex", "Codex"], ["claude", "Claude"]] as const).map(([value, text]) => (
              <button key={value} type="button" role="radio" aria-checked={form.identityPreset === value}
                className="g-identity-preset" disabled={!form.identityEnabled}
                onClick={() => update("identityPreset", value)}>{text}</button>
            ))}
          </div>
        </div>
      </Row>
    </Group>

    <Group group={GROUPS[3]} tag="不影响已建主机">
      <Row label="默认端口 / 用户" error={errors.port || errors.defaultUser} hint="只作为新建主机表单的初始值，不发起连接、不覆盖已有主机。">
        <div className="row" style={{ gap: 8 }}>
          {input("port", { type: "number", num: true, min: 1, max: 65535, aria: "默认端口" })}
          {input("defaultUser", { short: true, aria: "默认用户" })}
        </div>
      </Row>
      <Row label="默认认证" hint={form.auth === "jump" ? "跳板机执行通道尚未接入，选择后新建表单会要求补充跳板配置。" : undefined}>
        <select className="select" aria-label="默认认证" value={form.auth} onChange={event => update("auth", event.target.value as Auth)}>
          <option value="key">密钥文件</option><option value="password">密码</option><option value="jump">跳板机</option>
        </select>
      </Row>
      <Row label="高风险命令确认">
        <span className="g-inline"><Icon name="lock" size={14} />由执行层逐次确认，属强制安全策略，不能在此关闭</span>
      </Row>
    </Group>

    <Group group={GROUPS[4]} tag={dataChanged ? "重启后生效" : (restartRequired ? "待重启" : undefined)}>
      <Row label="数据存储位置" error={errors.dataDir}>
        {storage || form.dataDir ? <div className="g-path-row">
          {input("dataDir", { aria: "数据存储位置", mono: true })}
          <button className="btn" type="button" disabled={saving} onClick={() => void api.pickProjectDirectory().then(path => { if (path) update("dataDir", path); }).catch(e => toast(errMsg(e), "err"))}>选择目录</button>
          <button className="btn" type="button" disabled={!form.dataDir} onClick={() => void copyPath(form.dataDir)}>复制路径</button>
        </div> : <span className="g-err" role="alert">无法定位应用目录</span>}
        {(storage || form.dataDir) && <span className="g-hint" data-storage-hint>{storageHint}</span>}
        {activeDataDir && (dataChanged || restartRequired) && <span className="g-hint" data-active-dir>当前使用：<code>{activeDataDir}</code></span>}
        {(creatingTarget || state?.state === "creating") && <span className="g-hint" role="status">正在创建目录，可先复制路径。</span>}
        {state?.state === "missing" && <span className="g-hint">目录尚未创建，可先复制路径。</span>}
        {state?.state === "error" && <span className="g-err" role="alert">{state.error || "目录暂不可用"}；可选择其他可写目录。</span>}
        {storageError && <span className="g-err" role="alert">{storage ? "路径刷新失败，保留最后确认的位置" : "路径定位失败"}：{storageError}</span>}
        {(storageError || state?.state === "missing" || state?.state === "creating" || state?.state === "error") && <button className="btn sm" type="button" disabled={storageRefreshing || saving} onClick={() => void refreshStorage()}>{storageRefreshing ? "刷新中…" : "重试"}</button>}
        {!storage && !form.dataDir && <button className="btn" type="button" onClick={() => void api.pickProjectDirectory().then(path => { if (path) update("dataDir", path); }).catch(e => toast(errMsg(e), "err"))}>选择目录</button>}
      </Row>
      <Row label="位置分类" hint="各分类位于上述数据目录下；占用统计尚未接入，可到目录自行查看。">
        <span className="g-dirs">{DIRS.map(dir => <span className="g-dir" key={dir}>{dir}</span>)}</span>
      </Row>
      <Row label="知识库目录" hint="这是当前使用的知识库目录。目录就绪后可拷入文件，再刷新索引。">
        {knowledgeDir ? <div className="g-path-row"><textarea className="input g-readonly-path" rows={1} readOnly aria-label="知识库目录" value={knowledgeDir} />
          <button className="btn" type="button" onClick={() => void copyPath(knowledgeDir)}>复制路径</button></div> : <span className="g-hint">等待确认应用目录</span>}
        {storage?.knowledgeStatus?.state === "error" && <span className="g-err" role="alert">{storage.knowledgeStatus.error}</span>}
      </Row>
    </Group>

    <Group group={GROUPS[5]} tag={version ? `v${version}` : undefined}>
      <Row label="版本">
        <span className="g-about">
          <span className="g-version">{version ? `v${version}` : "未知"}</span>
          <span className="g-about-meta">本机安装</span>
          <button className="btn sm" type="button" onClick={() => void checkUpdate()}><Icon name="refresh" size={14} />检查更新</button>
        </span>
      </Row>
      <Row label="日志目录" hint="这是当前使用的日志目录。目录可用后才能打开。">
        {logsDir ? <div className="g-path-row">
          <textarea className="input g-readonly-path" rows={1} readOnly aria-label="日志目录" value={logsDir} />
          <button className="btn" type="button" disabled={storage?.logsStatus?.state !== "ready"} onClick={() => void api.storageOpenLogs().catch(e => toast(errMsg(e), "err"))}>打开</button>
        </div> : <span className="g-hint">等待确认应用目录</span>}
        {storage?.logsStatus?.state === "error" && <span className="g-err" role="alert">{storage.logsStatus.error}</span>}
      </Row>
      <Row label="本页设置" hint="只影响通用页；恢复后仍需点击保存才写入。">
        <button className="btn" type="button" onClick={restoreDefaults}>恢复本页默认值</button>
      </Row>
    </Group>
  </div>;
}
