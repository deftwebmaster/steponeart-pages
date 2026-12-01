import type { APIRoute } from 'astro';
import { getImage } from 'astro:assets';
import { getArtworks } from '../lib/artwork';
import { checkoutAmount, checkoutSlug } from '../lib/purchase';
import { settings } from '../lib/settings';

// Only facts already shown on the published artwork pages. Functions load
// this asset through the local deployment's ASSETS binding.
export const GET: APIRoute = async () => {
  const entries = [];
  if (!settings.demoMode) {
    for (const { id, data } of await getArtworks()) {
      const amount = checkoutAmount(data.price);
      if (data.availability !== 'Available' || amount === null || data.title.length > 120 || !checkoutSlug(id)) continue;
      const photo = await getImage({ src: data.image, width: 1200, format: 'jpg', quality: 80 });
      entries.push([id, { title: data.title, amount, image: photo.src }]);
    }
  }
  return Response.json(Object.fromEntries(entries));
};
