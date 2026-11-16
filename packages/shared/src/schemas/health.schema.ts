import { z } from 'zod';

export const HealthStatusSchema = z.object({
  status: z.enum(['ok', 'degraded', 'down']),
  timestamp: z.string().datetime(),
  uptime: z.number().nonnegative(),
  version: z.string(),
  services: z.object({
    database: z.enum(['connected', 'disconnected', 'degraded']),
    redis: z.enum(['connected', 'disconnected', 'degraded']).optional(),
  }),
});

export type HealthStatus = z.infer<typeof HealthStatusSchema>;
