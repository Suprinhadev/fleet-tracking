import "dotenv/config";
import { parseCorsOrigins } from "./cors.js";

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
};

export const config = {
  port: Number(process.env.PORT || 3000),
  corsOrigins: parseCorsOrigins(process.env.CORS_ORIGINS),
  traccarUrl: required("TRACCAR_API_URL").replace(/\/$/, ""),
  traccarEmail: required("TRACCAR_EMAIL"),
  traccarPassword: required("TRACCAR_PASSWORD"),
  supabaseUrl: required("SUPABASE_URL").replace(/\/$/, ""),
  supabaseServiceRoleKey: required("SUPABASE_SERVICE_ROLE_KEY"),
  supabasePasswordResetRedirectUrl:
    process.env.SUPABASE_PASSWORD_RESET_REDIRECT_URL?.trim() || "",
  notificationEmailWebhookUrl: process.env.NOTIFICATION_EMAIL_WEBHOOK_URL?.trim() || "",
  notificationWhatsAppWebhookUrl: process.env.NOTIFICATION_WHATSAPP_WEBHOOK_URL?.trim() || "",
};
