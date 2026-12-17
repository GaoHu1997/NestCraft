import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { serverList, serverDelete, serverDisconnect, type ServerHost } from "@/api";
import { Icon } from "@/components/icons";
import { useToast, Confirm } from "@/components/ui";
import { useApp } from "@/store/app";
import { HostForm, errText } from "./HostForm";
import { hostAddress, lastSeenText, osLabel, osLogoSrc, pctText } from "./hostVisual";

/** Reconcile once after subscribing, including writes committed during registration. */
export function observeServerChanges(refresh: () => void) {
  let active = true;
  let stop: (() => void) | undefined;
  const release = (unlisten: () => void) => {
    void Promise.resolve().then(unlisten).catch(error => console.warn("服务器变更通知解除失败", error));
  };
  void listen("servers-changed", () => { if (active) refresh(); }).then(unlisten => {
    if (!active) { release(unlisten); return; }
    stop = unlisten;
    refresh();
  }).catch(error => {
    if (!active) return;
    console.warn("服务器变更通知订阅失败", error);
    refresh();
  });
  return () => { active = false; if (stop) release(stop); stop = undefined; };
}

function clampPct(value: number | null | undefined): number | null {
  if (value == null || Number.isNaN(Number(value))) return null;
  return Math.max(0, Math.min(100, Math.round(Number(value))));
}

function gaugeLevel(val: number | null): "is-null" | "is-ok" | "is-warn" | "is-crit" {
  if (val == null) return "is-null";
  if (val >= 85) return "is-crit";
  if (val >= 70) return "is-warn";
  return "is-ok";
}

function authTypeLabel(authType: ServerHost["authType"]): string {
  if (authType === "password") return "密码";
  if (authType === "none") return "免密";
  return "密钥";
}

function isHostSampled(h: ServerHost): boolean {
  return (
    clampPct(h.cpuPct) !== null ||
    clampPct(h.memPct) !== null ||
    clampPct(h.diskPct) !== null ||
    Boolean(h.lastSeenAt)
  );
}

function isHostHighLoad(h: ServerHost): boolean {
  const cpu = clampPct(h.cpuPct);
  const mem = clampPct(h.memPct);
  const disk = clampPct(h.diskPct);
  return (cpu !== null && cpu >= 85) || (mem !== null && mem >= 85) || (disk !== null && disk >= 85);
}

function TelemetryGauge({ label, rawValue }: { label: string; rawValue: number | null | undefined }) {
  const pct = clampPct(rawValue);
  const level = gaugeLevel(pct);
  return (
    <div className={`c159-gauge ${level}`}>
      <div className="c159-gauge-head">
        <span>{label}</span>
      </div>
      <div className="c159-gauge-val">{pctText(rawValue)}</div>
      <div className="c159-meter" aria-hidden="true">
        {pct !== null && <i style={{ width: `${pct}%` }} />}
      </div>
    </div>
  );
}

/**
 * 服务器列表（CR-075 / CR-159 UI-CR159-SRV-v1）：机架刀片与三联硬件遥测卡（定高 212px）。
 *
 * 不提供连接/断开按钮、不伪造常驻在线徽标：列表只表达主机身份与最近采样快照；
 * 连接由进入工作台自动发起、关闭工作台页签自动断开，失败在工作台里重试。
 * 图标由连接后检测到的系统决定（官方标识，不可配置）。
 */

