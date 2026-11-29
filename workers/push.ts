import http from 'node:http';
import { dispatchPendingPushNotifications } from '@/lib/push-dispatcher';

const POLL_MS = Math.max(5_000, Number(process.env.WORKER_POLL_MS ?? 15_000));
const MAX_BACKOFF_MS = Math.max(POLL_MS, Number(process.env.WORKER_MAX_BACKOFF_MS ?? 5 * 60_000));
const HEALTH_PORT = Number(process.env.PORT || 8080);
const FAILURE_THRESHOLD = Math.max(1, Number(process.env.WORKER_FAILURE_THRESHOLD ?? 3));

let stopping = false;
let consecutiveFailures = 0;

function computeBackoffMs(failures: number): number {
  if (failures <= 0) return POLL_MS;
  const exponent = Math.min(failures - 1, 5);
  return Math.min(MAX_BACKOFF_MS, POLL_MS * 2 ** exponent);
}

function startHealthServer(): http.Server {
  const server = http.createServer((req, res) => {
    const pathname = req.url?.split('?')[0];
    if (pathname === '/health') {
      const healthy = consecutiveFailures < FAILURE_THRESHOLD;
      res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: healthy,
          status: healthy ? 'healthy' : 'unhealthy',
          consecutiveFailures,
        }),
      );
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  server.listen(HEALTH_PORT, () => {
    console.info(`sisco.push_worker.health_listening port=${HEALTH_PORT}`);
  });

  return server;
}

async function runOnce(): Promise<boolean> {
  try {
    const result = await dispatchPendingPushNotifications({ notificationLimit: 100, deliveryLimit: 200 });
    if (result.claimed > 0 || result.failed > 0 || result.retrying > 0) {
      console.info('sisco.push_worker.dispatch', result);
    }
    return true;
  } catch (error) {
    console.error('sisco.push_worker.error', error);
    return false;
  }
}

async function main(): Promise<void> {
  console.info(`sisco.push_worker.started pollMs=${POLL_MS} maxBackoffMs=${MAX_BACKOFF_MS}`);
  const healthServer = startHealthServer();

  const shutdown = () => {
    stopping = true;
    healthServer.close();
  };
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, shutdown);
  }

  while (!stopping) {
    const ok = await runOnce();
    if (ok) {
      consecutiveFailures = 0;
    } else {
      consecutiveFailures += 1;
    }

    if (!stopping) {
      const waitMs = computeBackoffMs(consecutiveFailures);
      if (consecutiveFailures > 0) {
        console.warn(`sisco.push_worker.backoff consecutiveFailures=${consecutiveFailures} waitMs=${waitMs}`);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    }
  }
  console.info('sisco.push_worker.stopped');
}

void main().catch((error) => {
  console.error('sisco.push_worker.fatal', error);
  process.exitCode = 1;
});
