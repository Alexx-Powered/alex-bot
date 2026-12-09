// Selection comes only from the authenticated incoming group event.
const officialId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) && !/^(?:all|everyone)$/i.test(value);
const qqNumber = value => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;

export function validReminderMention(mention) {
  if (mention?.channel === 'official') return officialId(mention.memberId);
  return mention?.channel === 'milky' && qqNumber(mention.account) && qqNumber(mention.peer) && qqNumber(mention.memberId);
}

export function matchesMentionRoute(mention, route) {
  return validReminderMention(mention) && route?.active === mention.channel &&
    (mention.channel === 'official' || (mention.account === route.account && mention.peer === route.peer));
}

export function selectReminderMention(audience, event) {
  if (!event || audience === 'group') return undefined;
  const {channel, account, peer, sender, members} = event;
  const memberId = audience === 'self' ? sender : members.length === 1 ? members[0] : undefined;
  const mention = channel === 'milky' ? {channel, account, peer, memberId} : {channel, memberId};
  return validReminderMention(mention) ? mention : null;
}
