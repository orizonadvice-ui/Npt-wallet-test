// Sentences the app says in more than one place, written once so they
// always read the same. One word per idea: a payment coming in and not yet
// in a block is Pending; a send is being prepared while this device makes
// it, and is sent, waiting for a block, once the node has it; the change a
// pending send brings back is on hold; and only the wallet is locked.
// A block confirms a payment; the person approves a send (with the
// password or passkey); and the seed phrase, written down, is checked.

import { ANDROID } from './platform';

/** What unlocks besides the password: a passkey in a browser, the fingerprint in the Android app. */
export const PASSKEY_NAME = ANDROID ? 'fingerprint' : 'passkey';
export const PASSKEY_UNLOCK = ANDROID ? 'Fingerprint unlock' : 'Passkey unlock';

/** A send this device is still making: nothing has left the wallet. */
export const PREPARING_SEND = 'Preparing your send';

/** What the wait is for, said where a send waits for its proof. */
export const PROVING_IS = 'Your device is making a proof that this send is valid. It is what lets the network accept it without seeing the amount or who it is to.';

/** A send the node has, until a block confirms it. */
export const SENT_WAITING = 'Sent, waiting for a block';

/** The same, as History says it beside a send's time. */
export const WAITING_FOR_BLOCK = 'Waiting for a block';

/** Each step of preparing a send, in the same words on Send and in the strip under the header. */
export function sendStageText(stage: string, onSend = false): string {
  switch (stage) {
    case 'planning':
      return 'Choosing coins';
    case 'membership-proofs':
      return 'Checking your coins with the node';
    case 'building':
      return 'Building the send';
    case 'proving':
      return 'Proving';
    case 'confirming':
      return onSend ? 'Ready: approve it' : 'Ready: approve it on Send';
    case 'offline':
      return 'Waiting for a connection';
    case 'submitting':
      return 'Handing it to the node';
    case 'done':
      return SENT_WAITING;
    default:
      return stage;
  }
}

/** After a send is handed to the node: when it is final. */
export const SENDING_UNTIL_CONFIRMED = 'It is final once a block confirms it, usually within an hour.';

/** A send handed to the node that got no answer, until the node has been asked about it. */
export const UNANSWERED_TITLE = 'This send may have gone out';
/** What happens next, after the sentence that says no answer came back. */
export const UNANSWERED_NEXT = 'Do not send it again yet: the app checks with the node as it syncs, and says here what it finds.';
/** The same send once the node, asked since, does not have it. */
export const ABSENT_TITLE = 'This send most likely did not go out';
/** The way on from there. It is safe: the next send spends one of this one's coins, so the two cannot both go through. */
export const ABSENT_NEXT = 'To send it again, give up on this one first.';

/**
 * Under the title "Not sent": the reason, without saying again that nothing
 * was sent ("Nothing was sent: the node refused it" reads "The node refused it").
 */
export function notSentReason(message: string): string {
  const rest = message.replace(/^(not sent|nothing was sent)[:.]\s*/i, '');
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** When something on this device went wrong, but not with the coins. */
export const COINS_SAFE = 'Your coins are safe on the chain.';

/** Under Copy on the seed phrase: what copying it risks. */
export const CLIPBOARD_RISK = ANDROID
  ? 'The app you paste into can read them, so use only a password manager. The clipboard is cleared after a minute, while Abyss is running.'
  : 'Other apps can read the clipboard: paste into a password manager, then clear it.';

/** Under a shown seed phrase: why its month is worth writing down with it. */
export const MONTH_WHY = 'Write the month down too: a private restore can then start there instead of the first block.';

/** Why installing the app is worth it. */
export const INSTALL_BENEFITS = 'An installed app keeps its storage, works full screen, and opens from its own icon.';

/** Beside a control that waits while a send runs. */
export const NOT_DURING_SEND = 'Not while a send is running.';

/** After a forgotten password is replaced with the seed phrase's help. */
export const PASSWORD_RESET_DONE = 'Password changed. An older backup file still opens with the old password, so export a new one if you keep one.';

/** What the node learns from a fast restore or rescan, in every line that offers one. */
export const FAST_LEARNS = 'The node learns which payments are yours, including later ones to these addresses, but not the amounts.';

/** What a fast restore or rescan does, and what the node learns from it. */
export const FAST_SCAN = `Usually takes seconds: only the blocks holding your payments are fetched. ${FAST_LEARNS}`;
