/** 提取后端/异常的可读错误文案，供主机身份确认使用。 */
export function errText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error && error.message) return error.message;
  try {
    const message = String((error as { message?: unknown })?.message ?? error);
    return message || "操作失败";
  } catch {
    return "操作失败";
  }
}