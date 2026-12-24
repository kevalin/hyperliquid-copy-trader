import type { FastifyInstance } from "fastify";

import type { EmergencyService } from "../services/emergencyService.js";

export function registerEmergencyRoutes(
  app: FastifyInstance,
  emergency: EmergencyService,
): void {
  app.post("/api/emergency/kill-all", async () => emergency.killAll());
}
