// Everything the page lists. To add a feature, add one entry to FEATURES. See README.md.
//
// icon   a name in icons.js
// color  the app's colour for that panel (styles.css)
// shot   what its screenshot, shots/<id>.webp, shows. With one it gets a card; without, a line in the list
// wide   a card twice as wide
/** @typedef {'violet' | 'teal' | 'rose' | 'sky' | 'peri' | 'apricot' | 'orchid' | 'lime' | 'gold'} Color */
/** @typedef {{ id: string, title: string, text: string, icon: string, color: Color, shot?: string, wide?: boolean }} Feature */

/** @type {Feature[]} */
export const FEATURES = [
  { id: 'summaries', title: 'Summaries', text: 'Catch up in a paragraph.', icon: 'summary', color: 'violet', wide: true, shot: 'A summary of three days in 42 messages, beside the channel it came from.' },
  { id: 'alerts', title: 'Alerts', text: 'Know when it matters.', icon: 'bell', color: 'rose', shot: 'Six new alerts, each labeled with the rule that caught it.' },
  { id: 'links', title: 'Links', text: 'Every link, with previews.', icon: 'link', color: 'sky', shot: 'Two shared links with their previews.' },
  { id: 'search', title: 'Search', text: 'Every message you archived.', icon: 'search', color: 'peri', wide: true, shot: 'Search results for the word map, from several channels.' },
  { id: 'edits', title: 'Edits and deletions', text: 'See what it said before.', icon: 'edit', color: 'apricot', shot: 'An edited message with its earlier wording, and a deleted message, still readable.' },
  { id: 'attachments', title: 'Attachments', text: 'Every file in one place.', icon: 'image', color: 'teal', shot: 'Pictures by day, with filters for person, name, size and place.' },
  { id: 'tags', title: 'Tags', text: 'Label messages your way.', icon: 'tag', color: 'orchid', shot: 'A message about a crash, tagged Bug.' },
  { id: 'image-text', title: 'Image text', text: 'Search the words in pictures.', icon: 'text', color: 'lime', shot: 'A posted screenshot of an error, with its words written out below.' },
  { id: 'themes', title: 'Themes', text: '20 built in, or mix your own.', icon: 'eye', color: 'gold', wide: true, shot: 'The app in six themes, side by side.' },

  { id: 'live', title: 'Live Discord', text: 'In the same window', icon: 'window', color: 'peri' },
  { id: 'layout', title: 'Layout', text: 'Dock any panel anywhere', icon: 'apps', color: 'sky' },
  { id: 'providers', title: 'Your AI', text: 'Claude, ChatGPT, OpenRouter, Ollama', icon: 'cpu', color: 'teal' },
  { id: 'jev', title: 'Jev', text: 'AI that answers yes or no', icon: 'jev', color: 'violet' },
  { id: 'transcription', title: 'Transcription', text: 'Voice and video to text', icon: 'waveform', color: 'lime' },
  { id: 'translation', title: 'Translation', text: 'Images, voice and links', icon: 'translate', color: 'sky' },
  { id: 'plans', title: 'Plans', text: 'Who agreed to what', icon: 'calendar', color: 'apricot' },
  { id: 'rerank', title: 'Best answers', text: 'Jev puts them first in search', icon: 'trophy', color: 'gold' },
  { id: 'conversations', title: 'Conversations', text: 'One exchange, on its own', icon: 'conversation', color: 'peri' },
  { id: 'people', title: 'People', text: 'Where they post and what they share', icon: 'person', color: 'orchid' },
  { id: 'analytics', title: 'Analytics', text: 'Who talks, where and when', icon: 'chart', color: 'gold' },
  { id: 'usage', title: 'Plan usage', text: 'What’s left on your AI plans', icon: 'speed', color: 'teal' },
  { id: 'privacy', title: 'Privacy', text: 'Encryption, and local-only channels', icon: 'lock', color: 'rose' },
  { id: 'storage', title: 'Storage', text: 'Limits on history and disk space', icon: 'archive', color: 'apricot' },
  { id: 'exchange', title: 'Import and export', text: 'JSON, CSV, Markdown, web page', icon: 'swap', color: 'lime' },
  { id: 'bookmarks', title: 'Bookmarks', text: 'Saved messages and reminders', icon: 'bookmark', color: 'rose' },
  { id: 'server', title: 'Server', text: 'One archive, all your computers*', icon: 'group', color: 'violet' },
  { id: 'phone', title: 'Phone', text: 'Your archive over Tailscale*', icon: 'phone', color: 'sky' },
  { id: 'updates', title: 'Updates', text: 'Automatic, stable or nightly', icon: 'refresh', color: 'lime' },
  { id: 'marketplaces', title: 'Marketplaces', text: 'Add plugins from any GitHub repo', icon: 'plug', color: 'orchid' },
];

/** Example rules: what each looks for, then what it does. */
/** @type {{ when: string, then: { text: string, color: Color }[] }[]} */
export const RULES = [
  { when: 'Someone in #help posts a crash screenshot', then: [{ text: 'Alert me', color: 'rose' }, { text: 'Tag Bug', color: 'orchid' }, { text: 'Add to bugs.md', color: 'sky' }] },
  { when: 'Gear under $50', then: [{ text: 'Alert me', color: 'rose' }, { text: 'Tag Deal', color: 'orchid' }] },
  { when: 'Anyone looking for a flatmate, however they put it', then: [{ text: 'Notify me', color: 'rose' }] },
  { when: 'Jev thinks it’s a scam', then: [{ text: 'Tag Suspicious', color: 'orchid' }] },
  { when: 'Weekdays at 08:00', then: [{ text: 'Summarize the news', color: 'violet' }] },
];
