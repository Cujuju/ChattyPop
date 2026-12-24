// Every room and work in the gallery. To add a feature, add one entry to a room's `works`: the floor plan, the hang and
// the counts follow. See README.md.
//
// Work: id      names its link (#id) and its picture in art/; a work with no picture there gets a generated one
//       shape   'portrait' | 'square' | 'landscape'; a room's first work hangs full width, whatever its shape
//       plugin  when a plugin provides it: 'public' if the public marketplace has it, else 'unlisted'
/** @typedef {{ id: string, title: string, text: string, shape?: 'portrait' | 'square' | 'landscape', plugin?: 'public' | 'unlisted' }} Work */
/** @typedef {{ id: string, name: string, intro: string, theme: string, works: Work[] }} Room */

/** @type {Room[]} */
export const ROOMS = [
  {
    id: 'keep',
    name: 'Keep',
    intro: 'A copy of the channels that matter, on your own computer.',
    theme: 'lapis',
    works: [
      { id: 'archive', title: 'Archive', text: 'Choose the channels, threads, forums and DMs to keep. New messages arrive live, and background sync fills in what came before.' },
      { id: 'edits', title: 'Edits and deletions', shape: 'square', text: 'The original stays beside every edit. Deleted messages stay readable.' },
      { id: 'attachments', title: 'Attachments', shape: 'landscape', plugin: 'public', text: 'Files are stored once, however often they are shared. Browse them, see what takes up space, compress or delete.' },
      { id: 'history', title: 'History and storage', shape: 'portrait', text: 'Set how far back each channel goes, and a limit on the disk space it all takes.' },
      { id: 'privacy', title: 'Privacy', shape: 'landscape', text: 'Encrypt the database. Hide private servers with one switch. Keep a channel to local AI only.' },
      { id: 'exchange', title: 'Import and export', shape: 'square', plugin: 'public', text: 'Import DiscordChatExporter JSON. Export a web page, JSON, text, Markdown or CSV.' },
    ],
  },
  {
    id: 'understand',
    name: 'Understand',
    intro: 'AI reads the backlog, with the provider you choose.',
    theme: 'byzantium',
    works: [
      { id: 'summaries', title: 'Summaries', plugin: 'public', text: 'Recaps on demand or on a schedule. Every point is cited, and each citation opens the message it came from.' },
      { id: 'providers', title: 'Your choice of AI', shape: 'square', plugin: 'public', text: 'Claude, ChatGPT or OpenRouter through your own account, or Ollama on your own machine.' },
      { id: 'transcription', title: 'Transcription', shape: 'landscape', plugin: 'public', text: 'Voice messages, audio and video become text on your computer. The audio never leaves it.' },
      { id: 'plans', title: 'Plans and decisions', shape: 'portrait', plugin: 'public', text: 'Who agreed to what, and when, collected in one list.' },
      { id: 'image-text', title: 'Image text', shape: 'square', plugin: 'public', text: 'Words in screenshots and charts, read on your computer and made searchable.' },
      { id: 'translation', title: 'Translation', shape: 'landscape', plugin: 'public', text: 'Image text, transcripts and link previews, in your language.' },
      { id: 'jev', title: 'Jev', shape: 'square', text: 'An optional decision model, on your own key. It answers small questions about each message: is this a plan, is it notable, is it on topic?' },
      { id: 'usage', title: 'Plan usage', shape: 'portrait', plugin: 'public', text: 'Every AI provider’s limits, side by side.' },
    ],
  },
  {
    id: 'notice',
    name: 'Notice',
    intro: 'Find what was said, and hear about what matters.',
    theme: 'garnet',
    works: [
      { id: 'search', title: 'Search', text: 'Full text across the whole archive. Narrow it by person, place, date, attachment or who was mentioned, and let Jev put the best answers first.' },
      { id: 'rules', title: 'Rules', shape: 'landscape', text: 'Match keywords, a pattern, a plain-language description or a time of day. Then alert, tag, summarize or write to a file.' },
      { id: 'alerts', title: 'Alerts', shape: 'square', plugin: 'public', text: 'An inbox for matches, with unread badges and desktop notifications.' },
      { id: 'tags', title: 'Tags', shape: 'portrait', plugin: 'public', text: 'Your own labels, applied by hand, by rule or by Jev.' },
      { id: 'links', title: 'Links', shape: 'landscape', plugin: 'public', text: 'Every link anyone shared, with its preview. Filter by platform, channel or date.' },
      { id: 'conversations', title: 'Conversations', shape: 'square', text: 'One exchange, lifted out of a busy channel and read on its own.' },
      { id: 'analytics', title: 'Analytics', shape: 'landscape', plugin: 'public', text: 'Who talks, where, on which days and at what hours.' },
      { id: 'bookmarks', title: 'Bookmarks and reminders', shape: 'portrait', text: 'Saved messages, in step with Discord.' },
    ],
  },
  {
    id: 'speak',
    name: 'Speak',
    intro: 'Answer without leaving the archive. It needs a posting plugin, which is not in the public marketplace.',
    theme: 'mahogany',
    works: [
      { id: 'compose', title: 'Messages', text: 'Post, reply, edit, forward and react. Add files, GIFs, stickers and emoji, with spelling checked as you type.' },
      { id: 'dms', title: 'Direct messages', shape: 'square', text: 'Start a DM or a group, add friends, mute, mark read or leave.' },
      { id: 'commands', title: 'Bot commands', shape: 'portrait', text: 'Slash commands, buttons, menus and forms.' },
      { id: 'scheduled', title: 'Scheduled messages', shape: 'landscape', text: 'Write it now. Discord sends it at the time you pick.' },
      { id: 'polls', title: 'Polls', shape: 'landscape', text: 'Create a poll, vote, and see who chose what.' },
    ],
  },
  {
    id: 'arrange',
    name: 'Arrange',
    intro: 'Shape it to your desk, and take it to the others.',
    theme: 'verdigris',
    works: [
      { id: 'layout', title: 'Layout', text: 'Dock any panel anywhere, stack panels as tabs, fold one to its header or pull it out into its own window.' },
      { id: 'themes', title: 'Themes', shape: 'landscape', text: 'Pick one to repaint the gallery. The app has these, and a custom theme you mix yourself.' },
      { id: 'plugins', title: 'Plugins', shape: 'square', text: 'Install from a marketplace or write your own. Plugins have full access, so add only ones you trust.' },
      { id: 'phone', title: 'Phone', shape: 'portrait', plugin: 'unlisted', text: 'Pair your phone and read the archive over Tailscale.' },
      { id: 'server', title: 'Server and clients', shape: 'landscape', plugin: 'unlisted', text: 'Run ChattyPop on one computer and open the full app from the others, over your private network.' },
      { id: 'updates', title: 'Updates', shape: 'square', text: 'Updates itself, stable or nightly, and downloads only the parts that changed.' },
    ],
  },
];

/** Paints everything outside a room: the entrance, the floor plan and the exit. */
export const LOBBY_THEME = 'night';
