const LIVE_ORIGIN = 'https://steponeart24.com';
const LIVE_HOSTS = new Set(['steponeart24.com', 'www.steponeart24.com', 'steponeart-pages.pages.dev']);

function configuredOrigin(value) {
  try {
    const url = new URL(value);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.origin === value && (url.protocol === 'https:' || (loopback && url.protocol === 'http:'))) return url;
  } catch {
    // Missing and placeholder values keep payments off.
  }
  return null;
}

export function shopConfig(env, request) {
  const mode = env.STRIPE_MODE;
  const origin = configuredOrigin(env.CHECKOUT_ORIGIN);
  const live = mode === 'live';
  const modeAllowed = origin && (live ? origin.origin === LIVE_ORIGIN : mode === 'test' && !LIVE_HOSTS.has(origin.hostname));
  const onOrigin = Boolean(modeAllowed && new URL(request.url).origin === origin.origin);
  const key = env.STRIPE_SECRET_KEY ?? '';
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET ?? '';
  const stripeReady = onOrigin && new RegExp('^(sk|rk)_' + mode + '_[A-Za-z0-9]+$').test(key) &&
    /^whsec_[A-Za-z0-9]+$/.test(webhookSecret) && Boolean(env.INVENTORY);

  const branch = env.CMS_SYNC_BRANCH;
  const cms = env.CMS_GITHUB_TOKEN && branch && (live ? branch === 'main' : branch !== 'main')
    ? { token: env.CMS_GITHUB_TOKEN, branch }
    : null;
  let donationUrl = null;
  if (onOrigin && env.DONATIONS_ENABLED === 'true') {
    try {
      const url = new URL(env.STRIPE_DONATION_LINK);
      const isTestLink = url.pathname.startsWith('/test_');
      if (url.origin === 'https://buy.stripe.com' && !url.username && !url.password &&
          /^\/[A-Za-z0-9_]+$/.test(url.pathname) && !url.search && !url.hash && isTestLink !== live) {
        donationUrl = url.href;
      }
    } catch {
      // An invalid link never becomes a redirect target.
    }
  }

  return {
    mode,
    live,
    onOrigin,
    origin: origin?.origin,
    imageOrigin: origin?.protocol === 'https:' ? origin.origin : LIVE_ORIGIN,
    key,
    webhookSecret,
    stripeReady,
    checkoutEnabled: stripeReady && env.CHECKOUT_ENABLED === 'true',
    cms,
    donationUrl,
  };
}
