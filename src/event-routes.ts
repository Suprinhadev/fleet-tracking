import type { SupabaseClient } from "@supabase/supabase-js";
import type { RequestHandler } from "express";
import { z } from "zod";
import type { AppUser } from "./auth.js";
import { AlertStoreError } from "./alert-status.js";
import type { createAlertStore } from "./supabase/alerts.js";

type EventRouteDependencies = {
  supabase: SupabaseClient;
  alertStore: ReturnType<typeof createAlertStore>;
  getDeviceScope: (user: AppUser) => Promise<number[] | undefined>;
  auditAction: (
    action: string,
    entityType: string,
    entityId: number,
    userId: string,
    details: Record<string, unknown>,
  ) => Promise<void>;
};

export function createEventHandlers(dependencies: EventRouteDependencies): {
  listAlerts: RequestHandler;
  acknowledgeAlert: RequestHandler;
  listNotifications: RequestHandler;
  readNotification: RequestHandler;
} {
  return {
    async listAlerts(_req, res) {
      try {
        const deviceIds = await dependencies.getDeviceScope(res.locals.appUser);
        res.json(await dependencies.alertStore.list(deviceIds));
      } catch (error) {
        res.status(500).json({ error: (error as Error).message });
      }
    },
    async acknowledgeAlert(req, res) {
      const eventId = z.coerce.number().int().positive().safeParse(req.params.eventId);
      if (!eventId.success) return res.status(400).json({ error: "Alerta inválido" });
      const body = z.object({
        status: z.enum(["acknowledged", "resolved"]),
        notes: z.string().max(2000).optional(),
      }).safeParse(req.body);
      if (!body.success) return res.status(400).json(body.error.flatten());

      try {
        const appUser = res.locals.appUser as AppUser;
        const deviceIds = await dependencies.getDeviceScope(appUser);
        const updated = await dependencies.alertStore.updateStatus(
          eventId.data,
          body.data,
          res.locals.authUser.id,
          deviceIds,
          appUser.role === "owner" ? 404 : 403,
        );
        await dependencies.auditAction(
          `alert_${body.data.status}`, "alert", eventId.data,
          res.locals.authUser.id, { notes: body.data.notes || null },
        );
        res.json(updated);
      } catch (error) {
        if (error instanceof AlertStoreError) {
          return res.status(error.statusCode).json({ error: error.message });
        }
        res.status(500).json({ error: (error as Error).message });
      }
    },
    async listNotifications(_req, res) {
      try {
        const deviceIds = await dependencies.getDeviceScope(res.locals.appUser);
        if (deviceIds && !deviceIds.length) return res.json([]);
        let query = dependencies.supabase
          .from("notifications")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(100);
        if (deviceIds) query = query.in("device_id", deviceIds);
        const { data, error } = await query;
        if (error) throw error;
        res.json(data || []);
      } catch (error) {
        res.status(500).json({ error: (error as Error).message });
      }
    },
    async readNotification(req, res) {
      const notificationId = z.coerce.number().int().positive().safeParse(req.params.notificationId);
      if (!notificationId.success) return res.status(400).json({ error: "Notificação inválida" });

      try {
        const appUser = res.locals.appUser as AppUser;
        const deviceIds = await dependencies.getDeviceScope(appUser);
        const existing = await dependencies.supabase
          .from("notifications")
          .select("device_id, status")
          .eq("id", notificationId.data)
          .maybeSingle();
        if (existing.error) throw existing.error;
        if (!existing.data) return res.status(404).json({ error: "Notificação não encontrada" });
        const deviceId = Number(existing.data.device_id);
        if (deviceIds && !deviceIds.includes(deviceId)) {
          return appUser.role === "owner"
            ? res.status(404).json({ error: "Notificação não encontrada" })
            : res.status(403).json({ error: "Acesso negado à notificação" });
        }
        if (existing.data.status !== "read") {
          const { data, error } = await dependencies.supabase
            .from("notifications")
            .update({ status: "read" })
            .eq("id", notificationId.data)
            .eq("device_id", deviceId)
            .select("id")
            .maybeSingle();
          if (error) throw error;
          if (!data) return res.status(404).json({ error: "Notificação não encontrada" });
        }
        res.json({ id: notificationId.data, status: "read" });
      } catch (error) {
        res.status(500).json({ error: (error as Error).message });
      }
    },
  };
}
