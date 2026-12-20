import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import type { FlowDefinition, FlowNode, NodeCommandCapabilities, NodeCommandProgram } from "./types";

interface NodeTerminalConfigProps {
  projectId: string;
  node: FlowNode;
  definition: FlowDefinition;
  permission: string;
  disabled: boolean;
  onPatch: (changes: Record<string, unknown>) => void;
}

function normalizeProgramPath(value: string): string {
  return value.trim().replace(/\//g, "\\").toLowerCase();
}

function programFileName(item: NodeCommandProgram): string {
  const source = item.program || item.identity?.path || "";
  if (source) {
    const parts = source.replace(/\\/g, "/").split("/");
    const last = parts[parts.length - 1];
    if (last) return last;
  }
  return `${item.alias}.exe`;
}

function sanitizeErrorText(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause ?? "");
  return text.replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\s"'`]+/g, "[已隐藏本机路径]");
}

function isValidCapabilitiesPayload(value: unknown): value is NodeCommandCapabilities {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Array.isArray(record.installations) && Array.isArray(record.programs);
}

/**
 * FEAT-031 / UI-CR155-v2.3：普通 exec 节点的受控终端／构建配置区块。
 * - 嵌入原 440px 节点抽屉「文件权限」字段之后，不新建页面或权限档位；
 * - 严禁使用 capabilities 中的空占位（selectedInstallationId=null / trustedPrograms=[]）覆盖 node.config 已有选择；
 * - 严禁暴露任何本机绝对路径或凭据到 DOM，严禁提供任意程序路径手填框。
 */
