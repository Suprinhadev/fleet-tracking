import type { OverviewAlertCategory } from "./dashboard-overview";

export type DashboardSection =
  | "overview"
  | "map"
  | "vehicles"
  | "trips"
  | "alerts"
  | "users"
  | "geofences"
  | "audit"
  | "settings";

export type DashboardVehicleState = "moving" | "parked" | "idle" | "offline";

export type DashboardMiniLinkOptions = {
  section: DashboardSection;
  state?: DashboardVehicleState;
  groupId?: string;
  incomplete?: boolean;
  status?: "open" | "acknowledged" | "resolved";
  category?: OverviewAlertCategory;
  period?: "today";
};
