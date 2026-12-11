import type { Logger as CoreLogger } from '@aetherpay/core';
import { pino, type Logger } from 'pino';

export type { Logger };

export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { service: 'aetherpay-api' },
    // Never log credentials, even by accident.
    redact: {
      paths: [
        'req.headers.authorization',
        'headers.authorization',
        '*.apiKey',
        '*.secret',
        '*.privateKey',
        '*.signature',
      ],
      censor: '[redacted]',
    },
  });
}

/** Adapts pino to the small Logger interface the AetherPay packages use. */
export function coreLogger(log: Logger): CoreLogger {
  return {
    debug: (msg, data) => {
      log.debug(data ?? {}, msg);
    },
    info: (msg, data) => {
      log.info(data ?? {}, msg);
    },
    warn: (msg, data) => {
      log.warn(data ?? {}, msg);
    },
    error: (msg, data) => {
      log.error(data ?? {}, msg);
    },
  };
}
