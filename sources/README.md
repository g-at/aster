# Movie sources

Add only films you have the right to show: your own, public domain, Creative
Commons, or ones a service has licensed to you.

1. Create `sources/my-source.js` that exports `name` and `async search(query)`.
2. `search` returns a list of `{ title, year, image, embed }` for a player page,
   or `{ title, year, image, video }` for a direct MP4 or WebM file. Links must
   start with `https://`.
3. Add it to the list in `sources/index.js` and restart the server.

Keep API keys in environment variables, never in the file.