export function NodeTerminalConfig({
  projectId,
  node,
  definition,
  permission,
  disabled,
  onPatch,
}: NodeTerminalConfigProps) {
  const [capabilities, setCapabilities] = useState<NodeCommandCapabilities | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [feedbackError, setFeedbackError] = useState(false);
  const sequence = useRef(0);
  const mounted = useRef(true);

  const load = useCallback(async (isRetry = false) => {
    const requestId = ++sequence.current;
    setLoading(true);
    setError("");
    if (isRetry) {
      setFeedback("");
      setFeedbackError(false);
    }
    try {
      const payload = await api.nodeCommandCapabilities(projectId);
      if (!mounted.current || requestId !== sequence.current) return;
      if (!isValidCapabilitiesPayload(payload)) {
        setError("宿主受控终端目录格式不可识别。");
        return;
      }
      setCapabilities(payload);
      if (isRetry) {
        setFeedback("已重新读取宿主受控终端目录；原选择保留，无安装／程序执行。");
        setFeedbackError(false);
      }
    } catch (cause) {
      if (!mounted.current || requestId !== sequence.current) return;
      setError(sanitizeErrorText(cause) || "读取失败");
    } finally {
      if (mounted.current && requestId === sequence.current) {
        setLoading(false);
      }
    }
  }, [projectId]);

  useEffect(() => {
    mounted.current = true;
    void load(false);
    return () => {
      mounted.current = false;
      sequence.current++;
    };
  }, [load]);

  const effectivePermission = permission || "default";
  const isReverse = definition.direction === "reverse" || node.config.templateRef === "reverse";
  const isPlanPermission = ["plan", "readonly", "readOnly"].includes(effectivePermission);
  const locked = disabled || isReverse || isPlanPermission;

  const selectedInstallationId = typeof node.config.selectedInstallationId === "string"
    ? node.config.selectedInstallationId.trim()
    : "";
  const trustedPrograms = Array.isArray(node.config.trustedPrograms)
    ? node.config.trustedPrograms.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
  const normalizedTrusted = new Set(trustedPrograms.map(normalizeProgramPath));

  const installations = capabilities?.installations ?? [];
  const programs = capabilities?.programs ?? [];
  const registryBlockers = capabilities?.registryBlockers ?? [];
  const canRegister = capabilities?.canRegister === true;
  const workDirectory = capabilities?.workDirectory || "node.root";
  const shellAllowed = capabilities?.shellAllowed === true;

  const selectedInstallation = selectedInstallationId
    ? installations.find(item => item.id === selectedInstallationId) ?? null
    : null;
  const missingSavedInstallation = !!selectedInstallationId && !loading && !error && !selectedInstallation;
  const invalidSelectedInstallation = !!selectedInstallationId && !loading && !error && (!selectedInstallation || !selectedInstallation.valid);

  const matchedValidPrograms = programs.filter(
    item => item.valid && item.program && normalizedTrusted.has(normalizeProgramPath(item.program)),
  );
  const knownProgramPaths = new Set(
    programs.filter(item => item.program).map(item => normalizeProgramPath(item.program!)),
  );
  const unmatchedTrustedCount = !loading && !error
    ? trustedPrograms.filter(path => !knownProgramPaths.has(normalizeProgramPath(path))).length
    : 0;

  const controlsDisabled = locked || loading || !!error;
  const readyForPrograms = !controlsDisabled && !registering && !!selectedInstallation?.valid;
  const networkLabel = effectivePermission === "full" ? "Allowed" : "Disabled";

  const badge = locked
    ? "已禁用"
    : !loading && !error && selectedInstallation?.valid && matchedValidPrograms.length > 0
      ? "已选择"
      : invalidSelectedInstallation
        ? "已失效"
        : "待配置";

  const statusMessage = (() => {
    if (isReverse) return "逆向／受限材料节点不开放受控终端，不扩大冻结材料权限。";
    if (disabled) return "当前受控终端配置只读，不能更改环境或程序，也不能登记。";
    if (isPlanPermission) return "规划／只读权限不开放受控终端，不展示为可运行能力。";
    if (loading) return "正在读取宿主已登记环境和已批准程序…";
    if (error) return `无法读取受控终端目录。原选择保留；重试读取不会安装或执行。（${error}）`;
    if (!installations.length) return "没有已登记的可信环境。请由可信主窗口选择已安装 helper 目录完成登记；不自动信任。";
    if (!selectedInstallationId) return "请手动选择已登记环境；未选择不开放受控终端，不自动使用第一项。";
    if (!selectedInstallation || !selectedInstallation.valid) {
      return "所选环境已失效，原选择保留；请重新读取、清除或登记合格环境，不静默替换。";
    }
    if (matchedValidPrograms.length === 0) {
      return "环境已选择；还需从宿主已批准程序中选择至少一项，模型不能自填路径。";
    }
    return "已选择环境和程序；仍须在每次启动时重新校验身份、配置、网络策略与期限，不保证命令一定可用。";
  })();

  const statusIsError = !locked && (!!error || invalidSelectedInstallation);

  const handleInstallationChange = (nextId: string) => {
    if (controlsDisabled || registering) return;
    onPatch({ selectedInstallationId: nextId });
    setFeedback(nextId ? "已更新受控环境选择；旧运行／历史审批不会因此恢复。" : "已清除环境选择；未选择环境时不开放受控终端。");
    setFeedbackError(false);
  };

  const handleProgramToggle = (item: NodeCommandProgram, checked: boolean) => {
    if (!readyForPrograms || !item.valid || !item.program) return;
    const targetNorm = normalizeProgramPath(item.program);
    const next = checked
      ? [...trustedPrograms.filter(existing => normalizeProgramPath(existing) !== targetNorm), item.program]
      : trustedPrograms.filter(existing => normalizeProgramPath(existing) !== targetNorm);
    onPatch({ trustedPrograms: next });
    setFeedback("已更新程序选择；仅影响新调用，旧批准不复活。");
    setFeedbackError(false);
  };

  const handlePruneUnmatchedPrograms = () => {
    if (controlsDisabled || registering) return;
    const next = trustedPrograms.filter(path => knownProgramPaths.has(normalizeProgramPath(path)));
    onPatch({ trustedPrograms: next });
    setFeedback("已移除不在当前宿主校验列表中的旧程序项。");
    setFeedbackError(false);
  };

  const handleConfirmRegister = async () => {
    if (controlsDisabled || registering || !canRegister) return;
    setConfirming(false);
    setRegistering(true);
    setFeedback("正在打开可信主窗口目录选择器并核验环境标识…");
    setFeedbackError(false);
    try {
      const picked = await api.pickNodeCommandInstallationDirectory();
      if (!mounted.current) return;
      if (!picked || !picked.trim()) {
        setFeedback("已取消目录选择；未更改环境登记或当前选择。");
        setFeedbackError(false);
        return;
      }
      await api.registerNodeCommandInstallation(projectId, picked.trim());
      if (!mounted.current) return;
      await load(false);
      if (!mounted.current) return;
      setFeedback("环境登记校验完成；请手动选择新环境，未自动信任或安装。");
      setFeedbackError(false);
    } catch (cause) {
      if (!mounted.current) return;
      setFeedback(`环境登记失败：${sanitizeErrorText(cause)}；原选择已保留。`);
      setFeedbackError(true);
    } finally {
      if (mounted.current) setRegistering(false);
    }
  };

  return (
    <section
      className="cr155-terminal-config"
      aria-label="受控终端配置"
      data-terminal-state={
        isReverse ? "reverse"
          : disabled ? "readonly"
            : isPlanPermission ? "plan"
              : loading ? "loading"
                : error ? "error"
                  : !installations.length ? "empty"
                    : invalidSelectedInstallation ? "invalid"
                      : selectedInstallation?.valid && matchedValidPrograms.length > 0 ? "selected"
                        : "unconfigured"
      }
    >
      <header className="cr155-terminal-head">
        <h3>受控终端／构建</h3>
        <span className="cr155-terminal-badge">{badge}</span>
      </header>
      <p className={`cr155-terminal-status${statusIsError ? " cr155-terminal-error" : ""}`} role="status">
        {statusMessage}
      </p>
      {registryBlockers.length > 0 && !loading && !error && (
        <p className="cr155-terminal-status cr155-terminal-error" role="alert">
          登记目录提示：{registryBlockers.map(item => sanitizeErrorText(item)).join("；")}
        </p>
      )}

      <div className="orch-field">
        <label htmlFor="cr155-terminal-installation">已登记的可信环境</label>
        <select
          id="cr155-terminal-installation"
          data-cr155-terminal="installation"
          disabled={controlsDisabled || registering}
          value={selectedInstallationId}
          aria-invalid={invalidSelectedInstallation}
          onChange={event => handleInstallationChange(event.target.value)}
        >
          <option value="">请选择环境（不默认信任）</option>
          {selectedInstallationId && !selectedInstallation && (
            <option value={selectedInstallationId}>
              已保存环境（{loading ? "核对中" : error ? "待重新读取" : "已失效／未在列表"}）· {selectedInstallationId.slice(0, 16)}
            </option>
          )}
          {installations.map((item, index) => (
            <option
              key={item.id}
              value={item.id}
              disabled={!item.valid && item.id !== selectedInstallationId}
            >
              已登记环境 {String(index + 1).padStart(2, "0")} · {item.version || "版本未知"} · {item.valid ? "可用" : "已失效"}
            </option>
          ))}
        </select>

        {selectedInstallation && (
          <div className="cr155-terminal-installation">
            <code>{selectedInstallation.id}</code>
            <span className={selectedInstallation.valid ? undefined : "cr155-terminal-error"}>
              {selectedInstallation.version || "版本未知"} ·{" "}
              {selectedInstallation.valid
                ? "固定签名／版本与旁置 runner 已核验"
                : selectedInstallation.blockers.map(item => sanitizeErrorText(item)).join("；") || "固定版本／签名 hash 不匹配，旁置 runner 校验未通过"}
            </span>
            <details>
              <summary>核对环境标识</summary>
              <code>SHA-256 {selectedInstallation.identityHash || selectedInstallation.id}</code>
              <p>不展示安装根目录或凭据；登记来自可信 main 用户选择，不接受工具 JSON／模型提交。</p>
            </details>
          </div>
        )}

        {missingSavedInstallation && (
          <div className="cr155-terminal-installation">
            <code>{selectedInstallationId}</code>
            <span className="cr155-terminal-error">
              旧已选环境不在当前宿主登记列表中；原值已保留，不会自动替换。可选择其它有效环境或清除当前选择。
            </span>
          </div>
        )}

        <div className="cr155-terminal-actions">
          <button
            type="button"
            className="orch-btn"
            data-cr155-terminal="retry"
            disabled={loading || registering || disabled}
            onClick={() => void load(true)}
          >
            重新读取
          </button>
          <button
            type="button"
            className="orch-btn"
            data-cr155-terminal="register"
            disabled={controlsDisabled || registering || !canRegister}
            onClick={() => {
              setConfirming(true);
              setFeedback("");
              setFeedbackError(false);
            }}
          >
            {registering ? "登记中…" : "登记环境…"}
          </button>
          {invalidSelectedInstallation && !controlsDisabled && !registering && (
            <button
              type="button"
              className="orch-btn"
              data-cr155-terminal="clear"
              onClick={() => handleInstallationChange("")}
            >
              清除失效选择
            </button>
          )}
        </div>

        {!loading && !error && !canRegister && !disabled && (
          <small>当前非主窗口只能选择已登记环境；登记必须回到可信主窗口。</small>
        )}
      </div>

      {confirming && !controlsDisabled && canRegister && (
        <div className="cr155-terminal-register" role="group" aria-label="可信主窗口登记环境">
          <b>选择已安装 helper 目录</b>
          <p>
            仅由可信主窗口打开系统目录选择器，再由宿主核验固定签名、版本 hash 与应用旁置 runner。登记完成后仍须用户手动选择，不自动信任或安装。
          </p>
          <div className="cr155-terminal-actions">
            <button
              type="button"
              className="orch-btn primary"
              data-cr155-terminal="confirm"
              disabled={registering}
              onClick={() => void handleConfirmRegister()}
            >
              选择目录并登记
            </button>
            <button
              type="button"
              className="orch-btn"
              data-cr155-terminal="cancel"
              disabled={registering}
              onClick={() => {
                setConfirming(false);
                setFeedback("已取消登记；原环境选择保持不变。");
                setFeedbackError(false);
              }}
            >
              取消
            </button>
          </div>
        </div>
      )}

      <div className="orch-field">
        <span className="orch-field-label" id="cr155-terminal-program-label">宿主发现并校验的程序</span>
        <div
          className="cr155-terminal-programs"
          role="group"
          aria-labelledby="cr155-terminal-program-label"
        >
          {programs.length > 0 ? programs.map(item => {
            const checked = !!item.program && normalizedTrusted.has(normalizeProgramPath(item.program));
            const sha = item.identity?.sha256 ?? "";
            const file = programFileName(item);
            return (
              <label className="cr155-terminal-program" key={`${item.alias}:${sha || "invalid"}`}>
                <input
                  type="checkbox"
                  data-cr155-terminal="program"
                  data-program-alias={item.alias}
                  checked={checked}
                  disabled={!readyForPrograms || !item.valid || !item.program}
                  onChange={event => handleProgramToggle(item, event.target.checked)}
                />
                <span>
                  <b>{item.label}</b>
                  <small>
                    {file} ·{" "}
                    {item.valid
                      ? "宿主已校验"
                      : item.blockers.map(reason => sanitizeErrorText(reason)).join("；") || "宿主批准标识已失效，不能选择"}
                  </small>
                  <code>{item.alias}{sha ? ` / ${sha.slice(0, 16)}…` : ""}</code>
                  <details>
                    <summary>核对完整程序标识</summary>
                    <code>SHA-256 {sha || "未通过校验"}</code>
                    <p>
                      宿主发现并校验的绝对 program 仅在宿主内部；界面展示 alias / label / identity.sha256，用户仅选择，不填写路径或凭据。
                    </p>
                  </details>
                </span>
              </label>
            );
          }) : (
            <p className="cr155-terminal-empty-programs">
              {loading ? "正在发现宿主已校验的构建／测试程序…" : error ? "读取程序候选失败；已保留原勾选配置。" : "当前未发现可用的常规构建／测试程序候选。"}
            </p>
          )}
        </div>
        {unmatchedTrustedCount > 0 && (
          <div className="cr155-terminal-unmatched" role="status">
            <span>节点已保存 {unmatchedTrustedCount} 项不在当前宿主校验列表中的旧程序配置（已隐藏本机绝对路径）。</span>
            {!controlsDisabled && !registering && (
              <button type="button" className="orch-btn" onClick={handlePruneUnmatchedPrograms}>
                移除失效程序项
              </button>
            )}
          </div>
        )}
        <small className="cr155-terminal-shell-policy">
          {shellAllowed
            ? "宿主已启用受限 Shell 策略；仍须逐调用核验。"
            : "PowerShell / cmd：本轮不开放（shellAllowed=false），没有选择入口。常规构建／测试程序选择不放宽安装或网络信任。"}
        </small>
      </div>

      <div className="orch-field">
        <label htmlFor="cr155-terminal-cwd">工作目录（固定）</label>
        <input
          id="cr155-terminal-cwd"
          readOnly
          value={`${workDirectory} · 当前项目根目录`}
        />
        <small>由宿主从项目 rootUri 解析；不能编辑，不暴露绝对路径。</small>
      </div>

      <div className="orch-field">
        <label htmlFor="cr155-terminal-network">网络策略（继承权限）</label>
        <input
          id="cr155-terminal-network"
          readOnly
          value={`${networkLabel} · ${effectivePermission}`}
        />
        <small>只有 full 继承 Allowed，其它均为 Disabled。宿主不能证明策略生效时阻断；工具参数不能升级。</small>
      </div>

      <p
        className={`cr155-terminal-feedback${feedbackError ? " is-error" : ""}`}
        role="status"
      >
        {registering ? "正在校验受控环境标识…" : feedback}
      </p>
    </section>
  );
}
