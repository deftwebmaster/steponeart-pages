const CONTENTS = 'https://api.github.com/repos/deftwebmaster/steponeart-pages/contents/src/content/artwork/';

export function soldFrontmatter(markdown) {
  const frontmatter = /^(---\r?\n)([\s\S]*?)(\r?\n---(?=\r?\n|$))/.exec(markdown);
  if (!frontmatter) throw new Error('Artwork file has no front matter');
  const [, opening, fields, closing] = frontmatter;
  const availability = [...fields.matchAll(/^availability:[^\S\r\n]*([^#\r\n]*?)([^\S\r\n]*(?:#[^\r\n]*)?)(?=\r?$)/gm)];
  if (availability.length > 1) throw new Error('Artwork file has multiple availability fields');
  const field = availability[0];
  const current = field?.[1].trim().replace(/^(['"])(.*)\1$/, '$2');
  if (current === 'Sold') return markdown;
  if (field && !['Available', 'Reserved'].includes(current)) throw new Error('Artwork availability is unrecognized');
  const updated = field
    ? fields.slice(0, field.index) + 'availability: Sold' + field[2] + fields.slice(field.index + field[0].length)
    : fields + (opening.endsWith('\r\n') ? '\r\n' : '\n') + 'availability: Sold';
  return opening + updated + closing + markdown.slice(frontmatter[0].length);
}

export async function syncCmsSold(cms, artwork, request = fetch) {
  const url = CONTENTS + encodeURIComponent(artwork) + '.md';
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: 'Bearer ' + cms.token,
    'Content-Type': 'application/json',
    'User-Agent': 'Step-One-Art-Checkout',
    'X-GitHub-Api-Version': '2026-03-10',
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const read = await request(url + '?ref=' + encodeURIComponent(cms.branch), {
      headers, signal: AbortSignal.timeout(5000), redirect: 'error',
    });
    if (!read.ok) throw new Error('CMS read failed (' + read.status + ')');
    const file = await read.json();
    if (file.type !== 'file' || file.encoding !== 'base64' || !file.sha) throw new Error('CMS response was not a file');
    const original = new TextDecoder().decode(Uint8Array.from(atob(file.content.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
    const updated = soldFrontmatter(original);
    if (updated === original) return;
    const bytes = new TextEncoder().encode(updated);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const write = await request(url, {
      method: 'PUT', headers, signal: AbortSignal.timeout(5000), redirect: 'error',
      body: JSON.stringify({
        message: 'Mark artwork sold: ' + artwork,
        content: btoa(binary), sha: file.sha, branch: cms.branch,
      }),
    });
    if (write.ok) return;
    if (write.status !== 409) throw new Error('CMS write failed (' + write.status + ')');
  }
  throw new Error('CMS file changed during payment sync');
}
