const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { safeStorage } = require('electron');
const { clientId } = require('./config.json');

const OAUTH = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const SCOPE = 'XboxLive.signin offline_access';
const LOGIN_TIMEOUT = 5 * 60 * 1000;
const MC = 'https://api.minecraftservices.com';
const reason = (data) => (data.error_description || data.error || 'unknown error').split('\n')[0];

async function call(url, body, { form, token } = {}) {
  const headers = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = form ? 'application/x-www-form-urlencoded' : 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { method: body ? 'POST' : 'GET', headers,
    body: body && (form ? new URLSearchParams(body) : JSON.stringify(body)) });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
}

function save(file, refresh) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows encryption is unavailable.');
  fs.writeFileSync(file, safeStorage.encryptString(refresh));
}

const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>Kitsu Launcher</title>
<body style="font:16px system-ui;background:#101014;color:#f5f5f7;text-align:center;padding-top:20vh">
<h1>${title}</h1><p>${text}</p></body>`;

const listen = (server, port, host) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, host, () => { server.off('error', reject); resolve(server.address().port); });
});

// "localhost" can resolve to 127.0.0.1 or ::1, so listen on both (never on the network).
async function loopback(handler) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const v4 = http.createServer(handler);
    const port = await listen(v4, 0, '127.0.0.1');
    const v6 = http.createServer(handler);
    try { await listen(v6, port, '::1'); }
    catch (error) {
      if (error.code === 'EADDRINUSE') { v4.close(); continue; }
      return { port, servers: [v4] }; // this PC has no IPv6
    }
    return { port, servers: [v4, v6] };
  }
  throw new Error('Could not open a local port for sign-in.');
}

// Opens Microsoft's sign-in page and waits for the browser to come back with an authorization code.
async function authorize(openBrowser, signal) {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(32).toString('base64url');
  let finish;
  const answer = new Promise((resolve) => { finish = resolve; });
  let done = false;
  const { port, servers } = await loopback((req, res) => {
    const reply = (status, title, text, then) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
        Connection: 'close' });
      res.end(page(title, text), then);
    };
    const url = new URL(req.url, 'http://localhost');
    // Anything without our random state is not the answer to this sign-in: ignore it and keep waiting.
    if (done || req.method !== 'GET' || req.headers.host !== `localhost:${port}` || url.pathname !== '/'
      || url.searchParams.get('state') !== state) return reply(404, 'Nothing here', 'You can close this tab.');
    done = true;
    const code = url.searchParams.get('code');
    const error = url.searchParams.get('error');
    const result = { code, error, description: url.searchParams.get('error_description') };
    reply(200, code && !error ? 'Almost done' : 'Sign-in not completed', 'Close this tab and return to Kitsu Launcher.',
      () => finish(result));
  });
  const redirectUri = `http://localhost:${port}`;
  const stop = AbortSignal.any([AbortSignal.timeout(LOGIN_TIMEOUT), ...(signal ? [signal] : [])]);
  let onStop;
  try {
    const stopped = new Promise((_, reject) => {
      onStop = () => reject(new Error(signal?.aborted ? 'Sign-in cancelled.' : 'Sign-in timed out. Please try again.'));
      stop.addEventListener('abort', onStop, { once: true });
    });
    await openBrowser(`${OAUTH}/authorize?${new URLSearchParams({ client_id: clientId, response_type: 'code',
      redirect_uri: redirectUri, response_mode: 'query', scope: SCOPE, state, code_challenge: challenge,
      code_challenge_method: 'S256', prompt: 'select_account' })}`);
    if (stop.aborted) onStop();
    const result = await Promise.race([answer, stopped]);
    if (result.error === 'access_denied') throw new Error('Sign-in cancelled.');
    if (result.error || !result.code) throw new Error(`Microsoft refused the sign-in: ${reason({ error: result.error, error_description: result.description })}`);
    return { code: result.code, verifier, redirectUri };
  } finally {
    stop.removeEventListener('abort', onStop);
    for (const server of servers) { server.close(); server.closeAllConnections(); }
  }
}

async function signIn(file, { openBrowser, signal }) {
  if (!clientId) throw new Error('No Microsoft client ID in config.json.');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows encryption is unavailable.');
  const { code, verifier, redirectUri } = await authorize(openBrowser, signal);
  // Public client: PKCE proves it is us, so there is no client secret.
  const res = await call(`${OAUTH}/token`, { client_id: clientId, grant_type: 'authorization_code', code,
    redirect_uri: redirectUri, code_verifier: verifier, scope: SCOPE }, { form: true });
  if (!res.ok) throw new Error(res.data.error === 'invalid_grant'
    ? 'The sign-in expired before it finished. Please try again.'
    : `Microsoft sign-in failed: ${reason(res.data)}`);
  if (!res.data.refresh_token) throw new Error('Microsoft did not return a login to save. Please try again.');
  save(file, res.data.refresh_token);
}

async function session(file) {
  if (!fs.existsSync(file)) throw new Error('Sign in with Microsoft first.');
  const ms = await call(`${OAUTH}/token`, { client_id: clientId, grant_type: 'refresh_token',
    refresh_token: safeStorage.decryptString(fs.readFileSync(file)) }, { form: true });
  if (!ms.ok) throw new Error(['invalid_grant', 'interaction_required'].includes(ms.data.error)
    ? 'Your login expired. Sign out and sign in again.'
    : 'Microsoft sign-in is unavailable right now. Please try again.');
  if (ms.data.refresh_token) save(file, ms.data.refresh_token);
  const xbl = await call('https://user.auth.xboxlive.com/user/authenticate', {
    Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${ms.data.access_token}` },
    RelyingParty: 'http://auth.xboxlive.com', TokenType: 'JWT' });
  if (!xbl.ok) throw new Error('Xbox Live sign-in failed.');
  const xsts = await call('https://xsts.auth.xboxlive.com/xsts/authorize', {
    Properties: { SandboxId: 'RETAIL', UserTokens: [xbl.data.Token] },
    RelyingParty: 'rp://api.minecraftservices.com/', TokenType: 'JWT' });
  if (!xsts.ok) throw new Error(`Xbox refused this account (code ${xsts.data.XErr}). Check its Xbox profile and age settings.`);
  const mc = await call(`${MC}/authentication/login_with_xbox`,
    { identityToken: `XBL3.0 x=${xsts.data.DisplayClaims.xui[0].uhs};${xsts.data.Token}` });
  if (!mc.ok) throw new Error(mc.status === 403 ? 'This launcher is not yet approved by Minecraft (403).' : 'Minecraft sign-in failed.');
  const token = mc.data.access_token;
  const profile = await call(`${MC}/minecraft/profile`, null, { token });
  if (!profile.ok) throw new Error('No Minecraft Java profile on this account.');
  return { token, name: profile.data.name, uuid: profile.data.id,
    skin: profile.data.skins?.find((s) => s.state === 'ACTIVE')?.url.replace('http://', 'https://') };
}

module.exports = { signIn, session };
