export function isCurrentSourceRequest(requestId: number, requestSourceId: string, latestRequestId: number, activeSourceId: string): boolean {
  return requestId === latestRequestId && requestSourceId === activeSourceId;
}
