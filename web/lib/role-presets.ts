export type EditableRole = "manager" | "dispatcher" | "viewer";

export type RolePreset = {
  role: EditableRole;
  source: "base" | "default" | "organization";
  permissions: string[];
};
