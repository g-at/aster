// Every source listed here is searched from the Stream tab.
const SOURCES = [require('./internet-archive')];

const https = (value) => typeof value === 'string' && value.startsWith('https://');

// One source failing does not hide the others.
module.exports = async function searchSources(query) {
  const found = await Promise.all(
    SOURCES.map(async (source) => {
      try {
        const films = await source.search(query);
        return films
          .filter((film) => https(film.embed) || https(film.video))
          .map((film) => ({ ...film, source: source.name }));
      } catch (error) {
        console.error(`source ${source.name}:`, error.message);
        return [];
      }
    })
  );
  return found.flat();
};
