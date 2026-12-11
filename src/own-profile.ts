import { Router, type RequestHandler, type Response } from "express";

export type OwnProfile = {
  id: string;
  userId: string;
  email: string | null;
  displayName: string | null;
  role: string;
  organizationId: string | null;
  organizationName: string | null;
  contact: string | null;
  whatsapp: string | null;
  emailVerificationRequired: boolean;
};

export function createOwnProfileRouter(options: {
  authenticate: RequestHandler;
  loadProfile: (response: Response) => Promise<OwnProfile>;
}) {
  const router = Router();

  router.get("/", options.authenticate, async (_request, response) => {
    try {
      return response.json(await options.loadProfile(response));
    } catch (error) {
      console.error("Could not load authenticated user profile:", error);
      return response.status(500).json({ error: "Não foi possível carregar o perfil." });
    }
  });

  return router;
}
