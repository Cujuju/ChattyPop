// Core methods that each forward to one service, looked up at call time (services exist once the archive opens).
import { pluginCallResult } from '@shared/pluginCall';
import { normalizeSearchSort } from '@shared/searchQuery';
import type { CoreMethods } from '@shared/contract';
import type { Db } from './db';
import type { PluginHost } from './plugins/host';
import { conversation } from './queries/conversation';
import { scoreReplyHoldout } from './conversations/score';
import { ownCommandsAsync, ownEmojiAsync, ownReactionsAsync, personProfileAsync } from './queries/hostAsync';
import { mentionCandidates, ownRoles } from './queries/mentions';
import { ownAuthor } from './queries/messages';
import { ownerModerates } from './queries/moderation';
import { findPeople, findSearchAuthors, peopleByIds } from './queries/people';
import { personNames } from './queries/personNames';
import { cachedMutualFriends, cachedProfile, cachedReactors, storeMutualFriends, storeProfile, storeReactors, storeUsers } from './discordProfiles';
import { parseSearch } from './queries/search';
import { searchOffThread } from './searchRuns';
import type { RuleService } from './rules/ruleService';
import { rankSearch } from './searchRankers';

export const ruleHandlers = (
  rules: () => RuleService,
): Pick<CoreMethods, 'rules' | 'claimAutomaticPost' | 'recordAutomaticPost' | 'automaticPostsThisHour' | 'createRule' | 'updateRule' | 'deleteRule' | 'setRuleGroup' | 'ruleRuns' | 'rulePreview'> => ({
  rules: () => rules().list(),
  recordAutomaticPost: (id) => rules().recordAutomaticPost(id),
  claimAutomaticPost: () => rules().claimAutomaticPost(),
  automaticPostsThisHour: () => ({ attempts: rules().automaticPostAttempts(), posted: rules().automaticPostsThisHour() }),
  createRule: (input) => rules().create(input),
  updateRule: (id, input) => rules().update(id, input),
  deleteRule: (id) => rules().remove(id),
  setRuleGroup: (ids, group) => rules().setGroup(ids, group),
  ruleRuns: (ruleId, limit) => rules().runs(ruleId, limit),
  rulePreview: (spec) => rules().preview(spec),
});

/** Search (reordered by plugins' search rankers), people (with Discord's cached profiles) and conversations, and the owner's emoji and commands. */
export const queryHandlers = (
  db: () => Db,
  selfId: () => string | null,
): Pick<CoreMethods, 'searchMessages' | 'personProfile' | 'discordProfile' | 'storeDiscordProfile' | 'mutualFriends' | 'storeMutualFriends' | 'reactors' | 'storeReactors' | 'storeUsers' | 'findPeople' | 'findSearchAuthors' | 'peopleByIds' | 'personNames' | 'mentionCandidates' | 'ownAuthor' | 'ownerModerates' | 'ownRoles' | 'conversation' | 'conversationLinkScore' | 'ownEmoji' | 'ownReactions' | 'ownCommands' | 'rankSearch'> => ({
  searchMessages: (text, limit, sort, caller) => searchOffThread(db(), text, limit, normalizeSearchSort(sort), typeof caller === 'string' ? caller : null, selfId()),
  personProfile: (userId) => personProfileAsync(db(), userId),
  discordProfile: (userId, guildId) => cachedProfile(db(), userId, guildId),
  storeDiscordProfile: (f) => storeProfile(db(), f),
  mutualFriends: (userId) => cachedMutualFriends(db(), userId),
  storeMutualFriends: (userId, friends, at) => storeMutualFriends(db(), userId, friends, at),
  reactors: (messageId, emojiKey) => cachedReactors(db(), messageId, emojiKey),
  storeReactors: (messageId, emojiKey, users, count, at) => storeReactors(db(), messageId, emojiKey, users, count, at),
  storeUsers: (users) => storeUsers(db(), users),
  findPeople: (query, limit) => findPeople(db(), query, limit),
  findSearchAuthors: (name, query, shownChannelId, limit) => findSearchAuthors(db(), name, query, shownChannelId, limit),
  peopleByIds: (ids) => peopleByIds(db(), ids),
  personNames: (ids, channelId) => personNames(db(), ids, channelId),
  mentionCandidates: (channelId, query, limit) => mentionCandidates(db(), selfId(), channelId, query, limit),
  ownAuthor: (channelId) => ownAuthor(db(), selfId(), channelId),
  ownerModerates: (channelId) => ownerModerates(db(), selfId(), channelId),
  ownRoles: () => ownRoles(db(), selfId()),
  conversation: (messageId, options) => conversation(db(), messageId, options ?? {}),
  conversationLinkScore: (channelIds) => scoreReplyHoldout(db(), channelIds),
  ownEmoji: (limit) => {
    const id = selfId();
    return id ? ownEmojiAsync(db(), id, limit) : [];
  },
  ownReactions: (limit) => ownReactionsAsync(db(), limit),
  ownCommands: async (limit) => {
    const id = selfId();
    return id ? ownCommandsAsync(db(), id, limit) : [];
  },
  rankSearch: (text, hits) => rankSearch(parseSearch(text).words, hits),
});

export const pluginHandlers = (host: () => PluginHost): Pick<CoreMethods, 'plugins' | 'setPluginEnabled' | 'reloadPlugins' | 'runPluginCommand' | 'pluginCall' | 'cancelPluginCall'> => ({
  plugins: () => host().list(),
  setPluginEnabled: (id, on) => host().setEnabled(id, on),
  reloadPlugins: () => host().reload(),
  runPluginCommand: (pluginId, commandId, range) => host().runCommand(pluginId, commandId, range),
  pluginCall: (origin, pluginId, name, args, request) => pluginCallResult(() => host().call(origin, pluginId, name, args, request)),
  cancelPluginCall: (origin, pluginId, id) => host().cancelCall(origin, pluginId, id),
});
