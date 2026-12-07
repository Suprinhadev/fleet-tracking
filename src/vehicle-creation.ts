import type { Response } from "express";

export async function persistVehicleMetadata(
  res: Response,
  traccarDeviceId: number,
  insert: () => Promise<void>,
): Promise<boolean> {
  try {
    await insert();
    return true;
  } catch (error) {
    const code = typeof error === "object" && error !== null
      ? Reflect.get(error, "code")
      : undefined;
    console.error(
      "Vehicle metadata insertion failed for Traccar device",
      traccarDeviceId,
      typeof code === "string" && /^[A-Za-z0-9_]{1,32}$/.test(code)
        ? code
        : "database error",
    );
    res.status(502).json({
      error: "O dispositivo foi criado no Traccar, mas falhou o registo dos metadados no sistema. Contacte o suporte antes de tentar novamente.",
      traccarDeviceId,
    });
    return false;
  }
}
