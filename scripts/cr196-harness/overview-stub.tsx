import React from "react";

/** 软件隔离验证专用：概览页轻量夹具，避免 App 导航验证被概览真实数据依赖干扰。 */
export function OverviewHome() {
  return <div className="ov-stub" data-testid="overview-stub">
    <h1>概览</h1>
    <p>概览页沿用现有实现（隔离验证夹具）</p>
  </div>;
}
