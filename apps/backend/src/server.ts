import http from 'http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { closeDatabasePool, checkDatabaseConnection } from './config/database.js';
import { closeRedis } from './config/redis.js';
import {
  startAttemptAutoSubmitWorker,
  stopAttemptAutoSubmitWorker,
  stopAndDrainAttemptAutoSubmitWorker,
} from './modules/attempt/attempt.worker.js';
import {
  attachProctoringWebSocketServer,
  closeProctoringWebSocketServer,
} from './modules/proctoring/proctoring.ws.js';

const app = createApp();
const server = http.createServer(app);
attachProctoringWebSocketServer(server);

async function startServer(): Promise<void> {
  // Check initial database connectivity (non-fatal warning during local dev scaffolding)
  const dbStatus = await checkDatabaseConnection();
  if (dbStatus.connected) {
    // eslint-disable-next-line no-console
    console.log(
      `Database connectivity established (role: ${dbStatus.currentUser}, latency: ${dbStatus.latencyMs}ms).`
    );
  } else {
    // eslint-disable-next-line no-console
    console.warn(
      `Database connection warning: ${dbStatus.error}. Ensure Docker PostgreSQL is running.`
    );
  }

  server.listen(env.PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`=======================================================`);
    // eslint-disable-next-line no-console
    console.log(`SafeExam Modular Monolith Backend listening on port ${env.PORT}`);
    // eslint-disable-next-line no-console
    console.log(`Environment: ${env.NODE_ENV}`);
    // eslint-disable-next-line no-console
    console.log(`Health Check: http://localhost:${env.PORT}/api/v1/health`);
    // eslint-disable-next-line no-console
    console.log(`=======================================================`);

    // Start background worker for auto-submitting expired attempts
    startAttemptAutoSubmitWorker();
  });
}

// Graceful Shutdown
let isShuttingDown = false;
async function gracefulShutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  // eslint-disable-next-line no-console
  console.log(`\nReceived ${signal}. Initiating graceful shutdown...`);

  // Stop scheduling new background worker sweeps
  stopAttemptAutoSubmitWorker();

  server.close(async err => {
    if (err) {
      // eslint-disable-next-line no-console
      console.error('Error during HTTP server closure:', err);
    } else {
      // eslint-disable-next-line no-console
      console.log('HTTP server closed successfully.');
    }

    try {
      await stopAndDrainAttemptAutoSubmitWorker();
      await closeProctoringWebSocketServer();
      await closeRedis();
      await closeDatabasePool();
      // eslint-disable-next-line no-console
      console.log('WebSocket server, Redis client, and PostgreSQL pool terminated.');
    } catch (poolErr) {
      // eslint-disable-next-line no-console
      console.error('Error while closing server resources:', poolErr);
    }

    // eslint-disable-next-line no-console
    console.log('Graceful shutdown completed.');
    process.exitCode = err ? 1 : 0;
  });

  // Force exit after 10s timeout if handles fail to drain
  const forceTimer = setTimeout(() => {
    // eslint-disable-next-line no-console
    console.error('Graceful shutdown timed out after 10s. Forcing exit.');
    process.exit(1);
  }, 10000);
  forceTimer.unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('uncaughtException', err => {
  // eslint-disable-next-line no-console
  console.error('Uncaught Exception thrown:', err);
  process.exit(1);
});

process.on('unhandledRejection', reason => {
  // eslint-disable-next-line no-console
  console.error('Unhandled Promise Rejection:', reason);
  process.exit(1);
});

startServer();
