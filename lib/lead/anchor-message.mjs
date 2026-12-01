// Builds the one message the anchor injects. Kept host-free so it works even when the
// runtime exposes no `createUserMessage` (the profile links only what the plugin declares
// as peers, and dsh-llm is not one of them): the message shape is fixed and documented in
// dsh-llm message.d.ts, so minting a conforming message locally is safe.
import { randomUUID } from 'node:crypto';

export const LEAD_SOURCE_KIND = 'deep-ptc-lead';

const deepFreeze = value => {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
};

// Message text lives in `content`, never on the message: `content[0].text`.
export function messageText(message) {
  const block = Array.isArray(message?.content) ? message.content[0] : undefined;
  return typeof block?.text === 'string' ? block.text : undefined;
}

export function isLeadAnchor(message) {
  if (message?.source?.kind === LEAD_SOURCE_KIND) return true;
  const text = messageText(message);
  return typeof text === 'string' && text.startsWith('【LEAD LEDGER】');
}

// The host's own constructor (dsh-llm `createUserMessage`) mints identity and role and
// freezes the result; this mirror exists only for a runtime where that module is not
// resolvable, so the anchor degrades to "built here" rather than "silently missing".
export function mintUserMessage({ content, source }) {
  return deepFreeze({ id: randomUUID(), role: 'user', content, source });
}

/**
 * Build the anchor message.
 * @param create - the runtime constructor, or undefined to mint locally.
 * @param text - the rendered 【LEAD LEDGER】 block.
 */
export function createLeadAnchorMessage(create, text) {
  const input = {
    content: [{ type: 'text', text }],
    source: { kind: LEAD_SOURCE_KIND, form: 'snapshot', sections: [{ name: LEAD_SOURCE_KIND, text }] },
  };
  const build = typeof create === 'function' ? create : mintUserMessage;
  return deepFreeze(build(input));
}
