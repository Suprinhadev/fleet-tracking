import type { RequestHandler } from "express";
import { z } from "zod";
import type { AppUser } from "./auth.js";

type AuthUser = {
  id: string;
  email?: string;
  new_email?: string;
  user_metadata?: Record<string, unknown>;
};

export type OwnProfile = {
  id: string;
  displayName: string | null;
  email: string | null;
  contact: string | null;
  whatsapp: string | null;
  emailVerificationRequired: boolean;
};

export type OwnProfileUpdate = {
  displayName?: string;
  email?: string;
  contact?: string | null;
  whatsapp?: string | null;
};

type AuditAction = (
  action: string,
  entityType: string,
  entityId: string | number | null,
  userId: string,
  details?: Record<string, unknown>,
) => Promise<void>;

type OwnAccountDependencies = {
  updateProfile: (
    appUser: AppUser,
    authUser: AuthUser,
    accessToken: string,
    update: OwnProfileUpdate,
  ) => Promise<OwnProfile>;
  verifyCurrentPassword: (
    email: string,
    currentPassword: string,
  ) => Promise<boolean>;
  updatePassword: (userId: string, newPassword: string) => Promise<void>;
  revokeSessions: (
    userId: string,
    accessToken: string,
    keepCurrent: boolean,
  ) => Promise<{ revokedAt: string; keptCurrent: boolean }>;
  auditAction: AuditAction;
};

const profileUpdateSchema = z.object({
  displayName: z.string().trim().min(2).max(100).optional(),
  email: z.string().trim().email().optional(),
  contact: z.string().trim().max(40).nullable().optional(),
  whatsapp: z.string().trim().max(40).nullable().optional(),
}).strict().refine(
  (value) => Object.keys(value).length > 0,
  { message: "Indique pelo menos um campo a atualizar" },
);

const passwordUpdateSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(12).max(128),
}).strict();

const revokeSessionsSchema = z.object({
  keepCurrent: z.boolean().optional().default(true),
}).strict();

function getAccessToken(authorization: string | undefined): string | null {
  return authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : null;
}

function getProfile(appUser: AppUser, authUser: AuthUser): OwnProfile {
  return {
    id: authUser.id,
    displayName: appUser.displayName,
    email: authUser.email || null,
    contact: typeof authUser.user_metadata?.contact === "string"
      ? authUser.user_metadata.contact
      : null,
    whatsapp: typeof authUser.user_metadata?.whatsapp === "string"
      ? authUser.user_metadata.whatsapp
      : null,
    emailVerificationRequired: Boolean(authUser.new_email),
  };
}

export function createSelfServiceAccountHandlers(
  dependencies: OwnAccountDependencies,
) {
  const get: RequestHandler = (_req, res) => {
    res.json(getProfile(
      res.locals.appUser as AppUser,
      res.locals.authUser as AuthUser,
    ));
  };

  const update: RequestHandler = async (req, res) => {
    const body = profileUpdateSchema.safeParse(req.body);
    if (!body.success) {
      return res.status(400).json({ error: "Dados de perfil inválidos" });
    }

    const accessToken = getAccessToken(req.headers.authorization);
    if (!accessToken) {
      return res.status(401).json({ error: "Sessão inválida" });
    }

    const appUser = res.locals.appUser as AppUser;
    const authUser = res.locals.authUser as AuthUser;
    try {
      const profile = await dependencies.updateProfile(
        appUser,
        authUser,
        accessToken,
        body.data,
      );
      await dependencies.auditAction(
        "own_profile_updated",
        "user",
        appUser.id,
        appUser.id,
        {
          changedFields: Object.keys(body.data).sort(),
          emailVerificationRequired: profile.emailVerificationRequired,
        },
      );
      return res.json(profile);
    } catch {
      return res.status(500).json({ error: "Não foi possível atualizar o perfil" });
    }
  };

  const changePassword: RequestHandler = async (req, res) => {
    const body = passwordUpdateSchema.safeParse(req.body);
    if (!body.success) {
      return res.status(400).json({ error: "Dados de password inválidos" });
    }

    const accessToken = getAccessToken(req.headers.authorization);
    const authUser = res.locals.authUser as AuthUser;
    if (!accessToken || !authUser.email) {
      return res.status(401).json({ error: "Sessão inválida" });
    }

    try {
      const passwordMatches = await dependencies.verifyCurrentPassword(
        authUser.email,
        body.data.currentPassword,
      );
      if (!passwordMatches) {
        return res.status(401).json({ error: "Password atual inválida" });
      }

      await dependencies.updatePassword(authUser.id, body.data.newPassword);
      const revocation = await dependencies.revokeSessions(
        authUser.id,
        accessToken,
        true,
      );
      await dependencies.auditAction(
        "own_password_updated",
        "user",
        authUser.id,
        authUser.id,
        { otherSessionsRevoked: true, currentSessionKept: revocation.keptCurrent },
      );
      return res.status(204).send();
    } catch {
      return res.status(500).json({ error: "Não foi possível alterar a password" });
    }
  };

  const revoke: RequestHandler = async (req, res) => {
    const body = revokeSessionsSchema.safeParse(req.body ?? {});
    if (!body.success) {
      return res.status(400).json({ error: "Dados de revogação inválidos" });
    }

    const accessToken = getAccessToken(req.headers.authorization);
    const authUser = res.locals.authUser as AuthUser;
    if (!accessToken) {
      return res.status(401).json({ error: "Sessão inválida" });
    }

    try {
      const revocation = await dependencies.revokeSessions(
        authUser.id,
        accessToken,
        body.data.keepCurrent,
      );
      await dependencies.auditAction(
        "own_sessions_revoked",
        "user",
        authUser.id,
        authUser.id,
        { currentSessionKept: revocation.keptCurrent },
      );
      return res.status(200).json({
        accessTokensRevokedAt: revocation.revokedAt,
        currentSessionKept: revocation.keptCurrent,
      });
    } catch {
      return res.status(500).json({ error: "Não foi possível terminar as sessões" });
    }
  };

  return { get, update, changePassword, revoke };
}
