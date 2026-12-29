// The plugin the Expand section shows, whole. tests/website.test.ts runs it in the app's plugin host.
export const SAMPLE_PLUGIN = {
  'plugin.json': `{ "id": "questions", "version": "1.0.0",
  "apiVersion": "3.0.0", "main": "main.mjs" }`,
  'main.mjs': `export function activate(api) {
  api.onMessage((m) => {
    if (!m.content.endsWith('?')) return;
    api.annotate(m.id, 'Question', 'Open');
  });
}`,
};
