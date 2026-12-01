const tokenKey = (artwork: string) => 'stepone-checkout:' + artwork;

export function checkoutToken(artwork: string, create = false): string | null {
  try {
    const saved = sessionStorage.getItem(tokenKey(artwork));
    if (saved) return saved;
    if (!create) return null;
    const token = crypto.randomUUID();
    sessionStorage.setItem(tokenKey(artwork), token);
    return token;
  } catch {
    return create ? crypto.randomUUID() : null;
  }
}

export function forgetCheckout(artwork: string) {
  try {
    sessionStorage.removeItem(tokenKey(artwork));
  } catch {
    // Storage may be unavailable in some browser privacy modes.
  }
}

export async function checkoutJson(url: string, input?: Record<string, string>) {
  const response = await fetch(url, {
    cache: 'no-store',
    ...(input ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    } : {}),
  });
  return response.json();
}
