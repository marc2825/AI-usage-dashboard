import type { Db } from './db/client';
import type { AppEnv } from './env';

export interface Deps {
  db: Db;
  env: AppEnv;
  now: () => Date;
}

export type PrincipalKind = 'session' | 'device' | 'widget';

export interface Principal {
  kind: PrincipalKind;
  userId: string;
  sessionId?: string;
  tokenId?: string;
  deviceId?: string;
}
