# Website

ChattyPop's brochure: a gallery with a room per theme of features, and one picture per feature: a screenshot of the app, or a drawing. Static files, no build step and no dependencies.

View it: `python3 -m http.server --directory website` (modules need a server, not a `file:` URL).

## Add a feature
Add one entry to a room's `works` in `content/rooms.js`. The floor plan and the rows follow. `shape: 'wide'` is for a room's main feature. Without a picture of its own it gets a generated one. For a better one, either:

- **Screenshot:** save `shots/<id>.webp` and set `shot` to what it shows. Take it at double resolution, in the room's theme, in the work's proportions (`CANVAS` in `art/shapes.js`), and only of made-up people and messages.
- **Drawing:** add a function named by the work's `id` to the room's file in `art/`.

## Add a rule example
Add an entry to `recipes` on the Automate room's `feature` in `content/rooms.js`.

## Add a room
Add an entry to `ROOMS` with a `theme` from `content/themes.js`. For its pictures, add a file to `art/` and list it in `art/index.js`.

## Files
| File | |
|---|---|
| `index.html` | Entrance, install, risk notice, footer |
| `content/rooms.js` | Every room and feature |
| `content/samplePlugin.js` | The plugin shown in the Expand room; the same test runs it in the app's plugin host |
| `content/themes.js` | The app's theme colours; `tests/website.test.ts` fails when they drift from `src/renderer/src/theme` |
| `shots/` | Screenshots of the app, named by work; `home.webp` is the entrance's |
| `art/` | Pictures, drawn from the app icon's bubble (`shapes.js`) in the room's colours |
| `gallery.js`, `hang.js` | Builds the rooms; splits works into rows |
| `styles.css` | Layout and type |
