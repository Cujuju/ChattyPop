// Every room and work in the gallery. To add a feature, add one entry to a room's `works`: the floor plan, the hang and
// the counts follow. See README.md.
//
// Work: id      names its link (#id) and its picture in art/; a work with no picture there gets a generated one
//       shape   'portrait' | 'square' | 'landscape', or 'wide' for a room's main work, which fills the wall
//       plugin  when a plugin provides it: 'public' if the public marketplace has it, else 'unlisted'
/** @typedef {{ id: string, title: string, text: string, shape?: 'portrait' | 'square' | 'landscape' | 'wide', plugin?: 'public' | 'unlisted' }} Work */
/** @typedef {{ id: string, name: string, intro: string, theme: string, works: Work[] }} Room */

/** @type {Room[]} */
export const ROOMS = [
  {
    id: 'keep',
    name: 'Keep',
    intro: 'A copy of the channels that matter, on your own computer.',
    theme: 'lapis',
    works: [
      { id: 'archive', title: 'Archive', shape: 'wide', text: 'Choose the channels, threads, forums and DMs to keep. New messages arrive live, and background sync fills in what came before.' },
      { id: 'live', title: 'Live Discord', shape: 'landscape', text: 'Discord itself, in the same window. Switch between it and the archive in one click.' },
      { id: 'edits', title: 'Edits and deletions', shape: 'square', text: 'The original stays beside every edit, and deleted messages stay readable. A check at startup finds what changed while the app was closed.' },
      { id: 'attachments', title: 'Attachments', shape: 'landscape', plugin: 'public', text: 'Files are stored once, however often they are shared. Browse them, see what takes up space, compress or delete.' },
      { id: 'history', title: 'History and storage', shape: 'portrait', text: 'Set how far back each channel goes and cap the disk space. Thin out old text, or move the archive to another folder.' },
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
      { id: 'summaries', title: 'Summaries', shape: 'wide', plugin: 'public', text: 'Recaps on demand or on a schedule, with citations that open the original messages. Catch up on what is unread, or compare models side by side.' },
      { id: 'providers', title: 'Your choice of AI', shape: 'square', plugin: 'public', text: 'Claude, ChatGPT or OpenRouter through your own account, or Ollama on your own machine.' },
      { id: 'transcription', title: 'Transcription', shape: 'landscape', plugin: 'public', text: 'Voice messages, audio and video become text on your computer. The audio never leaves it.' },
      { id: 'plans', title: 'Plans and decisions', shape: 'portrait', plugin: 'public', text: 'Who agreed to what, and when, collected in one list.' },
      { id: 'image-text', title: 'Image text', shape: 'square', plugin: 'public', text: 'Words in screenshots and charts, read on your computer and made searchable.' },
      { id: 'translation', title: 'Translation', shape: 'landscape', plugin: 'public', text: 'Image text, transcripts and link previews, in your language.' },
      { id: 'jev', title: 'Jev', shape: 'square', text: 'An optional decision model, on your own key. It answers small questions about each message: is this a plan, is it notable, is it on topic? It can suggest channels to archive, too.' },
      { id: 'usage', title: 'Plan usage', shape: 'portrait', plugin: 'public', text: 'Your AI plans’ limits, and what ChattyPop used of them, side by side.' },
    ],
  },
  {
    id: 'notice',
    name: 'Notice',
    intro: 'Find what was said, and hear about what matters.',
    theme: 'garnet',
    works: [
      { id: 'search', title: 'Search', shape: 'wide', text: 'Full text across the whole archive. Narrow it by person, place, date, attachment or who was mentioned.' },
      { id: 'rerank', title: 'Best answers first', shape: 'portrait', plugin: 'public', text: 'Jev moves the results that answer your search to the top.' },
      { id: 'rules', title: 'Rules', shape: 'landscape', text: 'Match keywords, a pattern, a plain-language description or a time of day. Then alert, tag, summarize or write to a file.' },
      { id: 'alerts', title: 'Alerts', shape: 'square', plugin: 'public', text: 'An inbox for matches, with unread badges and desktop notifications.' },
      { id: 'tags', title: 'Tags', shape: 'portrait', plugin: 'public', text: 'Your own labels, applied by hand, by rule or by Jev.' },
      { id: 'links', title: 'Links', shape: 'landscape', plugin: 'public', text: 'Every link anyone shared, previewed when there is a preview. Filter by platform, channel or date, and let Jev sort them, flag scams and pick what is worth reading.' },
      { id: 'conversations', title: 'Conversations', shape: 'square', text: 'One exchange, lifted out of a busy channel and read on its own.' },
      { id: 'people', title: 'People', shape: 'square', text: 'Anyone’s profile, beside where they post and the links they share.' },
      { id: 'analytics', title: 'Analytics', shape: 'landscape', plugin: 'public', text: 'Who talks, where, on which days and at what hours.' },
      { id: 'bookmarks', title: 'Bookmarks and reminders', shape: 'portrait', text: 'Your saved Discord messages, soonest reminder first. Changing them needs a posting plugin.' },
    ],
  },
  {
    id: 'speak',
    name: 'Speak',
    intro: 'Answer without leaving the archive. Reactions work from the start; the rest needs a posting plugin, which is not in the public marketplace.',
    theme: 'mahogany',
    works: [
      { id: 'compose', title: 'Messages', shape: 'wide', text: 'Post, reply, edit, forward and react. Add files, GIFs, stickers and emoji, with spelling checked as you type.' },
      { id: 'dms', title: 'Direct messages', shape: 'square', text: 'Start a DM or a group, add friends, mute, mark read or leave.' },
      { id: 'commands', title: 'Bot commands', shape: 'portrait', text: 'Slash commands, buttons, menus and forms.' },
      { id: 'scheduled', title: 'Scheduled messages', shape: 'landscape', text: 'Write it now and Discord sends it later, on accounts where Discord offers scheduling.' },
      { id: 'polls', title: 'Polls', shape: 'landscape', text: 'Create a poll, vote, and see who chose what.' },
    ],
  },
  {
    id: 'arrange',
    name: 'Arrange',
    intro: 'Shape it to your desk, and take it to the others.',
    theme: 'verdigris',
    works: [
      { id: 'layout', title: 'Layout', shape: 'wide', text: 'Dock any panel anywhere, stack panels as tabs or fold one to its header. Most also open in a window of their own.' },
      { id: 'themes', title: 'Themes', shape: 'landscape', text: 'Pick one to repaint the gallery. The app has these, and a custom theme you mix yourself.' },
      { id: 'plugins', title: 'Plugins', shape: 'square', text: 'Install from a marketplace or write your own. Plugins have full access, so add only ones you trust.' },
      { id: 'phone', title: 'Phone', shape: 'portrait', plugin: 'unlisted', text: 'Pair your phone and read the archive over Tailscale.' },
      { id: 'server', title: 'Server and clients', shape: 'landscape', plugin: 'unlisted', text: 'Run ChattyPop on one computer and use it from the others, over your private network. The live Discord view stays on the server.' },
      { id: 'updates', title: 'Updates', shape: 'square', text: 'Updates itself, stable or nightly, and downloads only the parts that changed.' },
    ],
  },
];

/** Paints everything outside a room: the entrance, the floor plan and the exit. */
export const LOBBY_THEME = 'night';
