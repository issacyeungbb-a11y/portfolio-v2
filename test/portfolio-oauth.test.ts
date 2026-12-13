import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  PortfolioOAuthProvider,
  MCP_RESOURCE,
  OAUTH_ORIGIN,
  TRANSACTIONS_WRITE_SCOPE,
} from '../server/portfolioOAuthProvider.js';
import { buildOAuthApp } from '../server/portfolioOAuth.js';

function copyRecord(record: Record<string, any> = {}) {
  return Object.fromEntries(Object.entries(record).flatMap(([key, value]) => {
    if (value instanceof FieldValue && value.isEqual(FieldValue.delete())) return [];
    if (value instanceof FieldValue && value.isEqual(FieldValue.serverTimestamp())) {
      return [[key, Timestamp.now()]];
    }
    return [[key, value instanceof Timestamp ? value : structuredClone(value)]];
  }));
}

class MemoryFirestore {
  records = new Map<string, Record<string, any>>();
  private queue: Promise<unknown> = Promise.resolve();
  doc(path: string) {
    const snapshot = () => {
      const record = this.records.get(path);
      return {
        id: ref.id,
        ref,
        exists: Boolean(record),
        get: (key: string) => record?.[key],
        data: () => record && copyRecord(record),
      };
    };
    const ref = {
      path,
      id: path.split('/').at(-1)!,
      get: async () => snapshot(),
      create: async (value: Record<string, any>) => {
        assert.ok(!this.records.has(path), `document already exists: ${path}`);
        this.records.set(path, copyRecord(value));
      },
      update: async (value: Record<string, any>) => {
        assert.ok(this.records.has(path));
        this.records.set(path, copyRecord({ ...this.records.get(path), ...value }));
      },
    };
    return ref;
  }
  collection(name: string) {
    return {
      doc: (id: string) => this.doc(`${name}/${id}`),
      where: (field: string, _operator: string, value: unknown) => ({
        get: async () => ({
          docs: await Promise.all([...this.records.entries()]
            .filter(([path, data]) => path.startsWith(`${name}/`) && data[field] === value)
            .map(([path]) => this.doc(path).get())),
        }),
      }),
    };
  }
  runTransaction<T>(callback: (transaction: any) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      const writes: Array<() => unknown> = [];
      const result = await callback({
        get: async (ref: ReturnType<MemoryFirestore['doc']>) => {
          assert.equal(writes.length, 0, 'Firestore requires all reads before writes');
          return ref.get();
        },
        create: (ref: ReturnType<MemoryFirestore['doc']>, value: Record<string, any>) =>
          writes.push(() => ref.create(value)),
        update: (ref: ReturnType<MemoryFirestore['doc']>, value: Record<string, any>) =>
          writes.push(() => ref.update(value)),
        set: (ref: ReturnType<MemoryFirestore['doc']>, value: Record<string, any>) =>
          writes.push(() => this.records.set(ref.path, copyRecord(value))),
      });
      for (const write of writes) await write();
      return result;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}

const redirectUri = 'https://chatgpt.com/connector/oauth/test-callback';
const verifier = 'a'.repeat(64);
const challenge = createHash('sha256').update(verifier).digest('base64url');

function setup() {
  const db = new MemoryFirestore();
  let now = 1900000000;
  const provider = new PortfolioOAuthProvider(
    db as unknown as Firestore,
    Buffer.alloc(32, 42),
    () => now,
  );
  return {
    db,
    provider,
    advance: (seconds: number) => {
      now += seconds;
    },
  };
}

async function issue(
  provider: PortfolioOAuthProvider,
  scopes = ['portfolio:read', 'transactions:read'],
  allowWrite = false,
) {
  const client = await provider.clientsStore.registerClient({
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  });
  let consentUrl = '';
  await provider.authorize(
    client,
    {
      redirectUri,
      codeChallenge: challenge,
      scopes,
      resource: new URL(MCP_RESOURCE),
      state: 'test-state',
    },
    {
      redirect: (value: string) => {
        consentUrl = value;
      },
    } as any,
  );
  const pendingId = new URL(consentUrl).searchParams.get('request')!;
  const approvedUrl = await provider.approve(pendingId, 'portfolio-shared-access', true, allowWrite);
  assert.equal(new URL(approvedUrl).searchParams.get('state'), 'test-state');
  const code = new URL(approvedUrl).searchParams.get('code')!;
  const tokens = await provider.exchangeAuthorizationCode(
    client,
    code,
    undefined,
    redirectUri,
    new URL(MCP_RESOURCE),
  );
  return { client, tokens, code, pendingId };
}

test('OAuth codes are single use and bound to client, redirect, resource and expiration', async () => {
  const { provider, advance } = setup();
  const first = await issue(provider);
  await assert.rejects(
    provider.exchangeAuthorizationCode(
      first.client,
      first.code,
      undefined,
      redirectUri,
      new URL(MCP_RESOURCE),
    ),
  );
  await assert.rejects(provider.approve(first.pendingId, 'portfolio-shared-access', true));
  const auth = await provider.verifyAccessToken(first.tokens.access_token);
  assert.equal(auth.resource?.href, MCP_RESOURCE);
  advance(601);
  await assert.rejects(provider.verifyAccessToken(first.tokens.access_token));
  const refreshed = await provider.exchangeRefreshToken(first.client, first.tokens.refresh_token!);
  assert.ok(await provider.verifyAccessToken(refreshed.access_token));
  advance(30 * 86400);
  await assert.rejects(provider.exchangeRefreshToken(first.client, refreshed.refresh_token!));
});

test('refresh rotates, rejects expanded scopes, and revokes the family on replay', async () => {
  const { provider } = setup();
  const first = await issue(provider, ['portfolio:read']);
  await assert.rejects(
    provider.exchangeRefreshToken(first.client, first.tokens.refresh_token!, ['transactions:read']),
  );
  await assert.rejects(
    provider.exchangeRefreshToken(
      first.client,
      first.tokens.refresh_token!,
      undefined,
      new URL('https://example.com/mcp'),
    ),
  );
  const next = await provider.exchangeRefreshToken(first.client, first.tokens.refresh_token!);
  assert.notEqual(next.refresh_token, first.tokens.refresh_token);
  await assert.rejects(provider.exchangeRefreshToken(first.client, first.tokens.refresh_token!));
  await assert.rejects(provider.verifyAccessToken(next.access_token));
  await assert.rejects(provider.verifyAccessToken(first.tokens.access_token));
});

test('concurrent refresh cannot create two usable token families', async () => {
  const { provider } = setup();
  const first = await issue(provider);
  const results = await Promise.allSettled([
    provider.exchangeRefreshToken(first.client, first.tokens.refresh_token!),
    provider.exchangeRefreshToken(first.client, first.tokens.refresh_token!),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  for (const result of results)
    if (result.status === 'fulfilled')
      await assert.rejects(provider.verifyAccessToken(result.value.access_token));
});

test('client secrets are encrypted, tokens are hashed, and another client cannot revoke a grant', async () => {
  const { db, provider } = setup();
  const confidential = await provider.clientsStore.registerClient({
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'client_secret_post',
    client_secret: 'confidential-client-secret',
  });
  assert.equal(
    (await provider.clientsStore.getClient(confidential.client_id))?.client_secret,
    'confidential-client-secret',
  );
  const first = await issue(provider);
  assert.ok(!JSON.stringify([...db.records]).includes('confidential-client-secret'));
  assert.ok(!JSON.stringify([...db.records]).includes(first.tokens.access_token));
  assert.ok(!JSON.stringify([...db.records]).includes(first.tokens.refresh_token!));
  await provider.revokeToken(confidential, { token: first.tokens.access_token });
  assert.ok(await provider.verifyAccessToken(first.tokens.access_token));
  await provider.revokeToken(first.client, { token: first.tokens.refresh_token! });
  await assert.rejects(provider.verifyAccessToken(first.tokens.access_token));
});

test('registration rejects arbitrary redirects and rate limits are shared across instances', async () => {
  const { db, provider } = setup();
  for (const uri of [
    'https://evil.example/redirect',
    'https://chatgpt.com.evil.example/connector/oauth/a',
    'https://chatgpt.com/connector/oauth/a?next=evil',
    'http://chatgpt.com/connector/oauth/a',
  ]) {
    await assert.rejects(
      provider.clientsStore.registerClient({
        redirect_uris: [uri],
        token_endpoint_auth_method: 'none',
      }),
    );
  }
  const second = new PortfolioOAuthProvider(
    db as unknown as Firestore,
    Buffer.alloc(32, 42),
    () => 1900000000,
  );
  const allowed = await Promise.all(
    Array.from({ length: 25 }, (_, index) =>
      (index % 2 ? provider : second).allowRequest('test', 'private-ip', 10),
    ),
  );
  assert.equal(allowed.filter(Boolean).length, 10);
  assert.ok(!JSON.stringify([...db.records]).includes('private-ip'));
});

test('HTTP discovery, PKCE, bearer scopes, tools and safe audit logs work together', async (t) => {
  const { provider } = setup();
  const logs: string[] = [];
  const originalInfo = console.info;
  console.info = (...args) => logs.push(args.join(' '));
  t.after(() => {
    console.info = originalInfo;
  });
  let transactionReads = 0;
  const app = buildOAuthApp(
    {
      readHoldings: async () => [
        { symbol: 'PENG', quantity: 3 },
        { symbol: 'BTC', accountSource: 'Crypto', averageCost: 0, unrealizedPnl: 100 },
      ],
      readTransactions: async (query) => {
        transactionReads += 1;
        return {
          ...query,
          transactionCount: 2,
          summary: {
            totalTransactions: 2,
            buyTransactions: 2,
            sellTransactions: 0,
            uniqueAssets: 1,
          },
          assetsTraded: ['PENG'],
          transactions: [
            { date: '2026-11-01', transactionType: 'buy', symbol: 'PENG', quantity: 1, price: 10 },
            { date: '2026-11-02', transactionType: 'buy', symbol: 'PENG', quantity: 2, price: 11 },
          ] as any,
        };
      },
    },
    provider,
  );
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const local = `http://127.0.0.1:${address.port}`;
  const metadata = await fetch(`${local}/.well-known/oauth-authorization-server`).then((response) =>
    response.json(),
  );
  assert.equal(metadata.issuer, `${OAUTH_ORIGIN}/`);
  assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
  const denied = await fetch(`${local}/api/mcp`, { method: 'POST' });
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get('www-authenticate')!, /oauth-protected-resource/);

  const registered = await fetch(`${local}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  }).then((response) => response.json());
  const authorizeUrl = new URL('/authorize', local);
  authorizeUrl.search = new URLSearchParams({
    response_type: 'code',
    client_id: registered.client_id,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'private-state-do-not-log',
    resource: MCP_RESOURCE,
    scope: 'portfolio:read transactions:read',
  }).toString();
  const authorize = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(authorize.status, 302);
  const pendingId = new URL(authorize.headers.get('location')!).searchParams.get('request')!;
  const callback = new URL(await provider.approve(pendingId, 'portfolio-shared-access', true));
  const code = callback.searchParams.get('code')!;
  const tokenBody = {
    grant_type: 'authorization_code',
    client_id: registered.client_id,
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    resource: MCP_RESOURCE,
  };
  const wrongPkce = await fetch(`${local}/token`, {
    method: 'POST',
    body: new URLSearchParams({ ...tokenBody, code_verifier: 'b'.repeat(64) }),
  });
  assert.equal(wrongPkce.status, 400);
  const wrongRedirect = await fetch(`${local}/token`, {
    method: 'POST',
    body: new URLSearchParams({
      ...tokenBody,
      redirect_uri: 'https://chatgpt.com/connector/oauth/other',
    }),
  });
  assert.equal(wrongRedirect.status, 400);
  const wrongResource = await fetch(`${local}/token`, {
    method: 'POST',
    body: new URLSearchParams({ ...tokenBody, resource: 'https://example.com' }),
  });
  assert.equal(wrongResource.status, 400);
  const tokenResponse = await fetch(`${local}/token`, {
    method: 'POST',
    body: new URLSearchParams(tokenBody),
  });
  assert.equal(tokenResponse.status, 200);
  const tokens = await tokenResponse.json();
  const client = new Client({ name: 'oauth-integration-test', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${local}/api/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } },
    }),
  );
  t.after(() => client.close());
  assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name).sort(), [
    'commit_transaction_write',
    'get_holdings',
    'get_transactions',
    'prepare_transaction_write',
  ]);
  const holdings = await client.callTool({ name: 'get_holdings', arguments: { symbol: 'peng' } });
  assert.equal((holdings.structuredContent?.assets as any[])[0].quantity, 3);
  const crypto = await client.callTool({ name: 'get_holdings', arguments: { symbol: 'BTC' } });
  assert.equal((crypto.structuredContent?.assets as any[])[0].unrealizedPnl, null);
  const trades = await client.callTool({
    name: 'get_transactions',
    arguments: { days: 365, symbol: 'PENG', limit: 1 },
  });
  assert.equal(trades.structuredContent?.transactionCount, 2);
  assert.equal(trades.structuredContent?.returnedCount, 1);
  assert.equal(trades.structuredContent?.hasMore, true);
  const invalidDays = await client.callTool({ name: 'get_transactions', arguments: { days: 366 } });
  assert.equal(invalidDays.isError, true);
  assert.equal(transactionReads, 1);
  const write = await client.callTool({ name: 'update_holding', arguments: {} });
  assert.equal(write.isError, true);
  const deniedWrite = await client.callTool({
    name: 'prepare_transaction_write',
    arguments: { input: { action: 'update_note', transactionId: 'example', note: 'test' } },
  });
  assert.equal(deniedWrite.isError, true);
  assert.match(JSON.stringify(deniedWrite._meta), /transactions:write/);
  const limited = await issue(provider, ['portfolio:read']);
  const limitedClient = new Client({ name: 'limited-integration-test', version: '1' });
  await limitedClient.connect(
    new StreamableHTTPClientTransport(new URL(`${local}/api/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${limited.tokens.access_token}` } },
    }),
  );
  t.after(() => limitedClient.close());
  const insufficient = await limitedClient.callTool({ name: 'get_transactions', arguments: {} });
  assert.equal(insufficient.isError, true);
  assert.equal(transactionReads, 1);
  assert.ok(
    logs.every(
      (line) =>
        ![tokens.access_token, tokens.refresh_token, code, 'private-state-do-not-log'].some(
          (secret) => line.includes(secret),
        ),
    ),
  );
  assert.ok(logs.some((line) => line.includes('"outcome":"success"')));
});

test('Claude can connect through its exact callback, with or without the resource parameter', async () => {
  const { provider } = setup();
  const claudeCallback = 'https://claude.ai/api/mcp/auth_callback';
  for (const uri of [
    'https://claude.ai/api/mcp/auth_callback?next=evil',
    'https://claude.ai/api/mcp/auth_callback#evil',
    'https://claude.ai/api/mcp/auth_callback/extra',
    'http://claude.ai/api/mcp/auth_callback',
    'https://claude.ai.evil.example/api/mcp/auth_callback',
    'https://evil.claude.ai/api/mcp/auth_callback',
    'http://localhost:3118/callback',
  ]) {
    await assert.rejects(
      provider.clientsStore.registerClient({
        redirect_uris: [uri],
        token_endpoint_auth_method: 'none',
      }),
    );
  }
  const bothDomains = await provider.clientsStore.registerClient({
    redirect_uris: [claudeCallback, 'https://claude.com/api/mcp/auth_callback'],
    token_endpoint_auth_method: 'none',
  });
  assert.ok(bothDomains.client_id);
  const client = await provider.clientsStore.registerClient({
    redirect_uris: [claudeCallback],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  });
  const authorize = async (resource?: URL) => {
    let consentUrl = '';
    await provider.authorize(
      client,
      {
        redirectUri: claudeCallback,
        codeChallenge: challenge,
        scopes: ['portfolio:read', 'transactions:read'],
        ...(resource ? { resource } : {}),
        state: 'claude-state',
      },
      { redirect: (value: string) => (consentUrl = value) } as any,
    );
    return new URL(consentUrl).searchParams.get('request')!;
  };
  await assert.rejects(authorize(new URL('https://example.com/mcp')));
  const pendingId = await authorize();
  assert.equal((await provider.getPending(pendingId)).service, 'Claude');
  const approved = new URL(await provider.approve(pendingId, 'portfolio-shared-access', true));
  assert.equal(approved.origin + approved.pathname, claudeCallback);
  assert.equal(approved.searchParams.get('state'), 'claude-state');
  const code = approved.searchParams.get('code')!;
  await assert.rejects(
    provider.exchangeAuthorizationCode(
      client,
      code,
      undefined,
      claudeCallback,
      new URL('https://example.com/mcp'),
    ),
  );
  const tokens = await provider.exchangeAuthorizationCode(client, code, undefined, claudeCallback);
  const auth = await provider.verifyAccessToken(tokens.access_token);
  assert.equal(auth.resource?.href, MCP_RESOURCE);
  const refreshed = await provider.exchangeRefreshToken(client, tokens.refresh_token!);
  assert.ok(await provider.verifyAccessToken(refreshed.access_token));
  const connections = await provider.listConnections('portfolio-shared-access');
  assert.deepEqual(
    connections.map((connection) => connection.service),
    ['Claude'],
  );
});

test('transaction write scope always requires a separate opt-in', async () => {
  const { provider } = setup();
  const defaults = await issue(provider, []);
  assert.equal(defaults.tokens.scope, 'portfolio:read transactions:read');
  const optionalWriter = await issue(provider, [], true);
  assert.equal(optionalWriter.tokens.scope, 'portfolio:read transactions:read transactions:write');
  const explicitlyReadOnly = await issue(provider, ['transactions:read'], true);
  assert.equal(explicitlyReadOnly.tokens.scope, 'transactions:read');

  const requested = ['transactions:read', TRANSACTIONS_WRITE_SCOPE];
  const readOnly = await issue(provider, requested);
  assert.equal(readOnly.tokens.scope, 'transactions:read');
  const writer = await issue(provider, requested, true);
  assert.equal(writer.tokens.scope, requested.join(' '));
});

test('MCP prepares, records and edits transactions with one atomic commit and replay protection', async (t) => {
  const { db, provider } = setup();
  const asset = 'portfolio/app/assets/aapl';
  const cash = 'portfolio/app/assets/futu-usd';
  const trades = 'portfolio/app/assetTransactions';
  db.records.set(asset, {
    name: 'Apple', symbol: 'AAPL', assetType: 'stock', accountSource: 'Futu',
    currency: 'USD', quantity: 10, averageCost: 100, currentPrice: 125,
  });
  db.records.set(cash, { assetType: 'cash', accountSource: 'Futu', currency: 'USD', currentPrice: 1000 });

  const app = buildOAuthApp({ readHoldings: async () => [] }, provider);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = new URL(`http://127.0.0.1:${address.port}/api/mcp`);
  const getWriter = async () => {
    const authorization = await issue(provider, ['transactions:read', TRANSACTIONS_WRITE_SCOPE], true);
    const client = new Client({ name: 'portfolio-write-test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${authorization.tokens.access_token}` } },
    }));
    t.after(() => client.close());
    return { client, authorization };
  };
  const { client, authorization } = await getWriter();
  const other = (await getWriter()).client;
  const prepare = (input: Record<string, unknown>) => client.callTool({
    name: 'prepare_transaction_write', arguments: { input },
  });
  const commit = (draftId: unknown, actor = client) => actor.callTool({
    name: 'commit_transaction_write', arguments: { draftId },
  });
  const trade = {
    action: 'create_trade', symbol: 'AAPL', accountSource: 'Futu',
    transactionType: 'buy', date: '2026-11-01', currency: 'USD', quantity: 2, price: 120, fees: 1,
  };

  assert.equal((await prepare({ ...trade, date: '2026-02-31' })).isError, true);
  assert.equal((await prepare({ ...trade, transactionType: 'sell', quantity: 50 })).isError, true);
  const staleTrade = (await prepare(trade)).structuredContent!;
  assert.equal(db.records.get(asset)?.quantity, 10);
  assert.equal(db.records.get(cash)?.currentPrice, 1000);
  db.records.get(cash)!.currentPrice = 1010;
  assert.equal((await commit(staleTrade.draftId)).isError, true);

  const proposal = (await prepare(trade)).structuredContent!;
  assert.equal((proposal.preview as any).cashDelta, -241);
  assert.equal((proposal.preview as any).quantityAfter, 12);
  assert.equal((await commit(proposal.draftId, other)).isError, true);

  const [first, second] = await Promise.all([commit(proposal.draftId), commit(proposal.draftId)]);
  assert.ok(!first.isError, JSON.stringify(first.content));
  assert.ok(!second.isError, JSON.stringify(second.content));
  assert.equal(first.structuredContent?.transactionId, second.structuredContent?.transactionId);
  assert.deepEqual(new Set([
    first.structuredContent?.alreadySaved, second.structuredContent?.alreadySaved,
  ]), new Set([true, false]));
  const id = first.structuredContent!.transactionId;
  const savedPath = `${trades}/${id}`;
  assert.equal(db.records.get(asset)?.quantity, 12);
  assert.equal(db.records.get(asset)?.averageCost, 1241 / 12);
  assert.equal(db.records.get(cash)?.currentPrice, 769);
  assert.equal(db.records.get(savedPath)?.recordType, 'trade');
  assert.equal([...db.records.keys()].filter((path) => path.startsWith(`${trades}/`)).length, 2);

  const staleNote = (await prepare({ action: 'update_note', transactionId: id, note: 'First edit' })).structuredContent!;
  db.records.get(savedPath)!.note = 'Edited in the website';
  assert.equal((await commit(staleNote.draftId)).isError, true);
  const note = (await prepare({ action: 'update_note', transactionId: id, note: 'Statement checked' })).structuredContent!;
  assert.equal((note.preview as any).previousNote, 'Edited in the website');
  const beforeNote = { ...db.records.get(savedPath) };
  assert.equal((await commit(note.draftId)).structuredContent?.transactionId, id);
  const { updatedAt, ...afterNote } = db.records.get(savedPath)!;
  const { updatedAt: previousUpdatedAt, ...beforeFields } = beforeNote;
  assert.deepEqual(afterNote, { ...beforeFields, note: 'Statement checked' });
  assert.equal(db.records.get(cash)?.currentPrice, 769);

  const abandoned = (await prepare({ action: 'update_note', transactionId: id, note: 'Revoked' })).structuredContent!;
  await provider.revokeToken(authorization.client, { token: authorization.tokens.access_token });
  await assert.rejects(() => commit(abandoned.draftId), /invalid_token/);
  assert.equal(db.records.get(savedPath)?.note, 'Statement checked');
});
