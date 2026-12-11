// The Famous Person Museum — real portraits from Wikipedia, freely licensed only
// No key needed. Looks up the person's Wikipedia page and uses its main photo ONLY when that photo
// lives on Wikimedia Commons (which means it is public domain or Creative Commons). Fair-use photos
// that only live on English Wikipedia are skipped. Credit and license come back with every photo.
// When in doubt, no photo: the tool shows the person's initials and a "See More Photos" button instead.

const { originOk, kvGet, kvSet } = require('./_shared');

const DAYS30 = 60 * 60 * 24 * 30;
const UA = { 'User-Agent': 'LearnWowFamousPersonMuseum/1.0 (https://nusparklearnwow.com; pmosenson@nusparkmarketing.com)', 'Api-User-Agent': 'LearnWowFamousPersonMuseum/1.0 (pmosenson@nusparkmarketing.com)' };
const FREE = /(public domain|^pd|cc0|cc[ -]by|cc[ -]by-sa|attribution|no restrictions)/i;
const NOT_FREE = /(fair use|non-free|all rights reserved|\bnc\b|\bnd\b|-nc|-nd)/i;
const strip = s => String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

async function getJSON(url) {
  let r = await fetch(url, { headers: UA });
  if (r.status === 429 || r.status >= 500) { await new Promise(ok => setTimeout(ok, 1000)); r = await fetch(url, { headers: UA }); }
  if (!r.ok) return null;
  return r.json();
}

module.exports = async (req, res) => {
  if (!originOk(req)) return res.status(403).json({ error: 'This tool only works on the Learn...Wow! website.' });
  const title = String((req.query && req.query.wiki) || (req.query && req.query.name) || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!title) return res.status(400).json({ error: 'No name' });

  const key = 'fpm:portrait:v1:' + title.toLowerCase();
  const saved = await kvGet(key);
  if (saved) return res.status(200).json(saved);

  try {
    const sum = await getJSON('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(title.replace(/ /g, '_')) + '?redirect=true');
    let out = { found: false };
    if (sum && sum.type !== 'disambiguation' && (sum.thumbnail || sum.originalimage)) {
      const img = sum.thumbnail || sum.originalimage;
      const src = String(img.source || '');
      // Only Commons photos (freely licensed). Local English Wikipedia files are often fair use, so skip them.
      if (/upload\.wikimedia\.org\/wikipedia\/commons\//.test(src)) {
        const file = decodeURIComponent((src.match(/\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/]+)/) || [])[1] || '');
        let license = '', artist = '', page = '';
        if (file) {
          const d = await getJSON('https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=extmetadata|url&titles=' + encodeURIComponent('File:' + file));
          const p = d && d.query && Object.values(d.query.pages || {})[0];
          const info = p && p.imageinfo && p.imageinfo[0];
          const meta = (info && info.extmetadata) || {};
          license = strip(meta.LicenseShortName && meta.LicenseShortName.value);
          artist = strip(meta.Artist && meta.Artist.value).slice(0, 80) || 'Unknown photographer';
          page = (info && info.descriptionurl) || ('https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(file));
        }
        if (license && FREE.test(license) && !NOT_FREE.test(license)) {
          // Ask for a bigger thumbnail than the summary gives
          const wide = (sum.originalimage && sum.originalimage.width) || 0;
          const big = wide >= 480 && /\/\d+px-/.test(src) ? src.replace(/\/(\d+)px-/, '/480px-') : src;
          out = { found: true, src: big, small: src, title: sum.title, artist, license, page, wiki: (sum.content_urls && sum.content_urls.desktop && sum.content_urls.desktop.page) || '' };
        }
      }
    }
    await kvSet(key, out, out.found ? DAYS30 : 60 * 60 * 24 * 3);
    return res.status(200).json(out);
  } catch (e) {
    return res.status(200).json({ found: false });
  }
};
