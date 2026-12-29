# Website

ChattyPop's product page: a section per group of features, with screenshots of the app. Static files, no build step and no dependencies.

View it: `python3 -m http.server --directory website` (modules need a server, not a `file:` URL).

## Add a feature
Add one entry to a section's `features` in `content/features.js`. It is listed as text.

To show it, save `shots/<id>.webp` and set `shot` to what the picture shows. Take it at double resolution, in the Night theme, in the proportions of `SHOT_RATIO` in `site.js`, and only of made-up people and messages. `wide: true` makes it nearly twice as wide.

## Add a rule example
Add an entry to `recipes` on the Automate section's `lead` in `content/features.js`.

## Add a section
Add an entry to `SECTIONS` in `content/features.js`. The menu follows.

## Files
| File | |
|---|---|
| `index.html` | Introduction, install, risk notice, footer |
| `content/features.js` | Every section and feature |
| `content/samplePlugin.js` | The plugin shown in the Expand section; `tests/website.test.ts` runs it in the app's plugin host |
| `content/themes.js` | The app's theme colours; the same test fails when they drift from `src/renderer/src/theme` |
| `shots/` | Screenshots of the app, named by feature; `home.webp` is the introduction's |
| `site.js` | Builds the sections and paints the theme |
| `styles.css` | Layout and type |