export function HostList() {
  const toast = useToast();
  const { openObject } = useApp();

  const [hosts, setHosts] = useState<ServerHost[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ServerHost | null>(null);
  const [delTarget, setDelTarget] = useState<ServerHost | null>(null);
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [query, setQuery] = useState<string>("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const loadSequence = useRef(0);
  const reload = useCallback(async () => {
    const sequence = ++loadSequence.current;
    try {
      const list = await serverList();
      if (sequence !== loadSequence.current) return;
      setHosts(list);
      setLoadErr(null);
    } catch (e) {
      if (sequence === loadSequence.current) setLoadErr(errText(e));
    }
  }, []);

  useEffect(() => {
    const stop = observeServerChanges(() => { void reload(); });
    return () => { stop(); loadSequence.current++; };
  }, [reload]);

  const confirmDelete = async () => {
    const h = delTarget;
    if (!h) return;
    setDelTarget(null);
    try {
      // 关闭页签会自动断开；这里兜底工作台仍打开的情况，避免"先断开再删除"的提示。
      try {
        await serverDisconnect(h.id);
      } catch {
        /* 未连接或断开失败都不阻断删除 */
      }
      await serverDelete(h.id);
      toast(`已删除 ${h.name}`);
    } catch (e) {
      toast(`删除失败：${errText(e)}`, "err");
    }
  };

  const openForm = (host: ServerHost | null) => {
    setEditing(host);
    setFormOpen(true);
  };

  const openHost = (h: ServerHost) => openObject({ page: "server", hostId: h.id });

  const { groups, activeGroup, filteredHosts, sampledCount, highLoadCount } = useMemo(() => {
    const list = hosts ?? [];
    const counts = new Map<string, number>();
    let sampled = 0;
    let highLoad = 0;
    for (const h of list) {
      const g = (h.groupTag ?? "").trim();
      if (g) counts.set(g, (counts.get(g) ?? 0) + 1);
      if (isHostSampled(h)) sampled += 1;
      if (isHostHighLoad(h)) highLoad += 1;
    }
    const resolvedGroup = groupFilter !== "all" && counts.has(groupFilter) ? groupFilter : "all";
    const q = query.trim().toLowerCase();
    const filtered = list.filter((h) => {
      const g = (h.groupTag ?? "").trim();
      if (resolvedGroup !== "all" && g !== resolvedGroup) return false;
      if (!q) return true;
      const hay = `${h.name ?? ""} ${hostAddress(h)} ${h.os ?? ""} ${g}`.toLowerCase();
      return hay.includes(q);
    });
    return {
      groups: Array.from(counts.entries()),
      activeGroup: resolvedGroup,
      filteredHosts: filtered,
      sampledCount: sampled,
      highLoadCount: highLoad,
    };
  }, [hosts, groupFilter, query]);

  return (
    <div className="srv-page c159-srv-page" data-ui-version="UI-CR159-SRV-v1">
      <div className="srv-head c159-srv-head">
        <h1>服务器管理</h1>
        <div className="srv-head-acts">
          <button type="button" className="btn primary" onClick={() => openForm(null)}>
            <Icon name="plus" size={14} />
            添加主机
          </button>
        </div>
      </div>

      {hosts && hosts.length > 0 && !loadErr && (
        <div className="c159-srv-toolbar">
          <div className="c159-kb-seg" role="group" aria-label="主机环境分组">
            <button
              type="button"
              className={activeGroup === "all" ? "is-active" : undefined}
              aria-pressed={activeGroup === "all"}
              onClick={() => setGroupFilter("all")}
            >
              全部
              <span className="c159-seg-n">{hosts.length}</span>
            </button>
            {groups.map(([groupName, count]) => {
              const selected = activeGroup === groupName;
              return (
                <button
                  key={groupName}
                  type="button"
                  className={selected ? "is-active" : undefined}
                  aria-pressed={selected}
                  onClick={() => setGroupFilter(groupName)}
                >
                  {groupName}
                  <span className="c159-seg-n">{count}</span>
                </button>
              );
            })}
          </div>

          <label className="c159-search">
            <Icon name="search" size={14} />
            <input
              ref={searchInputRef}
              aria-label="搜索主机"
              placeholder="搜索主机名、IP 端口或系统"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query.length > 0 && (
              <button
                type="button"
                className="c159-search-clear"
                aria-label="清除搜索"
                onClick={(event) => {
                  event.preventDefault();
                  setQuery("");
                  searchInputRef.current?.focus();
                }}
              >
                <Icon name="x" size={12} />
              </button>
            )}
          </label>

          <div className="c159-srv-fleet">
            {highLoadCount > 0 && (
              <span className="c159-fleet-chip">
                <i className="c159-fleet-dot warn" aria-hidden="true" />
                高负载 {highLoadCount}
              </span>
            )}
            <span className="c159-fleet-chip">
              <i className="c159-fleet-dot" aria-hidden="true" />
              已采样 {sampledCount} / {hosts.length} 台
            </span>
          </div>
        </div>
      )}

      {hosts === null && !loadErr && (
        <div className="srv-cards" aria-busy="true" aria-label="主机列表加载中">
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <div className="srv-skel c159-srv-skel" key={index} aria-hidden="true">
              <div className="c159-srv-skel-top">
                <span className="c159-shimmer c159-srv-skel-os" />
                <div className="c159-srv-skel-id">
                  <span className="c159-shimmer c159-srv-skel-title" />
                  <span className="c159-shimmer c159-srv-skel-addr" />
                </div>
              </div>
              <span className="c159-shimmer c159-srv-skel-pod" />
              <div className="c159-srv-skel-foot">
                <span className="c159-shimmer c159-srv-skel-foot-l" />
                <span className="c159-shimmer c159-srv-skel-foot-r" />
              </div>
            </div>
          ))}
        </div>
      )}

      {loadErr && (
        <div className="c159-state-card" role="alert">
          <span className="c159-state-ico err" aria-hidden="true">
            <Icon name="alert" size={20} />
          </span>
          <b>服务器列表读取失败</b>
          <p>{loadErr}</p>
          <div className="c159-state-acts">
            <button type="button" className="btn primary" onClick={() => void reload()}>
              <Icon name="refresh" size={14} />
              重试
            </button>
          </div>
        </div>
      )}

      {hosts !== null && hosts.length === 0 && !loadErr && (
        <div className="c159-state-card">
          <span className="c159-state-ico" aria-hidden="true">
            <Icon name="server" size={20} />
          </span>
          <b>还没有服务器</b>
          <p>登记 SSH 主机地址与认证方式；点击主机卡片进入工作台时自动建立连接。</p>
          <div className="c159-state-acts">
            <button type="button" className="btn primary" onClick={() => openForm(null)}>
              <Icon name="plus" size={14} />
              添加主机
            </button>
          </div>
        </div>
      )}

      {hosts !== null && hosts.length > 0 && filteredHosts.length === 0 && !loadErr && (
        <div className="c159-state-card">
          <span className="c159-state-ico" aria-hidden="true">
            <Icon name="search" size={20} />
          </span>
          <b>没有匹配的主机</b>
          <p>当前环境分组或搜索词下未找到对应主机。</p>
          <div className="c159-state-acts">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setGroupFilter("all");
                setQuery("");
              }}
            >
              清空筛选条件
            </button>
          </div>
        </div>
      )}

      {hosts !== null && hosts.length > 0 && filteredHosts.length > 0 && !loadErr && (
        <div className="srv-cards">
          {filteredHosts.map((h) => {
            const logo = osLogoSrc(h.os);
            const label = osLabel(h.os);
            const address = hostAddress(h);
            const group = (h.groupTag ?? "").trim();
            const sampled = isHostSampled(h);
            const highLoad = isHostHighLoad(h);
            const osDisplay = h.os?.trim() && h.os.trim() !== "未知" ? h.os.trim() : "系统未知";
            const cardClass = [
              "srv-card",
              sampled ? "" : "is-unsampled",
              highLoad ? "is-highload" : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <article
                className={cardClass}
                key={h.id}
                role="button"
                tabIndex={0}
                aria-label={`进入 ${h.name} 工作台`}
                onClick={() => openHost(h)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    openHost(h);
                  }
                }}
              >
                <div className="srv-card-top c159-srv-top">
                  <span className="c159-os-wrap">
                    <span className={`srv-os${logo ? "" : " unknown"}`} title={label}>
                      {logo ? <img src={logo} alt={`${label} 标识`} /> : <Icon name="server" size={18} />}
                    </span>
                    <i
                      className={`c159-sample-led${sampled ? "" : " idle"}`}
                      title={sampled ? "已有采样快照" : "尚未连接采样"}
                      aria-hidden="true"
                    />
                  </span>

                  <div className="srv-card-id c159-host-id">
                    <div className="srv-card-name c159-host-title">
                      <b title={h.name}>{h.name}</b>
                      {group && <span className="c159-group-badge" title={group}>{group}</span>}
                    </div>
                    <div className="c159-ssh-row">
                      <span className="srv-card-addr c159-ssh-pill mono" title={address}>
                        {address}
                      </span>
                      <span className="c159-auth-tag">{authTypeLabel(h.authType)}</span>
                    </div>
                  </div>

                  <div className="srv-card-acts c159-host-acts">
                    <button
                      type="button"
                      className="icon-btn"
                      title="编辑"
                      aria-label={`编辑 ${h.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        openForm(h);
                      }}
                    >
                      <Icon name="pen" size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title="删除"
                      aria-label={`删除 ${h.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setDelTarget(h);
                      }}
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                </div>

                <div className="srv-card-stats c159-telemetry-pod" aria-label="主机硬件遥测指标">
                  <TelemetryGauge label="CPU" rawValue={h.cpuPct} />
                  <TelemetryGauge label="内存" rawValue={h.memPct} />
                  <TelemetryGauge label="磁盘" rawValue={h.diskPct} />
                </div>

                <div className="srv-card-foot c159-srv-foot">
                  <span className="c159-srv-os-name" title={osDisplay}>
                    {osDisplay}
                  </span>
                  <span className="c159-srv-foot-right">
                    <span>{lastSeenText(h.lastSeenAt)}</span>
                    <span className="c159-enter-hint" aria-hidden="true">
                      终端 →
                    </span>
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div className="c159-foot">
        <span>点击主机卡片自动连接终端与巡检工作台，关闭页签自动断开</span>
        <span>{hosts === null ? "正在读取…" : `共 ${hosts.length} 台`}</span>
      </div>

      {formOpen && (
        <HostForm
          initial={editing}
          onClose={() => setFormOpen(false)}
          onSaved={() => {
            toast(editing ? "主机已更新" : "主机已创建");
          }}
        />
      )}

      {delTarget && (
        <div className="srv-dialog srv-confirm">
          <Confirm
            title="删除主机"
            message={`确定删除主机「${delTarget.name}」吗？删除后凭据与配置不可恢复。`}
            danger
            onOk={() => void confirmDelete()}
            onCancel={() => setDelTarget(null)}
          />
        </div>
      )}
    </div>
  );
}
