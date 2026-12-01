import { checkoutJson, checkoutToken, forgetCheckout } from './checkout-client';

type State = 'available' | 'reserved' | 'checking' | 'sold';
type Shop = {
  checkout: boolean;
  donations: boolean;
  test: boolean;
  items?: Record<string, State>;
  error?: string;
};

const labels = { available: 'Available', reserved: 'Reserved', sold: 'Sold' };
const cards = document.querySelectorAll<HTMLElement>('[data-shop-artwork]');
const piece = document.querySelector<HTMLElement>('[data-checkout-piece]');
const donation = document.querySelector<HTMLElement>('[data-money-donation]');

const artwork = piece?.dataset.checkoutPiece ?? '';
const fallback = piece?.querySelector<HTMLElement>('[data-default-artwork-action]');
const action = piece?.querySelector<HTMLElement>('[data-checkout-action]');
const buy = action?.querySelector<HTMLButtonElement>('button');
const buyLabel = buy?.querySelector<HTMLElement>('[data-checkout-label]');
const message = action?.querySelector<HTMLElement>('[data-checkout-message]');
const badge = piece?.querySelector<HTMLElement>('[data-artwork-badge]');
const price = piece?.querySelector<HTMLElement>('.artwork__price');
let currentShop: Shop | undefined;

function detailStatus(state: keyof typeof labels) {
  if (badge) {
    badge.textContent = labels[state];
    badge.classList.remove('badge--available', 'badge--reserved', 'badge--sold');
    badge.classList.add('badge--' + state);
  }
  if (price) {
    price.classList.remove('artwork__price--available', 'artwork__price--reserved', 'artwork__price--sold');
    price.classList.add('artwork__price--' + state);
  }
}

function updateShop(shop: Shop) {
  currentShop = shop;
  for (const card of cards) {
    const base = card.dataset.baseStatus as keyof typeof labels;
    const live = shop.items?.[card.dataset.shopArtwork ?? ''];
    const status = live === 'sold' ? 'sold' : base === 'available' && live ? 'reserved' : base;
    card.dataset.status = status;
    if (card.closest('[data-available-cards]')) card.hidden = status !== 'available';
    const label = card.querySelector<HTMLElement>('[data-shop-card-status]');
    if (label) {
      label.textContent = labels[status];
      label.classList.remove('card__status--available', 'card__status--reserved', 'card__status--sold');
      label.classList.add('card__status--' + status);
    }
  }
  document.dispatchEvent(new Event('shop:inventory'));

  if (donation) {
    const link = donation.querySelector<HTMLAnchorElement>('[data-donation-link]');
    if (link) {
      link.href = '/api/donate';
      link.textContent = shop.test ? 'Open test donation' : 'Give through Stripe';
    }
    donation.hidden = !shop.donations;
  }
  if (!piece || !fallback || !action || !buy || !buyLabel || !message) return;

  const live = shop.items?.[artwork];
  const base = piece.dataset.listingStatus as keyof typeof labels;
  const eligible = piece.dataset.checkoutEligible === 'true';
  detailStatus(live === 'sold' ? 'sold' : base === 'available' && live ? 'reserved' : base);
  const show = live === 'sold' || (base === 'available' && eligible && (shop.checkout || Boolean(live)));
  fallback.hidden = show;
  action.hidden = !show;

  if (live === 'sold') {
    forgetCheckout(artwork);
    buy.hidden = true;
    message.textContent = 'This piece has been sold.';
  } else if (shop.error) {
    buy.hidden = true;
    message.textContent = 'Online checkout is temporarily unavailable. Please try again later.';
  } else if (!shop.checkout) {
    buy.hidden = true;
    message.textContent = 'This piece is temporarily reserved. Please check back soon.';
  } else if (live === 'reserved' && !checkoutToken(artwork)) {
    buy.hidden = true;
    message.textContent = 'Someone is checking out with this piece. Please check back soon.';
  } else {
    buy.hidden = false;
    buyLabel.textContent = live === 'checking' ? 'Check availability' : live === 'reserved' ? 'Resume checkout' :
      shop.test ? 'Open test checkout' : 'Buy this piece';
    message.textContent = shop.test ? 'Test mode. Use a Stripe test card.' : 'Dallas pickup. John will email you to arrange a time.';
  }
}

async function refresh() {
  try {
    const shop = await checkoutJson('/api/shop') as Shop;
    if (typeof shop.checkout === 'boolean') updateShop(shop);
  } catch {
    // The static site and email inquiries also work without Pages Functions.
  }
}

buy?.addEventListener('click', async () => {
  if (!currentShop?.checkout || !message) return;
  const token = checkoutToken(artwork, true);
  if (!token) return;
  buy.disabled = true;
  message.textContent = 'Opening Stripe Checkout…';
  try {
    const result = await checkoutJson('/api/checkout', { artwork, token });
    if (result.state === 'open' && typeof result.url === 'string' &&
        result.url.startsWith('https://checkout.stripe.com/')) {
      location.assign(result.url);
      return;
    }
    if (result.state === 'paid' || result.state === 'held' || result.state === 'unavailable') {
      forgetCheckout(artwork);
      await refresh();
      if (result.state === 'unavailable') {
        buy.hidden = true;
        message.textContent = 'Online checkout is unavailable for this piece. Refresh for the latest listing.';
      }
    } else {
      message.textContent = result.state === 'pending'
        ? 'We’re checking availability. Please try again in a moment.'
        : 'Checkout is temporarily unavailable. Please try again in a moment.';
    }
  } catch {
    message.textContent = 'We couldn’t open checkout. Please try again.';
  } finally {
    buy.disabled = false;
  }
});

if (cards.length || piece || donation) {
  void refresh();
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void refresh();
  });
}
