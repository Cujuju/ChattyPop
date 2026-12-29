# Website

ChattyPop's product page. Static files, no build step and no dependencies.

View it: `python3 -m http.server --directory website` (modules need a server, not a `file:` URL).

- **Add a feature:** one entry in `FEATURES` in `content/features.js`. It joins the list.
- **Give it a screenshot card:** save `shots/<id>.webp` and set `shot` to what it shows. Double resolution, 1.4 times as wide as tall (2.6 for `wide`), Settings → Appearance → Custom at its defaults, made-up people and messages only.
- **Add an example rule:** one entry in `RULES`, same file.
- **Icons:** `icons.js`, copied from the app's `ui/icons.tsx`.

`tests/website.test.ts` checks the links, screenshots and icons, and runs the sample plugin in the app's plugin host.
