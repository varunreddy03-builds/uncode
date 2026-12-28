// Google (Gmail) OAuth 2.0 authorization-code flow. The runner exchanges the code and reads the
// verified Google profile; it never trusts identity data sent by the browser.

export type GoogleConfig = {
  clientId: string;
  clientSecret: string;
  publicUrl: string;
  redirectUri: string;
  authUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
};

export function googleConfig(env: NodeJS.ProcessEnv = process.env): GoogleConfig {
  const publicUrl = (env.UNCODE_PUBLIC_URL || `http://127.0.0.1:${Number(env.UNCODE_WEB_PORT) || 3000}`).replace(/\/+$/, '');
  return {
    clientId: env.GOOGLE_CLIENT_ID || '',
    clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    publicUrl,
    redirectUri: `${publicUrl}/api/account/google/callback`,
    authUrl: env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    userinfoUrl: env.GOOGLE_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo',
  };
}

export const googleConfigured = (cfg: GoogleConfig) => Boolean(cfg.clientId && cfg.clientSecret);

export function googleAuthUrl(cfg: GoogleConfig, state: string): string {
  const u = new URL(cfg.authUrl);
  u.searchParams.set('client_id', cfg.clientId);
  u.searchParams.set('redirect_uri', cfg.redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', 'openid email profile');
  u.searchParams.set('state', state);
  u.searchParams.set('prompt', 'select_account');
  return u.toString();
}

export type GoogleUser = { sub: string; email: string; name: string };

export async function googleUser(cfg: GoogleConfig, code: string): Promise<GoogleUser> {
  const timeout = AbortSignal.timeout(10_000);
  const res = await fetch(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: 'authorization_code',
    }),
    signal: timeout,
  });
  if (!res.ok) throw new Error(`Google token exchange failed (HTTP ${res.status})`);
  const tok: any = await res.json();
  if (typeof tok?.access_token !== 'string' || !tok.access_token) throw new Error('Google token response had no access_token');
  const ui = await fetch(cfg.userinfoUrl, {
    headers: { authorization: `Bearer ${tok.access_token}`, accept: 'application/json' },
    signal: timeout,
  });
  if (!ui.ok) throw new Error(`Google profile request failed (HTTP ${ui.status})`);
  const info: any = await ui.json();
  if (typeof info?.sub !== 'string' || !info.sub) throw new Error('Google profile had no account id');
  if (typeof info?.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(info.email)) throw new Error('Google account has no usable email address');
  if (info.email_verified !== true) throw new Error('Google account email is not verified');
  const email = info.email.toLowerCase();
  const name = typeof info.name === 'string' && info.name.trim() ? info.name.trim().slice(0, 80) : email.split('@')[0];
  return { sub: info.sub, email, name };
}
