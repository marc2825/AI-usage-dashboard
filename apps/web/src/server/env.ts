import { z } from 'zod';

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().default('pglite:./data/pglite'),
  /** Public origin of the dashboard, e.g. https://usage.example.com (used for links & CSRF origin checks). */
  APP_URL: z.string().optional(),
  /** Required in production to create the first (owner) account at /setup. */
  SETUP_TOKEN: z.string().min(16).optional(),
  ALLOW_OPEN_SETUP: z.enum(['true', 'false']).default('false'),
  /** Allow additional users to sign up (multi-user deployments). */
  ALLOW_SIGNUP: z.enum(['true', 'false']).default('false'),
  /** Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. */
  CRON_SECRET: z.string().min(16).optional(),
  RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  SESSION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** Trust X-Forwarded-For for client IPs (true on Vercel / behind a reverse proxy). */
  TRUST_PROXY: z.enum(['true', 'false']).default('true'),
});

export type AppEnv = z.infer<typeof Env>;

export function loadEnv(source: Record<string, string | undefined> = process.env): AppEnv {
  return Env.parse(source);
}
