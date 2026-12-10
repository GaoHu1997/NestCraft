import type { SessionMeta } from "@/api";

type Configuration = Pick<SessionMeta, "runner" | "cliId" | "providerId" | "modelId" | "effort" | "permissionMode">;

/** UI selection intent is independent of list-query generations. No network or timer state. */
export class SessionSelectionFence {
  private selection = 0;
  private revision = 0;
  private confirmed = new Map<string, { revision: number; configuration: Configuration }>();
  private confirmedTitles = new Map<string, { revision: number; title: string }>();

  begin(): number { return ++this.selection; }
  current(): number { return this.selection; }
  accepts(intent: number): boolean { return intent === this.selection; }
  autoSelects(intent: number, currentId: string | null, creating: boolean): boolean {
    return this.accepts(intent) && currentId === null && !creating;
  }
  readRevision(): number { return this.revision; }
  confirm(meta: SessionMeta): void {
    const { runner, cliId, providerId, modelId, effort, permissionMode } = meta;
    this.confirmed.set(meta.id, { revision: ++this.revision, configuration: { runner, cliId, providerId, modelId, effort, permissionMode } });
  }
  confirmTitle(sessionId: string, title: string): void {
    this.confirmedTitles.set(sessionId, { revision: ++this.revision, title });
  }
  fromTitleRead(meta: SessionMeta, readRevision: number): SessionMeta {
    const confirmed = this.confirmedTitles.get(meta.id);
    return confirmed && confirmed.revision > readRevision && confirmed.title !== meta.title ? { ...meta, title: confirmed.title } : meta;
  }
  fromRead(meta: SessionMeta, readRevision: number): SessionMeta {
    const titled = this.fromTitleRead(meta, readRevision);
    const confirmed = this.confirmed.get(meta.id);
    return confirmed && confirmed.revision > readRevision ? { ...titled, ...confirmed.configuration } : titled;
  }
}
