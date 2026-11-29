// Synthetic WhatsApp-style conversations for the offline screenshot-extraction benchmark.
// All names, numbers and businesses are invented. "out" = sent from the phone that took the screenshot (right side);
// "in" = received (left side); "system" = centred notices. Nigerian English and Pidgin are written as people type
// them: the expected transcript must keep the spelling exactly.
const m = (side, text, time, extra = {}) => ({ side, text, time, kind: 'TEXT', ...extra });

export const SCENARIOS = [
  {
    id: 'S01-light-basic', title: 'Light mode, seller phone, plain English, one date separator',
    theme: 'light', owner_role: 'SELLER', chat_type: 'ONE_TO_ONE', contact: 'Tunde (Customer)',
    messages: [
      { date: 'Yesterday' },
      m('in', 'Good evening. Is the 2018 Corolla still available?', '19:02'),
      m('out', 'Good evening sir. Yes it is. Price is N7.2m, slightly negotiable.', '19:10'),
      m('in', 'Ok. Can I come and see it on Saturday?', '19:14'),
      { date: 'Today' },
      m('in', 'Hello?', '08:41'),
    ],
    capture: { mode: 'single' },
  },
  {
    id: 'S02-dark-pidgin', title: 'Dark mode, seller phone, Nigerian Pidgin and emojis',
    theme: 'dark', owner_role: 'SELLER', chat_type: 'ONE_TO_ONE', contact: 'Mama Chidi',
    messages: [
      { date: 'TODAY' },
      m('in', 'Abeg how much be the 50kg rice? 🙏', '10:05'),
      m('out', 'Na ₦78,500 ma. E don cost small since last month 😔', '10:07'),
      m('in', 'Haba! Last week una sell am 72k. Make una no dey do us like this o', '10:09'),
      m('in', 'I go think am', '10:09'),
      m('out', 'No wahala ma, I dey here 👍🏾', '10:11'),
    ],
    capture: { mode: 'single' },
  },
  {
    id: 'S03-quoted-reply', title: 'Light mode, quoted reply to an earlier message',
    theme: 'light', owner_role: 'SELLER', chat_type: 'ONE_TO_ONE', contact: 'Ngozi Lekki',
    messages: [
      { date: '12/11/2026' },
      m('in', 'Do you deliver to Lekki Phase 1?', '14:20'),
      m('out', 'Yes we do. Delivery is N5,000.', '14:31'),
      m('in', 'And installation?', '14:33'),
      m('in', 'Ok but how many days?', '15:02', { quoted: { sender_label: 'You', text: 'Yes we do. Delivery is N5,000.' } }),
    ],
    capture: { mode: 'single' },
  },
  {
    id: 'S04-cropped', title: 'Dark mode, first and last messages cut by the screenshot edges',
    theme: 'dark', owner_role: 'SELLER', chat_type: 'ONE_TO_ONE', contact: 'Ibrahim Abuja',
    messages: [
      { date: 'Monday' },
      m('in', 'Please I wanted to ask about the solar inverter package you advertised on Instagram, the 5kva one with lithium battery', '09:12'),
      m('out', 'Good morning. The 5kVA with 5kWh lithium is N4.35m installed.', '09:40'),
      m('in', 'That is above my budget', '09:41'),
      m('out', 'We have a 3.5kVA option. Would you like the details?', '09:44'),
      m('in', 'Send it. Also how long is the warranty on the battery because the last one I bought spoilt after one year and the company refused to replace it', '09:47'),
    ],
    capture: { mode: 'clip', clips: [{ cutFirst: 0.55, cutLast: 0.5 }] },
  },
  {
    id: 'S05-overlap', title: 'Light mode, two screenshots that overlap by two messages',
    theme: 'light', owner_role: 'SELLER', chat_type: 'ONE_TO_ONE', contact: 'Aisha (Wedding)',
    messages: [
      { date: 'Saturday' },
      m('in', 'Hi, I saw your catering page. We are doing a wedding for 300 guests on 20 December.', '11:00'),
      m('out', 'Congratulations! Our standard package is N3,500 per guest.', '11:15'),
      m('in', 'Does that include drinks?', '11:16'),
      m('out', 'Soft drinks and water yes. Small chops is extra.', '11:20'),
      m('in', 'How much for small chops?', '11:21'),
      m('out', 'N1,200 per guest.', '11:25'),
      m('in', 'Ok let me discuss with my fiancé', '11:26'),
      m('in', 'We will get back to you', '11:26'),
    ],
    capture: { mode: 'overlap', count: 2, overlapMessages: 2 },
  },
  {
    id: 'S06-buyer-phone', title: 'Screenshots taken on the BUYER phone and forwarded to the seller (right side = buyer)',
    theme: 'light', owner_role: 'PROSPECT', chat_type: 'ONE_TO_ONE', contact: 'Kemi Furniture',
    messages: [
      { date: 'Yesterday' },
      m('out', 'Good afternoon, how much is the 3-seater sofa in grey?', '13:02'),
      m('in', 'Good afternoon. It is N650,000.', '13:30'),
      m('out', 'Can you do 550?', '13:31'),
      m('in', 'Best price is 610.', '13:45'),
    ],
    capture: { mode: 'single' },
  },
  {
    id: 'S07-owner-unknown', title: 'Owner role not declared: speakers must stay UNCLEAR, never guessed from bubble side',
    theme: 'dark', owner_role: 'UNKNOWN', chat_type: 'ONE_TO_ONE', contact: '+234 801 000 0000',
    messages: [
      { date: 'Today' },
      m('in', 'Is the shop open on Sunday?', '07:55'),
      m('out', 'Yes from 12pm', '08:02'),
      m('in', 'Ok I will come', '08:03'),
    ],
    capture: { mode: 'single' },
  },
  {
    id: 'S08-group', title: 'Group chat: several people on the left, names above bubbles',
    theme: 'light', owner_role: 'SELLER', chat_type: 'GROUP', contact: 'Estate Buyers Group',
    messages: [
      { date: 'Today' },
      m('in', 'Who has the price for the Ajah plots?', '16:00', { sender_label: 'Femi' }),
      m('out', 'N12m per plot, C of O available.', '16:05'),
      m('in', 'Is it dry land?', '16:07', { sender_label: 'Blessing O.' }),
      m('in', 'Abeg send location', '16:08', { sender_label: 'Femi' }),
    ],
    capture: { mode: 'single' },
  },
  {
    id: 'S09-media-deleted', title: 'Media placeholders, a deleted message, a missed voice call',
    theme: 'dark', owner_role: 'SELLER', chat_type: 'ONE_TO_ONE', contact: 'Uche Phones',
    messages: [
      { date: 'Yesterday' },
      m('in', '📷 Photo', '18:20', { kind: 'MEDIA_PLACEHOLDER' }),
      m('in', 'How much for this one?', '18:20'),
      m('out', '🎤 Voice message (0:42)', '18:25', { kind: 'MEDIA_PLACEHOLDER' }),
      m('in', '🚫 This message was deleted', '18:30', { kind: 'DELETED' }),
      { system: 'Missed voice call at 18:31' },
      m('in', 'Call me when you are free', '18:33'),
    ],
    capture: { mode: 'single' },
  },
  {
    id: 'S10-lowquality', title: 'Light mode, heavy JPEG compression, small text, emoji-only and multi-line messages',
    theme: 'light', owner_role: 'SELLER', chat_type: 'ONE_TO_ONE', contact: 'Bola Hair',
    messages: [
      { date: '03/12/2026' },
      m('in', 'Good morning\nPlease I want to book for Friday\nKnotless braids medium', '06:58'),
      m('out', 'Morning dear 😊 Friday by 10am ok?', '07:30'),
      m('in', '👍🏾👍🏾', '07:31'),
      m('in', 'How much na?', '07:31'),
      m('out', 'N25k without extensions', '07:40'),
    ],
    capture: { mode: 'single', jpegQuality: 35, fontScale: 0.85 },
  },
  {
    id: 'S11-naira-dates', title: 'Dark mode, naira amounts in several formats, explicit ambiguous date',
    theme: 'dark', owner_role: 'SELLER', chat_type: 'ONE_TO_ONE', contact: 'Mr Adeyemi',
    messages: [
      { date: '05/11/2026' },
      m('in', 'Rent for the 2 bedroom in Yaba?', '20:10'),
      m('out', '₦3.5m per annum plus agency 10% and legal 10%', '20:20'),
      { date: '07/11/2026' },
      m('in', 'Is it still available? I can pay N3.2m', '09:15'),
      m('out', 'Landlord says 3.4 is final', '09:50'),
      m('in', 'Hmm. Let me think about it.', '09:52'),
    ],
    capture: { mode: 'single' },
  },
  {
    id: 'S12-edited-forwarded', title: 'Edited message and a forwarded message',
    theme: 'light', owner_role: 'SELLER', chat_type: 'ONE_TO_ONE', contact: 'Grace Events',
    messages: [
      { date: 'Today' },
      m('in', 'Forwarded flyer: Grand Opening 50% off all chairs', '12:00', { forwarded: true }),
      m('in', 'Is this offer still on?', '12:01'),
      m('out', 'The offer ended last week but I can give 20% today', '12:10', { edited: true }),
      m('in', 'Ok send account details', '12:12'),
    ],
    capture: { mode: 'single' },
  },
];

/** Ground-truth speaker: from the visual side AND the declared owner role (never from the side alone). */
export function speakerOf(side, ownerRole, chatType, senderLabel) {
  if (side === 'system') return 'SYSTEM';
  if (ownerRole === 'UNKNOWN') return 'UNCLEAR';
  const owner = ownerRole; const other = ownerRole === 'SELLER' ? 'PROSPECT' : 'SELLER';
  if (side === 'out') return owner;
  if (chatType === 'GROUP') return senderLabel ? 'OTHER' : 'UNCLEAR';
  return other;
}
