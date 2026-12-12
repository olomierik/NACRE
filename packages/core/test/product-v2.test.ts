import { describe, expect, it } from 'vitest';
import {
  alertRequest,
  alertText,
  erc8004Registration,
  normalizeX402Manifest,
  parseAlertTarget,
  x402ManifestUrl,
} from '../src/index.js';

describe('alert channels', () => {
  it('accepts real-looking targets and redacts the label', () => {
    const slack = parseAlertTarget('slack', {
      url: 'https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXXXXXXXXXXXXXX',
    });
    expect(slack).toMatchObject({ label: 'Slack webhook …XXXX' });
    const tg = parseAlertTarget('telegram', {
      token: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw',
      chatId: '-1001234567',
    });
    expect(tg).toMatchObject({
      target: { chatId: '-1001234567' },
      label: 'Telegram chat -1001234567',
    });
  });

  it('refuses anything that is not the provider’s own webhook host', () => {
    expect(parseAlertTarget('slack', { url: 'https://evil.test/services/T/B/x' })).toHaveProperty(
      'error',
    );
    expect(
      parseAlertTarget('discord', { url: 'http://discord.com/api/webhooks/1/x' }),
    ).toHaveProperty('error');
    expect(parseAlertTarget('telegram', { token: 'nope', chatId: '1' })).toHaveProperty('error');
  });

  it('builds the provider request with a short human message', () => {
    const text = alertText(
      'approval.requested',
      { amountUsd: '12.50', merchant: 'api.example.com' },
      'https://ericacfo.com/projects/p1/approvals',
    );
    expect(text).toContain('https://ericacfo.com/projects/p1/approvals');
    const tg = alertRequest('telegram', { token: '1:abc', chatId: '42' }, text);
    expect(tg.url).toBe('https://api.telegram.org/bot1:abc/sendMessage');
    expect(JSON.parse(tg.body)).toMatchObject({ chat_id: '42', text });
    const discord = alertRequest(
      'discord',
      { url: 'https://discord.com/api/webhooks/1/x' },
      'x'.repeat(5000),
    );
    expect((JSON.parse(discord.body) as { content: string }).content).toHaveLength(1900);
    expect(() => alertRequest('slack', { token: '1:abc', chatId: '42' }, 'x')).toThrow();
  });
});

describe('x402 marketplace listings', () => {
  it('forces https and the well-known path', () => {
    expect(x402ManifestUrl('api.example.com/anything?x=1')).toBe(
      'https://api.example.com/.well-known/x402',
    );
    expect(x402ManifestUrl('http://api.example.com')).toBeNull();
    expect(x402ManifestUrl('https://user:pw@api.example.com')).toBeNull();
  });

  it('keeps only payable USDC endpoints on the seller’s own origin', () => {
    const m = normalizeX402Manifest('https://api.example.com/.well-known/x402', {
      x402Version: 2,
      name: 'Example',
      endpoints: [
        {
          path: '/v1/weather',
          method: 'GET',
          accepts: [
            {
              scheme: 'exact',
              network: 'eip155:8453',
              asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
              amount: '2500',
              payTo: '0x83729882916358BA0136999eD05F64F63E7CE0bb',
            },
          ],
        },
        // Protocol-relative path would point at another host: dropped.
        { path: '//evil.test/x', method: 'GET', accepts: [] },
        // Testnet only: dropped.
        {
          path: '/v1/test',
          method: 'GET',
          accepts: [
            {
              scheme: 'exact',
              network: 'eip155:84532',
              asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
              amount: '1',
              payTo: '0x83729882916358BA0136999eD05F64F63E7CE0bb',
            },
          ],
        },
      ],
    });
    expect(m?.name).toBe('Example');
    expect(m?.live).toBe(true);
    expect(m?.endpoints.map((e) => [e.url, e.prices[0]?.usd])).toEqual([
      ['https://api.example.com/v1/weather', '0.0025'],
    ]);
    expect(normalizeX402Manifest('https://a.test/.well-known/x402', { nope: true })).toBeNull();
  });
});

describe('ERC-8004 registration file', () => {
  it('lists the web and MCP services and the on-chain registration', () => {
    const r = erc8004Registration({
      name: 'Trader',
      description: null,
      profileUrl: 'https://ericacfo.com/agents/trader',
      mcpUrl: 'https://api.ericacfo.com/mcp',
      image: 'https://ericacfo.com/icon.svg',
      identity: {
        chainId: 8453,
        agentId: '7',
        registry: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
        txHash: `0x${'ab'.repeat(32)}`,
      },
    });
    expect(r.type).toBe('https://eips.ethereum.org/EIPS/eip-8004#registration-v1');
    expect(r.services.map((s) => s.name)).toEqual(['web', 'MCP']);
    expect(r.registrations).toEqual([
      { agentId: 7, agentRegistry: 'eip155:8453:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432' },
    ]);
  });
});
