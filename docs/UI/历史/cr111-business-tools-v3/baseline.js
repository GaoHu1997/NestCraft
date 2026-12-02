// FEAT023 v5 approved fixture (58 builtins, 11 synthetic MCP tools; see design notes).
window.BASE_TOOL_ROWS = [
  {
    "name": "fs.read",
    "desc": "读取项目内文件",
    "risk": "低",
    "group": "基础",
    "on": "true"
  },
  {
    "name": "knowledge.list",
    "desc": "列出项目已授权知识库",
    "risk": "低",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "knowledge.search",
    "desc": "在已授权知识库内检索",
    "risk": "低",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "knowledge.read",
    "desc": "读取知识库笔记正文",
    "risk": "低",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "knowledge.read_many",
    "desc": "批量读取知识库笔记",
    "risk": "低",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "knowledge.links",
    "desc": "查询笔记出链与反向链接（只读）",
    "risk": "低",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "knowledge.graph",
    "desc": "展开知识图谱邻域（只读）",
    "risk": "低",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "ssh-exec",
    "desc": "在服务器上执行命令（需连接、授权与逐次审批）",
    "risk": "高",
    "group": "服务器",
    "on": "true"
  },
  {
    "name": "workbench.discover_tools",
    "desc": "发现工具组及当前可见工具，不改变业务权限",
    "risk": "低",
    "group": "基础",
    "on": "true"
  },
  {
    "name": "workbench.enable_tool_group",
    "desc": "按会话加载工具组，不增加任何业务授权",
    "risk": "低",
    "group": "基础",
    "on": "true"
  },
  {
    "name": "knowledge.create",
    "desc": "需用户写授权，创建 Markdown 文档并返回原件与索引状态",
    "risk": "中",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "knowledge.update",
    "desc": "需用户写授权，按读取 hash 条件更新文档",
    "risk": "中",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "knowledge.recycle",
    "desc": "需用户回收授权，逻辑回收文档，不永久删除",
    "risk": "中",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "knowledge.restore",
    "desc": "需用户写及回收授权，从回收站恢复文档",
    "risk": "中",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "knowledge.operation_status",
    "desc": "复检当前授权后查询保存、索引或未知状态",
    "risk": "低",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "workbench.requirement_sources",
    "desc": "读取完整需求源与场景/AC清单；包括未形成树节点的旧文档和问题",
    "risk": "低",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "workbench.requirement_manifest",
    "desc": "编译特性完整义务与缺口，不产生执行授权",
    "risk": "低",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "workbench.reverse_generate",
    "desc": "从当前代码生成待审草稿；不写正式需求、不替用户接纳",
    "risk": "中",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "workbench.reverse_list",
    "desc": "列出当前项目逆向待审草稿",
    "risk": "低",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "workbench.reverse_read",
    "desc": "读取代码证据、候选需求及未知项，不自动验收",
    "risk": "低",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "workbench.reverse_document",
    "desc": "读取待审候选文档正文，不接纳草稿",
    "risk": "低",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "workbench.execution_task_list",
    "desc": "列出绑定项目的真实任务状态",
    "risk": "低",
    "group": "其他",
    "on": "true"
  },
  {
    "name": "workbench.execution_event_list",
    "desc": "读取绑定项目的任务事件",
    "risk": "低",
    "group": "其他",
    "on": "true"
  },
  {
    "name": "workbench.execution_status",
    "desc": "读取执行收据、制品与验收阻塞",
    "risk": "低",
    "group": "其他",
    "on": "true"
  },
  {
    "name": "workbench.execution_start",
    "desc": "仅启动已被用户授权的冻结任务；未就绪拒绝",
    "risk": "中",
    "group": "其他",
    "on": "true"
  },
  {
    "name": "workbench.execution_stop",
    "desc": "请求受管任务停止；未确认退出保持未知",
    "risk": "中",
    "group": "其他",
    "on": "true"
  },
  {
    "name": "workbench.server_prepare_upload",
    "desc": "冻结项目制品上传计划并提交用户审批，不立即上传",
    "risk": "中",
    "group": "服务器",
    "on": "true"
  },
  {
    "name": "workbench.server_prepare_download",
    "desc": "冻结校验下载计划并提交用户审批，不覆盖本地文件",
    "risk": "中",
    "group": "服务器",
    "on": "true"
  },
  {
    "name": "workbench.server_prepare_deploy",
    "desc": "冻结单主机静态站点版本与健康检查，提交用户审批",
    "risk": "中",
    "group": "服务器",
    "on": "true"
  },
  {
    "name": "workbench.server_operation_status",
    "desc": "查询受管计划的真实执行状态；批准不等成功",
    "risk": "低",
    "group": "服务器",
    "on": "true"
  },
  {
    "name": "workbench.get_context",
    "desc": "获取当前会话绑定的项目上下文",
    "risk": "低",
    "group": "基础",
    "on": "true"
  },
  {
    "name": "workbench.list_projects",
    "desc": "列出项目清单",
    "risk": "低",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "workbench.create_project",
    "desc": "创建项目（重名与目录校验与界面一致）",
    "risk": "中",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "workbench.update_project",
    "desc": "更新项目名称/根目录/图标",
    "risk": "中",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "workbench.get_requirements",
    "desc": "读取项目需求树",
    "risk": "低",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "workbench.read_requirement_doc",
    "desc": "读取需求文档正文",
    "risk": "低",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "workbench.write_requirement_doc",
    "desc": "创建/更新需求文档（自动编号）",
    "risk": "中",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "workbench.list_kbs",
    "desc": "列出知识库与授权状态",
    "risk": "低",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "workbench.create_kb",
    "desc": "创建受管知识库，不自动授予访问",
    "risk": "中",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "workbench.set_kb_grant",
    "desc": "仅可撤销当前项目读取；新增授权请用户操作",
    "risk": "中",
    "group": "知识库",
    "on": "true"
  },
  {
    "name": "workbench.list_servers",
    "desc": "列出服务器主机（不含密钥）",
    "risk": "低",
    "group": "服务器",
    "on": "true"
  },
  {
    "name": "workbench.save_server",
    "desc": "新建/更新服务器主机配置",
    "risk": "中",
    "group": "服务器",
    "on": "true"
  },
  {
    "name": "workbench.generate_image",
    "desc": "AI 生成图片（按配置顺序尝试生图模型，失败自动顺延）",
    "risk": "中",
    "group": "基础",
    "on": "true"
  },
  {
    "name": "workbench.read_skill",
    "desc": "AI 读取已启用技能的正文（任务匹配时先读再执行）",
    "risk": "低",
    "group": "基础",
    "on": "true"
  },
  {
    "name": "workbench.open_panel",
    "desc": "AI 请求打开右侧预览面板（文件/需求/知识/办公文件）",
    "risk": "低",
    "group": "基础",
    "on": "true"
  },
  {
    "name": "workbench.ssh_exec_status",
    "desc": "AI 查询服务器命令审批结论与执行结果",
    "risk": "低",
    "group": "服务器",
    "on": "true"
  },
  {
    "name": "workbench.ssh_connect",
    "desc": "AI 连接服务器主机（凭据由受管密钥文件提供，AI 不经手密码/私钥）",
    "risk": "中",
    "group": "服务器",
    "on": "true"
  },
  {
    "name": "workbench.ssh_disconnect",
    "desc": "AI 断开服务器主机连接（未连接时幂等）",
    "risk": "中",
    "group": "服务器",
    "on": "true"
  },
  {
    "name": "workbench.dispatch_work",
    "desc": "AI 派发编码类工作给受管执行（只建批次与任务，不启动执行、不代表完成）",
    "risk": "中",
    "group": "项目与需求",
    "on": "true"
  },
  {
    "name": "fs.grep",
    "desc": "AI 在授权本地目录内按正则检索文件内容（只读）",
    "risk": "低",
    "group": "搜索",
    "on": "true"
  },
  {
    "name": "fs.glob",
    "desc": "AI 在授权本地目录内按文件名/路径 glob 查找（只读）",
    "risk": "低",
    "group": "搜索",
    "on": "true"
  },
  {
    "name": "web.search",
    "desc": "AI 联网搜索（默认免 key 抓取，可配 Tavily）",
    "risk": "低",
    "group": "搜索",
    "on": "true"
  },
  {
    "name": "web.fetch",
    "desc": "AI 抓取网页并转为 Markdown 正文",
    "risk": "低",
    "group": "搜索",
    "on": "true"
  },
  {
    "name": "workbench.memory_search",
    "desc": "AI 检索个人记忆（只读，返回摘要不含原文对话）",
    "risk": "低",
    "group": "基础",
    "on": "true"
  },
  {
    "name": "workbench.memory_save",
    "desc": "AI 写入一条长期有用记忆（自动去重合并，≤1KB）",
    "risk": "中",
    "group": "基础",
    "on": "true"
  },
  {
    "name": "workbench.memory_list",
    "desc": "AI 列出记忆条目（可按 kind/status 过滤）",
    "risk": "低",
    "group": "基础",
    "on": "true"
  },
  {
    "name": "workbench.memory_forget",
    "desc": "AI 软删除一条记忆",
    "risk": "中",
    "group": "基础",
    "on": "true"
  },
  {
    "name": "workbench.profile_get",
    "desc": "AI 读取用户画像摘要与结构化字段",
    "risk": "低",
    "group": "基础",
    "on": "true"
  }
];
window.BASE_MCP_ROWS = [
  {
    "name": "filesystem",
    "tools": [
      {
        "name": "read_file",
        "desc": "读取受管目录内文件",
        "risk": "中",
        "on": null,
        "control": "none",
        "inputRisk": "中"
      },
      {
        "name": "write_file",
        "desc": "写入文件（受目录白名单约束）",
        "risk": "中",
        "on": null,
        "control": "none",
        "inputRisk": "中"
      },
      {
        "name": "list_directory",
        "desc": "列出目录内容",
        "risk": "中",
        "on": null,
        "control": "none",
        "inputRisk": "中"
      },
      {
        "name": "search_files",
        "desc": "按名称模式搜索文件",
        "risk": "中",
        "on": null,
        "control": "none",
        "inputRisk": "中"
      },
      {
        "name": "create_directory",
        "desc": "创建目录",
        "risk": "中",
        "on": null,
        "control": "none",
        "inputRisk": "中"
      },
      {
        "name": "move_file",
        "desc": "移动或重命名文件",
        "risk": "中",
        "on": null,
        "control": "none",
        "inputRisk": "中"
      }
    ]
  },
  {
    "name": "knowledge-gateway",
    "tools": [
      {
        "name": "kb_query",
        "desc": "检索已授权知识条目",
        "risk": "中",
        "on": null,
        "control": "none",
        "inputRisk": "中"
      },
      {
        "name": "kb_fetch",
        "desc": "按 ID 获取条目正文",
        "risk": "中",
        "on": null,
        "control": "none",
        "inputRisk": "中"
      },
      {
        "name": "kb_sources",
        "desc": "列出可用知识来源",
        "risk": "中",
        "on": null,
        "control": "none",
        "inputRisk": "中"
      }
    ]
  },
  {
    "name": "browser",
    "tools": []
  },
  {
    "name": "cr110-regression",
    "tools": [
      {
        "name": "read_fixture_without_description",
        "desc": "",
        "risk": "中",
        "on": null,
        "control": "none",
        "inputRisk": "低"
      },
      {
        "name": "read_fixture_with_a_very_long_tool_name_for_narrow_view",
        "desc": "仅本机合成协议夹具：长名称与较长说明用于窄屏工具行换行验证，不访问本地业务文件、不修改外部系统。",
        "risk": "中",
        "on": null,
        "control": "none",
        "inputRisk": "高"
      }
    ]
  }
];
