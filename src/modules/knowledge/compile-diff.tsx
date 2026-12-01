import React, { useMemo } from "react";
import type { CompileDiff } from "../../api/knowledge-compile";
/** Deterministic prefix/suffix comparison, never model-provided HTML. Not a semantic fact merger. */
export function CompileDiffView({
  diff,
  loading,
  error,
}: {
  diff: CompileDiff | null;
  loading: boolean;
  error: string;
}) {
  const lines = useMemo(() => {
    if (!diff) return [];
    const before = (diff.targetText ?? "").split("\n"),
      after = diff.candidateText.split("\n");
    if (diff.isNew) return after.map((text) => ({ text, type: "add" }));
    let prefix = 0;
    while (
      prefix < before.length &&
      prefix < after.length &&
      before[prefix] === after[prefix]
    )
      prefix++;
    let suffix = 0;
    while (
      suffix < before.length - prefix &&
      suffix < after.length - prefix &&
      before[before.length - suffix - 1] === after[after.length - suffix - 1]
    )
      suffix++;
    return [
      ...before.slice(0, prefix).map((text) => ({ text, type: "same" })),
      ...before
        .slice(prefix, before.length - suffix)
        .map((text) => ({ text, type: "remove" })),
      ...after
        .slice(prefix, after.length - suffix)
        .map((text) => ({ text, type: "add" })),
      ...after
        .slice(after.length - suffix)
        .map((text) => ({ text, type: "same" })),
    ];
  }, [diff]);
  return (
    <>
      <div className="cr117-diff-head">
        <b>候选变更对照</b>
        <span>
          {diff?.isNew
            ? "新生成页"
            : diff
              ? "当前目标与候选逐行比较"
              : "只读 · 待审阅"}
        </span>
      </div>
      {diff?.conflict && (
        <p className="cr117-alert" role="alert">
          目标版本与生成基线不一致，保留手写内容；已阻止发布。
        </p>
      )}
      <div className="cr117-diff-scroll" tabIndex={0} aria-label="候选变更对照">
        {loading ? (
          <p role="status">正在核验版本并加载变更对照…</p>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : diff ? (
          lines.slice(0, 2400).map((line, i) => (
            <p
              key={i}
              className={`cr117-diff-line ${line.type === "add" ? "is-add" : line.type === "remove" ? "is-change" : ""}`}
            >
              <span>
                {line.type === "add" ? "+" : line.type === "remove" ? "−" : "·"}
              </span>
              {line.text || " "}
            </p>
          ))
        ) : (
          <p>尚无可预览内容。</p>
        )}
      </div>
      {lines.length > 2400 && (
        <p className="cr117-form-note">
          对照超过 2400 行，仅显示前 2400
          行；请缩小来源范围后重新生成，当前未完整核验。
        </p>
      )}
      <p className="cr117-form-note">
        ＋为候选新增，−为当前目标中将被替换的内容；差异仅供核验，不代表事实确定。
      </p>
    </>
  );
}
