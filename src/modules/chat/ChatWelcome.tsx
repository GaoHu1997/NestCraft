import { useEffect, useState } from "react";

export interface ChatProjectDisplay {
  id: string;
  name: string;
  kind: "code" | "work";
  rootUri?: string;
  isDefault?: boolean;
}

const GREETING_BOUNDARY_HOURS = [5, 9, 12, 14, 18, 23] as const;

export function getWelcomeGreeting(date: Date = new Date()): string {
  const hour = date.getHours();
  if (hour >= 5 && hour < 9) return "早上好，今天从哪项任务开始？";
  if (hour >= 9 && hour < 12) return "上午好，准备推进什么？";
  if (hour >= 12 && hour < 14) return "中午好，需要一起处理什么？";
  if (hour >= 14 && hour < 18) return "下午好，想先推进哪件事？";
  if (hour >= 18 && hour < 23) return "晚上好，还有哪项工作要收尾？";
  return "夜深了，需要我帮你做什么？";
}

function nextGreetingDelayMs(date: Date): number {
  const candidates = GREETING_BOUNDARY_HOURS.map(hour => {
    const boundary = new Date(date);
    boundary.setHours(hour, 0, 0, 0);
    return boundary;
  });
  const tomorrowFirst = new Date(date);
  tomorrowFirst.setDate(tomorrowFirst.getDate() + 1);
  tomorrowFirst.setHours(GREETING_BOUNDARY_HOURS[0], 0, 0, 0);
  const next = candidates.find(c => c.getTime() > date.getTime()) ?? tomorrowFirst;
  return Math.max(1000, next.getTime() - date.getTime());
}

function welcomeContextLine(projectInfo?: ChatProjectDisplay | null, office?: boolean): string {
  if (projectInfo?.isDefault || projectInfo?.id === "default") {
    return "默认项目 · 临时任务区 · 文件保存在 data/default-project";
  }
  if (projectInfo) {
    return projectInfo.kind === "work" || office
      ? `办公项目 · ${projectInfo.name} · 围绕项目资料整理文档与汇报`
      : `编码项目 · ${projectInfo.name} · 可直接读改工作区文件并运行检查`;
  }
  return office
    ? "在下方输入办公意图，与 AI 协作整理文档与资料"
    : "在下方输入想法或任务，与 AI 协同推进工作";
}

/** UI-CR210-v1.1：未开始会话居中简洁欢迎态（无快捷提示卡片）。 */
export function ChatWelcome({
  projectInfo,
  office,
  restoredDraft = false,
}: {
  projectInfo?: ChatProjectDisplay | null;
  office?: boolean;
  restoredDraft?: boolean;
}) {
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setTimeout(() => setClock(new Date()), nextGreetingDelayMs(clock));
    return () => window.clearTimeout(timer);
  }, [clock]);

  const greeting = getWelcomeGreeting(clock);
  const contextLine = welcomeContextLine(projectInfo, office);

  return (
    <section className="chat-welcome-stage" data-chat-welcome aria-label="开始新会话">
      <div className="chat-welcome-head">
        <div className="chat-welcome-brand" aria-hidden="true">
          <img src="/brand/logo-sail.png" alt="" width={24} height={24} />
        </div>
        <h2 className="chat-welcome-greeting">{greeting}</h2>
        <div className="chat-welcome-ctx-row">
          <span className="chat-welcome-ctx">{contextLine}</span>
          {restoredDraft && (
            <span className="chat-welcome-restored" data-chat-restored-pill role="status">
              已恢复上次未发送草稿
            </span>
          )}
        </div>
      </div>
      <p className="chat-welcome-tips">
        输入 <kbd>/</kbd> 调用技能与工具 · 输入 <kbd>@</kbd> 引用文件、知识库或历史会话 · 粘贴或拖入图片
      </p>
    </section>
  );
}
