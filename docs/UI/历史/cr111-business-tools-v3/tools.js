// CR111 design fixture. blocked rows are review states, never callable tools.
window.CR111_TOOL_ROWS = [
  ['reverse_source_snapshot','项目与需求','低','config','冻结安全源码并分页返回清单；仅用于当前会话辅助分析。','获取安全源码快照','ready'],
  ['reverse_source_read','项目与需求','低','read','用快照、清单和原件哈希分页读源码；不接受绝对路径。','分页读取安全源码','ready'],
  ['reverse_propose_assisted','项目与需求','中','config','提交带源码证据的辅助待审候选；须由用户审核接纳。','提交辅助逆向候选','ready'],
  ['reverse_revision_read','项目与需求','低','read','读取指定逆向候选修订及审核状态。','读取逆向修订','ready'],
  ['server_prepare_software_deployment','服务器','中','config','冻结软件部署配方与制品；不连接主机、不安装。','准备软件部署','ready'],
  ['server_request_deployment_approval','服务器','中','config','向用户申请冻结部署计划的审批；批准不等于完成。','申请软件部署审批','ready'],
  ['server_deployment_plan','服务器','低','read','读取原冻结部署计划；不发起连接。','读取软件部署计划','ready'],
  ['server_deployment_status','服务器','低','read','读取原部署任务及回执；未知状态不触发重放。','查询软件部署任务','ready'],
  ['server_reconcile_deployment','服务器','中','exec','显式查询原部署运行并对账；需要现有可信连接。','对账原部署任务','ready'],
  ['server_cancel_deployment','服务器','中','exec','请求取消原部署任务；等待实际退出凭证。','请求取消部署任务','ready'],
  ['artifact_publication_list','其他','低','read','列出当前项目有权发现的持久发布产物。','列出已发布产物','ready'],
  ['artifact_publication_detail','其他','低','read','按发布哈希与修订查看目录及当前权限状态。','读取发布产物详情','ready'],
  ['artifact_publication_read','其他','低','read','按发布、修订、文件身份与偏移分块读取原件。','分块读取发布原件','ready'],
];





