import { permissionOptions } from "@/modules/settings/cliCapabilities";
import type { PlatformPermissionId } from "./ModelPicker";

export function platformPermissionChoice(value: string | null | undefined): PlatformPermissionId | null {
  return value === "readonly" || value === "limited" || value === "full" ? value : null;
}

export function platformSessionPermission(value: string | null | undefined): PlatformPermissionId | null | undefined {
  if (value == null || ["default", "plan", "agent", "auto", "full"].includes(value)) return undefined;
  return platformPermissionChoice(value.startsWith("platform:") ? value.slice("platform:".length) : value);
}

export function cliDefaultPermission(raw: string | null, cli: string): string {
  if (raw == null) return "default";
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return "";
    const permission = "permission" in value ? value.permission : "default";
    return permissionOptions(cli).some(option => option.enabled && option.id === permission) ? String(permission) : "";
  } catch { return ""; }
}

export function lastModelPreference(raw: string | null): { providerId: string; modelId: string; effort: string | null } | null {
  if (raw == null) return null;
  try {
    const value = JSON.parse(raw);
    if (typeof value?.providerId !== "string" || !value.providerId || typeof value.modelId !== "string" || !value.modelId) return null;
    if (value.effort != null && typeof value.effort !== "string") return null;
    return { providerId: value.providerId, modelId: value.modelId, effort: value.effort ?? null };
  } catch { return null; }
}
