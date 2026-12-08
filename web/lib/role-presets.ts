export type EditableRole = "manager" | "dispatcher" | "viewer";

export type RolePreset = {
  role: EditableRole;
  source: "base" | "default" | "organization";
  permissions: string[];
};

export function parseRolePresets(value: unknown): RolePreset[] {
  if (!value || typeof value !== "object" || !("presets" in value) ||
      !Array.isArray(value.presets) || value.presets.length !== 3 ||
      !value.presets.every((item: unknown) => {
        if (!item || typeof item !== "object") return false;
        const preset = item as Record<string, unknown>;
        return (preset.role === "manager" || preset.role === "dispatcher" || preset.role === "viewer") &&
          (preset.source === "base" || preset.source === "default" || preset.source === "organization") &&
          Array.isArray(preset.permissions) && preset.permissions.every((permission: unknown) => typeof permission === "string");
      }) || new Set(value.presets.map((preset: RolePreset) => preset.role)).size !== 3) {
    throw new Error("Resposta de permissões por papel inválida.");
  }
  return value.presets as RolePreset[];
}
