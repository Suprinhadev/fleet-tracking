import "dotenv/config";
import { parseCorsOrigins } from "./cors.js";

export const requireEnvironmentVariable = (
  name: string,
  environment: NodeJS.ProcessEnv = process.env,
): string => {
  const value = environment[name];
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
};

export const config = {
  port: Number(process.env.PORT || 3000),
  corsOrigins: parseCorsOrigins(process.env.CORS_ORIGINS),
  traccarUrl: requireEnvironmentVariable("TRACCAR_API_URL").replace(/\/$/, ""),
  traccarEmail: requireEnvironmentVariable("TRACCAR_EMAIL"),
  traccarPassword: requireEnvironmentVariable("TRACCAR_PASSWORD"),
  supabaseUrl: requireEnvironmentVariable("SUPABASE_URL").replace(/\/$/, ""),
  supabaseAnonKey: requireEnvironmentVariable("SUPABASE_ANON_KEY"),
  supabaseServiceRoleKey: requireEnvironmentVariable("SUPABASE_SERVICE_ROLE_KEY"),
  supabasePasswordResetRedirectUrl:
    process.env.SUPABASE_PASSWORD_RESET_REDIRECT_URL?.trim() || "",
  notificationEmailWebhookUrl: process.env.NOTIFICATION_EMAIL_WEBHOOK_URL?.trim() || "",
  notificationWhatsAppWebhookUrl: process.env.NOTIFICATION_WHATSAPP_WEBHOOK_URL?.trim() || "",
};
