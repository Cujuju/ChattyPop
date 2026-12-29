// Every section and feature on the page. To add a feature, add one entry to a section's `features`. See README.md.
//
// Feature: id      names its link (#id) and, when `shot` is set, its screenshot: shots/<id>.webp
//          shot    what the screenshot of the app shows, for people who can't see it. Without one, the feature is listed as text
//          wide    a screenshot nearly twice as wide as the others (SHOT_RATIO in site.js)
//          plugin  when a plugin provides it: 'public' if the public marketplace has it, else 'unlisted'
// Section: lead    a feature shown large above the others, beside examples of its use
/** @typedef {{ id: string, title: string, text: string, shot?: string, wide?: boolean, plugin?: 'public' | 'unlisted' }} Feature */
/** @typedef {{ when: string, if?: string, then: { does: 'alert' | 'tag' | 'file' | 'summary', text: string }[] }} Recipe */
/** @typedef {Feature & { shot: string, size: [number, number], recipes: Recipe[] }} Lead `size` is the screenshot's, in CSS pixels. */
/** @typedef {{ id: string, name: string, intro: string, lead?: Lead, features: Feature[] }} Section */

/** @type {Section[]} */
export const SECTIONS = [
  {
    id: 'automate',
    name: 'Automate',
    intro: 'Rules read every message, so you don’t have to.',
    lead: {
      id: 'rules',
      title: 'Rules',
      text: 'Say when a rule runs, what it looks for and everything it does next. Match words, patterns, people, places, links or images, or describe a subject in your own words and let Jev judge. Limit how often it runs.',
      shot: 'The rule editor. The rule Crash reports looks for crash, freeze or error in messages with an image, then alerts, tags the message Bug and writes it to bugs.md. Five more rules are listed beside it.',
      size: [1010, 921],
      recipes: [
        { when: 'A message in #help or #builds', if: 'says crash, freeze or error, with an image', then: [{ does: 'alert', text: 'Alert me' }, { does: 'tag', text: 'Tag Bug' }, { does: 'file', text: 'Add to bugs.md' }] },
        { when: 'A message in #gear', if: 'has a price under $50', then: [{ does: 'alert', text: 'Alert me' }, { does: 'tag', text: 'Tag Deal' }] },
        { when: 'Any message', if: 'is about finding a flatmate, however they put it', then: [{ does: 'alert', text: 'Notify me' }] },
        { when: 'Any message', if: 'gets a yes from Jev to “Is this a scam?”', then: [{ does: 'tag', text: 'Tag Suspicious' }] },
        { when: 'I tag a message Idea', then: [{ does: 'file', text: 'Add to ideas.md' }] },
        { when: 'Weekdays at 08:00', then: [{ does: 'summary', text: 'Summarize the news' }] },
        { when: 'I open the app after a night away', then: [{ does: 'summary', text: 'Summarize what I missed' }] },
      ],
    },
    features: [
      { id: 'test', title: 'Test it first', text: 'Paste a message, or check the archive to see what the rule would have caught.', shot: 'Testing a rule: a typed message matches on the word freeze, and 2 messages from the last 30 days match too.' },
      { id: 'templates', title: 'Start from an example', text: 'Pick what the rule should do and fill in the rest, or start blank.', shot: 'Starting points for a new rule: alert me about words or a subject, ask Jev, collect links, tag messages, daily digest, catch me up, start blank.' },
      { id: 'alerts', title: 'Alerts', plugin: 'public', text: 'An inbox for matches, with unread badges and desktop notifications.', shot: 'The Alerts panel with 6 new matches, each labeled with the rule that caught it.' },
      { id: 'tags', title: 'Tags', plugin: 'public', text: 'Your own labels, applied by rule, by hand or by Jev.', shot: 'A message about a crash, tagged Bug by a rule, with a screenshot of the error.' },
    ],
  },
  {
    id: 'keep',
    name: 'Keep',
    intro: 'A copy of the channels that matter, on your own computer.',
    features: [
      { id: 'archive', title: 'Archive', text: 'Choose the channels, threads, forums and DMs to keep. New messages arrive live, and background sync fills in what came before.', shot: 'The archive: servers and channels on the left, the #general channel on the right.' },
      { id: 'live', title: 'Live Discord', text: 'Discord itself, in the same window. Switch between it and the archive in one click.' },
      { id: 'edits', title: 'Edits and deletions', text: 'The original stays beside every edit, and deleted messages stay readable. Have chosen channels rechecked at startup for changes you missed.', shot: 'An edited message with its earlier wording below it, and a deleted message, still readable.' },
      { id: 'attachments', title: 'Attachments', plugin: 'public', text: 'Files are stored once, however often they are shared. Browse them, see what takes up space, compress or delete.', shot: 'The Attachments window: pictures by day with their sizes, and filters for person, name, size and place.' },
      { id: 'history', title: 'History and storage', text: 'Set how far back each channel goes and cap the disk space. Thin out old text, or move the archive to another folder.' },
      { id: 'privacy', title: 'Privacy', text: 'Encrypt the database. Hide private servers with one switch. Keep a channel to local AI only.' },
      { id: 'exchange', title: 'Import and export', plugin: 'public', text: 'Import DiscordChatExporter JSON. Export a web page, JSON, text, Markdown or CSV.' },
    ],
  },
  {
    id: 'understand',
    name: 'Understand',
    intro: 'AI reads the backlog, with the provider you choose.',
    features: [
      { id: 'summaries', title: 'Summaries', wide: true, plugin: 'public', text: 'Recaps on demand or on a schedule, with citations that open the original messages. Catch up on what is unread, or compare models side by side.', shot: 'A summary of three days in 42 messages, beside the channel it came from.' },
      { id: 'providers', title: 'Your choice of AI', plugin: 'public', text: 'Claude, ChatGPT or OpenRouter through your own account, or Ollama on your own machine.' },
      { id: 'transcription', title: 'Transcription', plugin: 'public', text: 'Voice messages, audio and video become text on your computer. The audio never leaves it.' },
      { id: 'plans', title: 'Plans and decisions', plugin: 'public', text: 'Who agreed to what, and when, collected in one list.' },
      { id: 'image-text', title: 'Image text', plugin: 'public', text: 'Words in screenshots and charts, read on your computer and made searchable.', shot: 'A posted screenshot of an error, with the words in it written out below.' },
      { id: 'translation', title: 'Translation', plugin: 'public', text: 'Image text, transcripts and link previews, in your language.' },
      { id: 'jev', title: 'Jev', text: 'An optional decision model, on your own key. It answers small questions about each message: is this a plan, is it notable, is it on topic? It can suggest channels to archive, too.' },
      { id: 'usage', title: 'Plan usage', plugin: 'public', text: 'See what is left on your AI plans, and how much of it ChattyPop used.' },
    ],
  },
  {
    id: 'find',
    name: 'Find',
    intro: 'What was said, who said it and where.',
    features: [
      { id: 'search', title: 'Search', wide: true, text: 'Full text across the whole archive. Narrow it by person, place, date, attachment or who was mentioned.', shot: 'Search results for the word map, from four channels, with the word marked in each message.' },
      { id: 'rerank', title: 'Best answers first', plugin: 'public', text: 'Jev moves the results that answer your search to the top.' },
      { id: 'links', title: 'Links', plugin: 'public', text: 'Every link anyone shared, previewed when there is a preview. Filter by platform, channel or date, and let Jev sort them, flag scams and pick what is worth reading.', shot: 'The Links panel: two shared links with their previews, one tagged Read later by a rule.' },
      { id: 'conversations', title: 'Conversations', text: 'One exchange, lifted out of a busy channel and read on its own.' },
      { id: 'people', title: 'People', text: 'Anyone’s profile, beside where they post and the links they share.' },
      { id: 'analytics', title: 'Analytics', plugin: 'public', text: 'Who talks, where, on which days and at what hours.' },
    ],
  },
  {
    id: 'arrange',
    name: 'Arrange',
    intro: 'Set it up your way, on every computer you use.',
    features: [
      { id: 'layout', title: 'Layout', wide: true, text: 'Dock any panel anywhere, stack panels as tabs or fold one to its header. Most also open in a window of their own.', shot: 'A layout of one’s own: chat on the left, alerts over tags in the middle, the summary on the right.' },
      { id: 'themes', title: 'Themes', text: 'Pick one to repaint this page. The app has these, and a custom theme you mix yourself.' },
      { id: 'bookmarks', title: 'Bookmarks and reminders', text: 'Your saved Discord messages, soonest reminder first.' },
      { id: 'phone', title: 'Phone', plugin: 'unlisted', text: 'Pair your phone and read the archive over Tailscale.' },
      { id: 'server', title: 'Server and clients', plugin: 'unlisted', text: 'Run ChattyPop on one computer and use it from the others, over your private network. The live Discord view stays on the server.' },
      { id: 'updates', title: 'Updates', text: 'Updates itself, stable or nightly, and downloads only the parts that changed.' },
    ],
  },
  {
    id: 'expand',
    name: 'Expand',
    intro: 'Most features are plugins. Pick the ones you want, or make your own.',
    features: [
      { id: 'parts', title: 'Built from plugins', text: 'The core keeps the archive, search and rules. Summaries, alerts, links and each AI provider are plugins that slot into it, so you run only what you want.', shot: 'Plugins in Settings: each installed plugin with its version, what it does and a switch.' },
      { id: 'write', title: 'Write your own', wide: true, text: 'This is a whole plugin: a folder with two small files. Drop it in, press Reload plugins, and every new question gets a note.' },
      { id: 'slots', title: 'A place for anything', text: 'Plugins can add panels, settings, rule actions, search filters, message menus and AI providers.' },
      { id: 'marketplaces', title: 'Marketplaces', text: 'Install from the built-in one, or add any GitHub repo that lists plugins. Plugins have full access, so add only ones you trust.' },
      { id: 'removable', title: 'Easy to undo', text: 'Switch a plugin off and its parts leave with it. Its data stays for when you want it back.' },
    ],
  },
];

/** The theme the page opens in, and the one its screenshots are taken in. */
export const HOME_THEME = 'night';
