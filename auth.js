const fs = require('fs');
const { safeStorage } = require('electron');
const { clientId } = require('./config.json');

const OAUTH = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const MC = 'https://api.minecraftservices.com';
const reason = (data) => (data.error_description || data.error || 'unknown error').split('\n')[0];
let cache = null;
let pending = null;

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

async function signIn(file, showCode) {
  if (!clientId) throw new Error('No Microsoft client ID in config.json.');
  const start = await call(`${OAUTH}/devicecode`,
    { client_id: clientId, scope: 'XboxLive.signin offline_access' }, { form: true });
  if (!start.ok) throw new Error(`Microsoft sign-in could not start: ${reason(start.data)}`);
  showCode(start.data);
  let wait = start.data.interval || 5;
  const end = Date.now() + start.data.expires_in * 1000;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, wait * 1000));
    const poll = await call(`${OAUTH}/token`, { client_id: clientId, device_code: start.data.device_code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }, { form: true });
    if (poll.ok) { cache = null; return save(file, poll.data.refresh_token); }
    if (poll.data.error === 'slow_down') wait += 5;
    else if (poll.data.error !== 'authorization_pending') throw new Error(`Microsoft refused the sign-in: ${reason(poll.data)}`);
  }
  throw new Error('Sign-in was cancelled or timed out.');
}

async function login(file) {
  const ms = await call(`${OAUTH}/token`, { client_id: clientId, grant_type: 'refresh_token',
    refresh_token: safeStorage.decryptString(fs.readFileSync(file)) }, { form: true });
  if (!ms.ok) throw new Error('Your login expired. Sign out and sign in again.');
  save(file, ms.data.refresh_token);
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
  if (!mc.ok) throw new Error(mc.status === 403 ? 'This launcher is not yet approved by Minecraft (403).' : `Minecraft sign-in failed (${mc.status}).`);
  const token = mc.data.access_token;
  const profile = await call(`${MC}/minecraft/profile`, null, { token });
  if (!profile.ok) throw new Error(`Could not load Minecraft profile (${profile.status}).`);
  const account = { token, name: profile.data.name, uuid: profile.data.id,
    skin: profile.data.skins?.find((s) => s.state === 'ACTIVE')?.url.replace('http://', 'https://') };
  cache = { account, until: Date.now() + 60 * 60 * 1000 };
  return account;
}

async function session(file) {
  if (!fs.existsSync(file)) throw new Error('Sign in with Microsoft first.');
  if (cache && Date.now() < cache.until) return cache.account;
  if (!pending) pending = login(file).finally(() => { pending = null; });
  return pending;
}

module.exports = { signIn, session };