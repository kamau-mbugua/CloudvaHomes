/** Pure rules for tenant broadcasts (phase 13). */

export type BroadcastAudienceKind = 'OCCUPANTS' | 'OWNERS' | 'EVERYONE';

export interface BroadcastRow {
  tenantId: string;
  phone: string;
  email: string | null;
  userId: string | null;
  firstName: string;
  status: 'ACTIVE' | 'NOTICE' | 'ENDED';
  kind?: 'OCCUPANCY' | 'OWNERSHIP';
}

export type Recipient = Omit<BroadcastRow, 'status' | 'kind'>;

/**
 * Current recipients (ACTIVE or NOTICE) for the chosen audience, one entry per person
 * however many units they rent or own (an owner-occupier is included once).
 */
export function broadcastRecipients(
  rows: readonly BroadcastRow[],
  audience: BroadcastAudienceKind = 'OCCUPANTS',
): Recipient[] {
  const seen = new Map<string, Recipient>();
  for (const { status, kind = 'OCCUPANCY', ...r } of rows) {
    if (status === 'ENDED') continue;
    if (audience === 'OCCUPANTS' && kind !== 'OCCUPANCY') continue;
    if (audience === 'OWNERS' && kind !== 'OWNERSHIP') continue;
    if (seen.has(r.tenantId)) continue;
    seen.set(r.tenantId, r);
  }
  return [...seen.values()];
}

// GSM 03.38 basic set (as written in SMS), and the extension set that costs two characters.
const GSM_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXTENDED = '^{}\\[~]|€\f';

/** True when every character fits the GSM-7 alphabet (otherwise the SMS is sent as UCS-2). */
export function isGsm7(text: string): boolean {
  return Array.from(text).every((c) => GSM_BASIC.includes(c) || GSM_EXTENDED.includes(c));
}

/** How many SMS a text costs: GSM-7 160 (153 per part), otherwise UCS-2 70 (67 per part). */
export function smsSegments(text: string): number {
  if (!text) return 0;
  const chars = Array.from(text); // code points: GSM characters are counted one by one
  if (isGsm7(text)) {
    const length = chars.reduce((n, c) => n + (GSM_EXTENDED.includes(c) ? 2 : 1), 0);
    return length <= 160 ? 1 : Math.ceil(length / 153);
  }
  const units = text.length; // UTF-16 code units
  return units <= 70 ? 1 : Math.ceil(units / 67);
}

/**
 * A notice as tenants get it by SMS: "Makini Homes: <notice>", so they know who sent it (it comes
 * from KodiHQ's sender ID). Left alone when the notice already starts with the name.
 */
export function noticeSmsText(orgName: string, text: string): string {
  const name = orgName.trim();
  const body = text.trim();
  if (!name || body.toLowerCase().startsWith(name.toLowerCase())) return body;
  return `${name}: ${body}`;
}
