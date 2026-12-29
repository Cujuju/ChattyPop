// The app's built-in themes: its real colours, which paint the page.
// Copied from src/renderer/src/theme; tests/website.test.ts fails when one drifts or a theme is missing.
export const THEMES = [
  { id: 'night', name: 'Night Console', scheme: 'dark', colors: { page: '#1f2532', lit: '#2b3242', deep: '#090b10', ink: '#e6e9ee', ink2: '#c5ccd6', muted: '#98a2ae', accent: '#f0b34a', violet: '#b79cff', rose: '#ff8a9a', sky: '#5cbcf5', orchid: '#e58fd0', yellow: '#f2d45c' } },
  { id: 'abyssal', name: 'Abyssal', scheme: 'dark', colors: { page: '#182d42', lit: '#213b54', deep: '#04090e', ink: '#e6f3f9', ink2: '#b9d1df', muted: '#8eafc4', accent: '#00d6e3', violet: '#b57aff', rose: '#ff596a', sky: '#2ea8ff', orchid: '#ff57c2', yellow: '#c8e322' } },
  { id: 'basalt', name: 'Basalt', scheme: 'dark', colors: { page: '#2e2c28', lit: '#3a3733', deep: '#0e0d0c', ink: '#f4f1ec', ink2: '#d0cbc4', muted: '#aca59c', accent: '#ffaa14', violet: '#c478ff', rose: '#ff605c', sky: '#38b6ff', orchid: '#ff59b4', yellow: '#f7cf22' } },
  { id: 'byzantium', name: 'Byzantium', scheme: 'dark', colors: { page: '#291b40', lit: '#352452', deep: '#0a0610', ink: '#f2ecf9', ink2: '#cec2dc', muted: '#a696b8', accent: '#f5bd1f', violet: '#c47aff', rose: '#ff5470', sky: '#42aaff', orchid: '#f752a6', yellow: '#ff9526' } },
  { id: 'carbon', name: 'Carbon', scheme: 'dark', colors: { page: '#232429', lit: '#2e3036', deep: '#070708', ink: '#f2f3f4', ink2: '#c8cbd0', muted: '#9ea3ab', accent: '#2ce65d', violet: '#be70ff', rose: '#ff545c', sky: '#2eb5ff', orchid: '#ff4fb4', yellow: '#f5c21b' } },
  { id: 'cinnabar', name: 'Cinnabar', scheme: 'dark', colors: { page: '#251a19', lit: '#312321', deep: '#090606', ink: '#f2ebe6', ink2: '#cfc3bc', muted: '#a6968d', accent: '#ff5a36', violet: '#bf6bff', rose: '#ff5447', sky: '#38a6ff', orchid: '#f752a6', yellow: '#f0c419' } },
  { id: 'daylight', name: 'Daylight', scheme: 'light', colors: { page: '#e4e8ef', lit: '#d5dbe5', deep: '#dfe3ea', ink: '#0f141c', ink2: '#2c3747', muted: '#4d596b', accent: '#2750c7', violet: '#6b3fd1', rose: '#bf2448', sky: '#0d67b0', orchid: '#a02d8c', yellow: '#7a6100' } },
  { id: 'garnet', name: 'Garnet', scheme: 'dark', colors: { page: '#2e1621', lit: '#3b1d2b', deep: '#0b0407', ink: '#f7edf0', ink2: '#d8c3cb', muted: '#b396a2', accent: '#ff5276', violet: '#c270ff', rose: '#ff5276', sky: '#38aeff', orchid: '#ff4db8', yellow: '#f5c220' } },
  { id: 'lapis', name: 'Lapis', scheme: 'dark', colors: { page: '#1b254d', lit: '#243161', deep: '#040612', ink: '#edf0fc', ink2: '#c5cce8', muted: '#9ca8d1', accent: '#b875ff', violet: '#b875ff', rose: '#ff5470', sky: '#33adff', orchid: '#ff4fc0', yellow: '#f7c91e' } },
  { id: 'lichen', name: 'Lichen', scheme: 'dark', colors: { page: '#242c19', lit: '#2f3921', deep: '#070904', ink: '#eff2e6', ink2: '#ccd4bc', muted: '#a1ad8e', accent: '#bae817', violet: '#bd6eff', rose: '#ff5757', sky: '#26b6f5', orchid: '#f74db0', yellow: '#f5c918' } },
  { id: 'mahogany', name: 'Mahogany', scheme: 'dark', colors: { page: '#2b2018', lit: '#37291f', deep: '#0a0705', ink: '#f4ede4', ink2: '#d4c6b8', muted: '#ad9c8a', accent: '#18db78', violet: '#be6eff', rose: '#ff5852', sky: '#26b8f5', orchid: '#f74da6', yellow: '#f2c722' } },
  { id: 'monolith', name: 'Monolith', scheme: 'dark', colors: { page: '#1d1f29', lit: '#272a36', deep: '#000000', ink: '#f4f6fa', ink2: '#c7ccd6', muted: '#98a0b0', accent: '#3d9eff', violet: '#b86eff', rose: '#ff4d6a', sky: '#3d9eff', orchid: '#f745a8', yellow: '#f5ca18' } },
  { id: 'obsidian', name: 'Obsidian', scheme: 'dark', colors: { page: '#1d1d1d', lit: '#282828', deep: '#000000', ink: '#f5f5f5', ink2: '#cccccc', muted: '#9e9e9e', accent: '#efefef', violet: '#ba70ff', rose: '#ff5257', sky: '#38b6ff', orchid: '#ff4fb0', yellow: '#f2cf1d' } },
  { id: 'paper', name: 'Paper', scheme: 'light', colors: { page: '#e8e2d6', lit: '#ddd5c6', deep: '#e9e4da', ink: '#1f1b16', ink2: '#433c33', muted: '#5f564a', accent: '#0e6a64', violet: '#6a3fc0', rose: '#b3263f', sky: '#1565a8', orchid: '#9c2f86', yellow: '#7a6000' } },
  { id: 'pewter', name: 'Pewter', scheme: 'dark', colors: { page: '#313137', lit: '#3b3b42', deep: '#151516', ink: '#f4f4f6', ink2: '#d0d0d6', muted: '#aeafb8', accent: '#f5d018', violet: '#cc82ff', rose: '#ff786b', sky: '#47baff', orchid: '#ff75c6', yellow: '#f5d018' } },
  { id: 'spotlight', name: 'Spotlight', scheme: 'dark', colors: { page: '#212126', lit: '#2a2a31', deep: '#0a0a0b', ink: '#f2f2f3', ink2: '#c9c9ce', muted: '#9a9aa2', accent: '#6ee7b7', violet: '#a78bfa', rose: '#fb7185', sky: '#38bdf8', orchid: '#f0abfc', yellow: '#f2d45c' } },
  { id: 'tide', name: 'Tide', scheme: 'dark', colors: { page: '#2e394d', lit: '#34405a', deep: '#1a2130', ink: '#e9eef6', ink2: '#c4ccd9', muted: '#a4afc1', accent: '#86b8ff', violet: '#c3a6ff', rose: '#ff9fb0', sky: '#8fd3ff', orchid: '#f2a7e0', yellow: '#f2d45c' } },
  { id: 'titanium', name: 'Titanium', scheme: 'dark', colors: { page: '#2b323b', lit: '#353d47', deep: '#101215', ink: '#eff3f7', ink2: '#c7cfd9', muted: '#a5afbe', accent: '#1cd8ff', violet: '#c77dff', rose: '#ff736b', sky: '#42b8ff', orchid: '#ff6cc2', yellow: '#f7d222' } },
  { id: 'tourmaline', name: 'Tourmaline', scheme: 'dark', colors: { page: '#172f38', lit: '#203d48', deep: '#040a0c', ink: '#e8f4f6', ink2: '#bdd3d9', muted: '#91b0b8', accent: '#ff52c6', violet: '#bc70ff', rose: '#ff596c', sky: '#30b0ff', orchid: '#ff52c6', yellow: '#f5ca18' } },
  { id: 'verdigris', name: 'Verdigris', scheme: 'dark', colors: { page: '#1c3028', lit: '#263e34', deep: '#050a08', ink: '#e8f1ec', ink2: '#bed1c7', muted: '#92ab9d', accent: '#f28c28', violet: '#be75ff', rose: '#ff6259', sky: '#24b8eb', orchid: '#f75ca8', yellow: '#ebd028' } },
];

export const themeById = (id) => {
  const theme = THEMES.find((t) => t.id === id);
  if (!theme) throw new Error(`Unknown theme: ${id}`);
  return theme;
};
