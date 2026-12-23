// Example source: public-domain and Creative Commons films on the Internet Archive.
// Copy this file to make another one. See sources/README.md.
module.exports = {
  name: 'Internet Archive',
  async search(query) {
    const words = query.replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
    if (!words) return [];
    const url = new URL('https://archive.org/advancedsearch.php');
    url.searchParams.set('q', `title:(${words.toLowerCase()}) AND mediatype:movies AND licenseurl:(*publicdomain* OR *creativecommons*)`);
    for (const field of ['identifier', 'title', 'year']) url.searchParams.append('fl[]', field);
    url.searchParams.set('rows', '12');
    url.searchParams.set('output', 'json');
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`archive.org answered ${response.status}`);
    const data = await response.json();
    return data.response.docs.map((film) => ({
      title: String(film.title),
      year: String(film.year || ''),
      image: `https://archive.org/services/img/${encodeURIComponent(film.identifier)}`,
      embed: `https://archive.org/embed/${encodeURIComponent(film.identifier)}`,
    }));
  },
};
