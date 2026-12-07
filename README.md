# Plate

A simple calorie and macro tracker for iPhone, built as a web app you add to the home screen.

- Scan barcodes; products are looked up in [Open Food Facts](https://openfoodfacts.org)
- Search common foods, which works offline, or Open Food Facts
- Chick-fil-A's menu is built in (`restaurants.js`), from its published nutrition page
- Re-log recent and favorite foods in one tap, or copy yesterday's meal
- Quick add calories or macros, and create custom foods
- Daily calorie ring, protein/carb/fat bars and a 7-day chart
- Optional AI photo and "describe what you ate", using your own free Gemini API key

All data stays on the device (localStorage). Use **Settings › Back up** now and then.

## Install on iPhone

Open the site in Safari, tap **Share**, then **Add to Home Screen**.

## Develop

Plain HTML, CSS and JavaScript, with no build step. Serve the folder locally, for example with `python3 -m http.server`. After changing files, bump `CACHE` in `sw.js` so installed copies pick up the update.
