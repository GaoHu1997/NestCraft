// CR-127 临时验证挂载：真实 MessageList + 真实 CSS，浅/深由 html[data-theme] 控制。
// 仅 npm run dev 下通过 /cr127-harness.html 访问；不被任何入口导入，不进生产构建。
import React from "react";
import { createRoot } from "react-dom/client";
import { MessageList, mkMsg } from "@/modules/chat/MessageList";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/modules/chat/chat.css";
import "@/modules/chat/message-zcode.css";
import { installScrollbarReveal } from "@/components/scrollbar";

installScrollbarReveal();

const LONG_ERROR = `HTTP 403 permission_error
url: https://api.example.test/v1/chat/completions
request id: req_demo_7f3a

{
  "error": {
    "type": "permission_error",
    "message": "This model is not enabled for the current API key.",
    "request_id": "req_demo_7f3a"
  }
}

合成错误详情，仅用于 UI 对照，不包含真实凭据或请求数据。
这一行继续补充诊断上下文，用来验证详情区超过最大高度后由自身滚动。
这一行继续补充诊断上下文，用来验证详情区超过最大高度后由自身滚动。
这一行继续补充诊断上下文，用来验证详情区超过最大高度后由自身滚动。
这一行继续补充诊断上下文，用来验证详情区超过最大高度后由自身滚动。`;

const msgs = [
  mkMsg({ id: "u1", role: "user", content: "帮我检查一下模型配置是否正常。", createdAt: Date.now() - 30_000 }),
  mkMsg({ id: "a1", role: "assistant", content: "我先做最后一次请求检查。", createdAt: Date.now() - 20_000 }),
  mkMsg({
    id: "e1",
    role: "error",
    content: "模型服务拒绝了本次请求，请检查模型配置后重新发送。",
    errorDetail: LONG_ERROR,
    isError: true,
    kind: "turnFailure",
    turnId: "turn-cr127-harness",
    createdAt: Date.now(),
  }),
];

const params = new URLSearchParams(location.search);
const theme = params.get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;
const width = Number(params.get("w") ?? 780);

function App() {
  return (
    <div style={{ background: "var(--paper)", color: "var(--ink)", minHeight: "100vh", boxSizing: "border-box", padding: "20px 16px" }}>
      <div style={{ width, maxWidth: "100%", margin: "0 auto", border: "1px solid var(--line)", borderRadius: 10, background: "var(--paper)", overflow: "visible" }}>
        <MessageList msgs={msgs} visible />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
