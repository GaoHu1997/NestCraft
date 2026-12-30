type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export async function invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  const handler = (window as unknown as { __cr225IPC?: Invoke }).__cr225IPC;
  if (!handler) throw new Error("cr225 IPC mock missing");
  return handler(cmd, args ?? {});
}

export class Channel<T = unknown> {
  onmessage: ((message: T) => void) | null = null;
}
