import {
  claudeSkillModel,
  dailyModelBudget,
  createPrisma,
  endpointPoster,
  loadEncryptionKey,
  viemBondedChain,
  type SkillEngine,
} from '@aetherpay/db';
import { parseFacilitatorList, X402_ORG_FACILITATOR } from '@aetherpay/router';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadEnv } from './env.js';
import { createLogger } from './logger.js';
import { FacilitatorRegistry } from './services/facilitators.js';
import { installOutboundGuard } from './services/outbound.js';
import { startGuaranteeWorker } from './services/guarantees.js';
import { startSkillWorker } from './services/skills.js';
import { startWebhookWorker } from './services/webhooks.js';

const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
// Facilitator URLs come from project admins: never let fetch reach internal addresses.
installOutboundGuard({ allowPrivate: env.WEBHOOK_ALLOW_PRIVATE_URLS });
const prisma = createPrisma({ connectionString: env.DATABASE_URL });
const encryptionKey = loadEncryptionKey(env.AETHERPAY_ENCRYPTION_KEY);

const registry = new FacilitatorRegistry({
  prisma,
  encryptionKey,
  logger,
  defaults: env.DEFAULT_FACILITATORS
    ? parseFacilitatorList(env.DEFAULT_FACILITATORS)
    : [X402_ORG_FACILITATOR],
});

const bondedChain =
  env.BONDED_REGISTRY &&
  env.BONDED_BOND_VAULT &&
  env.BONDED_MONITOR_STAKING &&
  env.BONDED_SETTLEMENT &&
  env.BONDED_DISPUTE_COURT
    ? viemBondedChain({
        chainId: env.BONDED_CHAIN_ID,
        registry: env.BONDED_REGISTRY,
        bondVault: env.BONDED_BOND_VAULT,
        monitorStaking: env.BONDED_MONITOR_STAKING,
        settlement: env.BONDED_SETTLEMENT,
        disputeCourt: env.BONDED_DISPUTE_COURT,
        rpcUrls: env.BONDED_RPC_URLS.split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        ...(env.RELAYER_PRIVATE_KEY ? { relayerKey: env.RELAYER_PRIVATE_KEY } : {}),
      })
    : null;
if (!bondedChain) logger.warn('Guarantee contracts not configured: receipts and claims are off');

const skillEngine: SkillEngine = {
  model: env.SKILLS_ANTHROPIC_API_KEY
    ? claudeSkillModel({
        apiKey: env.SKILLS_ANTHROPIC_API_KEY,
        model: env.SKILLS_MODEL,
        budget: dailyModelBudget(prisma, env.SKILLS_DAILY_BUDGET_USD),
      })
    : null,
  post: endpointPoster({ allowPrivate: env.WEBHOOK_ALLOW_PRIVATE_URLS }),
  encryptionKey,
};
if (!skillEngine.model)
  logger.warn('SKILLS_ANTHROPIC_API_KEY not set: instruction skills only run inside Claude');

const app = createApp({
  bondedChain,
  skillEngine,
  publicApiUrl: env.PUBLIC_API_URL,
  prisma,
  logger,
  registry,
  authorizationTtlSeconds: env.AUTHORIZATION_TTL_SECONDS,
  dashboardUrl: env.DASHBOARD_URL,
  corsOrigins: env.CORS_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean),
});

const worker = env.RUN_WEBHOOK_WORKER
  ? startWebhookWorker({
      prisma,
      encryptionKey,
      logger,
      allowPrivateUrls: env.WEBHOOK_ALLOW_PRIVATE_URLS,
      dashboardUrl: env.DASHBOARD_URL,
    })
  : undefined;

const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  logger.info({ port: info.port }, 'AetherPay API listening');
});

const guaranteeWorker = env.RUN_GUARANTEE_WORKER
  ? startGuaranteeWorker({ prisma, chain: bondedChain, feesEnabled: env.FEES_ENABLED, logger })
  : undefined;

const skillWorker = env.RUN_SKILL_WORKER
  ? startSkillWorker({ prisma, engine: skillEngine, logger })
  : undefined;

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  const force = setTimeout(() => process.exit(1), 15_000);
  force.unref();
  server.close();
  await worker?.stop();
  await guaranteeWorker?.stop();
  await skillWorker?.stop();
  await registry.flush();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
