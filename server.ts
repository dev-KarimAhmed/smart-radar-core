import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config();

import express from 'express';
import path from 'path';
import next from 'next';
import fs from 'fs';
import { passwordResetRouter } from './src/server/api/password-reset';
import { createLegacyOpsRouter } from './src/server/api/legacy-ops-router';
import { createLegacyDelegateRouter } from './src/server/api/legacy-delegate-router';

const getFirebaseApiKey = (): string => {
  try {
    const configPath = path.join(process.cwd(), 'firebase-applet-config.json');
    const rawData = fs.readFileSync(configPath, 'utf8');
    const config = JSON.parse(rawData);
    return config.apiKey || '';
  } catch (err) {
    console.error('Failed to read firebase-applet-config.json:', err);
    return '';
  }
};

async function verifyFirebaseIdToken(idToken: string): Promise<string | null> {
  if (!idToken) return null;
  try {
    const apiKey = getFirebaseApiKey();
    if (!apiKey) return null;
    const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as any;
    if (data?.users?.length > 0) {
      return data.users[0].localId;
    }
  } catch (err) {
    console.error('[Token Verification Error]:', err);
  }
  return null;
}

async function startServer() {
  const dev = process.env.NODE_ENV !== 'production';
  const nextApp = next({ dev, hostname: '0.0.0.0', port: 3000 });
  const nextHandler = nextApp.getRequestHandler();

  await nextApp.prepare();

  const app = express();
  const PORT = 3000;

  app.disable('x-powered-by');
  app.use((_req, res, nextFn) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), payment=(), usb=(), geolocation=(self)');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    nextFn();
  });

  const rateLimitMap = new Map<string, { timestamps: number[] }>();
  const LIMIT_WINDOW_MS = 60 * 1000;
  const MAX_REQUESTS_PER_WINDOW = 30;

  const rateLimiterMiddleware = (req: express.Request, res: express.Response, nextFn: express.NextFunction) => {
    const ip = (req.headers['x-forwarded-for'] as string || req.socket.remoteAddress || 'unknown-ip').split(',')[0].trim();
    const now = Date.now();
    let tracker = rateLimitMap.get(ip);
    if (!tracker) {
      tracker = { timestamps: [] };
      rateLimitMap.set(ip, tracker);
    }
    tracker.timestamps = tracker.timestamps.filter((t) => now - t < LIMIT_WINDOW_MS);
    if (tracker.timestamps.length >= MAX_REQUESTS_PER_WINDOW) {
      return res.status(429).json({
        success: false,
        error: 'تهديد حركي: تم تجاوز حد الطلبات المسموح به لحماية الموارد السحابية المعزولة.',
      });
    }
    tracker.timestamps.push(now);
    nextFn();
  };

  const jsonParser = express.json();
  const expressRoutesWithBody = [
    '/api/password-reset',
    '/api/revive-driver',
    '/api/redeem-voucher',
    '/api/commute-driver',
    '/api/kill-switch',
    '/api/clear-delegate-dues',
    '/api/verify-signatures',
    '/api/reconcile-and-sign',
    '/api/generate-magic-link',
    '/api/verify-magic-link',
    '/api/delegate-task-transition',
  ];

  app.use((req, res, nextFn) => {
    if (expressRoutesWithBody.some((r) => req.path.startsWith(r))) {
      return jsonParser(req, res, nextFn);
    }
    return nextFn();
  });

  app.use('/api/password-reset', rateLimiterMiddleware);
  app.use('/api', passwordResetRouter);

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ status: 'healthy' });
  });

  const activeBackendLocks = new Set<string>();
  const acquireBackendLock = (key: string): boolean => {
    if (activeBackendLocks.has(key)) return false;
    activeBackendLocks.add(key);
    return true;
  };
  const releaseBackendLock = (key: string) => {
    activeBackendLocks.delete(key);
  };

  app.use('/api', createLegacyOpsRouter(acquireBackendLock, releaseBackendLock, rateLimiterMiddleware));
  app.use(
    '/api',
    createLegacyDelegateRouter(PORT, acquireBackendLock, releaseBackendLock, verifyFirebaseIdToken, rateLimiterMiddleware),
  );

  app.all('*all', (req, res) => {
    return nextHandler(req, res);
  });

  const httpServer = app.listen(PORT, '0.0.0.0', async () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
    try {
      const { initSovereign72hPurgeWorker } = await import('./src/server/cron/purge-72h-ledger');
      initSovereign72hPurgeWorker();
    } catch (err) {
      console.error('[Purge Worker Init Error]:', err);
    }
  });

  let isShuttingDown = false;
  const handleShutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\n[Shutdown] Received ${signal}. Logging out active sessions...`);
    try {
      const { clearAllActiveSessionsOnShutdown } = await import('./src/server/api/shutdown-sessions');
      const cleared = await clearAllActiveSessionsOnShutdown();
      console.log(`[Shutdown] Cleared ${cleared} active session(s).`);
    } catch (err) {
      console.error('[Shutdown Session Cleanup Error]:', err);
    } finally {
      httpServer.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 500);
    }
  };

  process.on('SIGINT', () => void handleShutdown('SIGINT'));
  process.on('SIGTERM', () => void handleShutdown('SIGTERM'));
}

void startServer();
