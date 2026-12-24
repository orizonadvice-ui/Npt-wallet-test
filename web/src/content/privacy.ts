// The privacy statement, shown in the app under About and mirrored in
// docs/PRIVACY.md. Keep the two in step; the app text is the reference.
// The desktop and Android apps keep their data and get their files
// differently: the few sentences about that follow where it runs. A
// paragraph may open with a lead-in in bold, written **like this**.

import { ANDROID, DESKTOP, NATIVE } from '../app/platform';

export interface PrivacySection {
  title: string;
  paragraphs: string[];
}

export const PRIVACY_UPDATED = '2026-12-24';

/** The statement in a few lines, before its sections. */
export const PRIVACY_SUMMARY =
  'In short: your seed phrase and keys never leave this device. The node you use sees your sends and which pending payments are yours, and a fast restore tells it every payment you have received. Other sites learn nothing about your wallet, unless you tap an explorer link to one of your coins. What anyone can read on the chain is near the end.';

export const PRIVACY: PrivacySection[] = [
  {
    title: 'What this wallet keeps on your device',
    paragraphs: [
      "Your seed phrase, encrypted with your password (and, if you turn it on, wrapped for your passkey). The coins found by scanning, your history and its notes, your contacts, the names you gave your addresses and which of them you have given out, all encrypted too, so they cannot be read while the wallet is locked. Your seed phrase can open all of it too, so that it can set a new password if you forget yours. Kept without encryption: each wallet's name, network, creation time, start block and address count, a few marks such as whether its seed phrase was confirmed and when you last saved a backup file, and the settings, such as the node's address, the lock times and a record of the last proof. All of it lives in " +
        (NATIVE ? "the app's own storage" : "this browser's storage") +
        ' on this device. Nothing is kept anywhere else by this app.' +
        (NATIVE ? ' The payment link that last opened the app is kept too, without encryption, so that a page that loads again does not open it twice.' : '') +
        (NATIVE && !DESKTOP ? " Android's own backup and its transfer to a new phone leave it out." : ''),
      'A seed phrase being set up, new or typed in, is never written to storage: it stays in memory until the wallet is made, and a reload during setup starts again.',
      NATIVE
        ? "Deleting the app's data deletes all of it. The seed phrase or a backup file is the only way back."
        : "Clearing the browser's site data deletes all of it. The seed phrase or a backup file is the only way back.",
    ],
  },
  {
    title: 'What leaves your device, and to whom',
    paragraphs: [
      "**The node set in Settings.** Unless you chose another, this is the app's default node, wallet.neptunefundamentals.org. It sees your IP address, which can show roughly where you are, and every question the app asks it, over its JSON-RPC interface. While the wallet is unlocked and on screen, the app asks it about every 15 seconds for its newest block and the new blocks to scan here, fetches the transactions waiting in its mempool to scan them here too, and asks whether it still holds the outputs of your pending payments, in and out. It asks for the block of a date, or the date of a block, when a restore or rescan starts from a month, when a wallet was made while the node could not be reached, to say when your history starts, and for the month to write down with your seed phrase. When you send, it asks for the proofs of the coins the send spends, then hands it the send itself.",
      "From this the node can learn roughly when your wallet started (the blocks you scan from), which pending payments are yours (the outputs it is asked about), which coins each send spends, and the sends you make. If you keep several wallets here and use one node, it can tell they are on the same device. It never receives your seed phrase, your password, your contacts, the names you gave your addresses, or the names and notes in payment requests. Your addresses reach it only as identifiers, in a fast restore or a rebuild (below). The change of each send carries the identifier of a key of its own, as anyone reading the chain sees it later.",
      "**A fast restore or rescan tells it more.** The identifiers of all your addresses and of the keys your change goes to, including the next twenty of each kind, which you have not used yet, go to its coin index. That is the next hundred when you tell a rescan to look for payments on more addresses. The node then learns every payment you have received and every coin you have spent, and can recognise later payments to those addresses too, though not the amounts. The app does the same, if the node has a coin index, when it rebuilds a wallet's history from the chain: after you tap Rebuild from the chain, or when an update could not carry the history over. The private restore and rescan, which download the blocks, tell it none of that.",
      DESKTOP
        ? '**GitHub.** The desktop app carries its own files. When it starts, and every six hours while it runs, it asks GitHub whether a newer version has been published. Like any web host, GitHub can log those requests, including your IP address. It receives nothing about your wallet.'
        : NATIVE
          ? '**Updates.** The Android app carries its own files and never asks anyone whether a newer version is out. A new version comes only when you install one.'
          : '**The host serving the app.** The official site is vault.dev.useneptune.org, hosted on Microsoft Azure. The first visit loads the app\'s files from it, and the browser keeps them. After that the app asks the site whether a newer version is published: when you open it, about every hour while it is open, and each time you come back to it. It also asks the site for the list of open-source licences when you open that page. Like any web host, the site can log those requests, including your IP address. It receives nothing about your wallet.',
      "**The explorer, if you tap a link to it.** On Mainnet, a payment's details in History link each coin to a page about it on neptunefundamentals.org, which then knows that someone looked at that coin. The default node is on the same domain, so whoever runs both could tie the coin you looked at to your other questions. You choose whether to tap.",
      '**Price sites, only if you turn on "Value in another currency" in Settings.** While it is on, and Home, Statistics, Send, Receive or this setting is on screen, the app asks CoinGecko, or CoinPaprika when CoinGecko does not answer, for the price of NPT in the currency you chose: about every 10 minutes, or every 2 minutes while neither answers. They see your IP address and that this is a Neptune Cash wallet. They receive nothing about your wallet: no address, no balance. With the setting off, the app never contacts them.',
      "**Other links, only when you tap them.** Help, the websites under About, and GitHub (to report a problem, or to see what a new version changes) open in your browser. Those sites see your IP address, but not the page you came from.",
      "**Names ending in .npt.** Looking a name up asks the node which blocks carry it, so the node learns which name you looked for. Taking a name writes it on the chain with one of your addresses, for everyone to read, for good: anyone can then count the payments made to that address, though not their amounts.",
      "**Cheques and vaults with an heir.** Looking one up asks the node about that one coin, so the node learns that someone at your internet address looks at it. Whoever holds a cheque's code can take its money, and whoever holds an heir's code can take the vault's from its date on. Both are kept encrypted here and in your backup files.",
      ...(ANDROID
        ? ["**Notifications, only if you turn them on.** About every half hour, with the app closed, the phone asks your node for the public messages of the new blocks, all of them, through Tor when that is on, and looks here for one that carries a mark of your addresses. The node learns no address from it. Those marks and the node's address are kept in the app's own storage without encryption, since the wallet stays locked: they open nothing, but they show which payments on the chain were made to you. No push service is used, and the notice shows no amount."]
        : []),
      '**Whoever you share with.** A payment request or its QR code carries your address, the amount, and any name or note you typed; the share sheet hands it to the app you pick. This app shows such a name to the person paying as unverified, since anyone can type any name. Nothing in a request reaches the chain.',
    ],
  },
  {
    title: 'What the node is trusted for',
    paragraphs: [
      'This wallet keeps no copy of the chain, so what it shows comes from the node. It checks what it cheaply can: that the blocks are the ones it asked for, that each follows the last one it scanned, that on Mainnet each carries real proof of work, that a payment it shows is announced to your key and carried by that block, and that the node runs the network your wallet is on. So on Mainnet a node cannot simply invent a confirmed payment; it would have to mine a block for it. It can show a pending payment that never confirms, and on the test networks it could invent either.',
      'The proof inside a block it checks when you ask: Check the chain, in Settings, Advanced, downloads the newest block from the node and verifies on this device that every block since a fixed one follows the rules. What it cannot check is whether the node shows the heaviest chain or all of it. A dishonest node can hide payments or spends from you, show you a stale chain, and see which blocks you ask for. It can never spend your coins or learn your keys. For amounts that matter, wait until History shows several blocks since the payment confirmed (blocks come about every ten minutes), and use a node you trust or run your own.',
    ],
  },
  {
    title: 'What is public on the chain',
    paragraphs: [
      "Every payment to you is announced on the chain with an identifier derived from the address it was sent to, so all payments to one address can be linked by anyone reading the chain, by count and timing. Amounts and senders are not revealed, except as below. Your own transactions are public as transactions; the wallet's proofs reveal nothing about your keys.",
      'Some sends must also make public the coins that pay for them: a rule of the network for coins received up to block 40,300 on Mainnet. Such a send shows how much each of those coins holds, which of your addresses received it and where in the chain it came from, so anyone can link the payment to the ones that funded it. The recipient and the amount you send stay private. The Send screen says so and asks before such a send goes out.',
      "The change from each of your sends goes to a new key each time, one the app does not give out as an address, and is announced the same way. So the change does not link your sends to each other, or to payments made to your addresses. In the rare case that no such key is free, two sends share one, or the change goes to your Standard main address instead. Earlier versions of the app sent all change there, so sends made with them stay linked to each other and to payments made to that address. Each transaction's fee and time are public too.",
      'A View-only address, if you hand one out, lets its holder see every payment it receives. The Receive screen says so beside it. The app keeps a list of the View-only addresses you gave out, so that no change goes to one. A restore from the seed phrase alone does not bring that list back (a backup file does): change can then go to an address you gave out that nobody has paid yet, and its holder sees that change.',
      "The viewing key of a Standard or Short address, if you hand it out, does the same for that address, and an address's receiver preimage also shows its holder when the coins paid to it are spent. The app shows the two only after your password, and they leave this device only if you give them to someone.",
      'A Short address, if a future quantum computer learns it, would let its owner see every payment made to it, though never spend them. The Receive screen says so too.',
    ],
  },
  {
    title: 'What this app does not do',
    paragraphs: [
      'No analytics, no telemetry, no crash reporting, no advertising, no cookies for tracking. The Diagnostics and Report a problem pages show you facts about this device, the node\'s address, and how the last sync and the last failed send went; they send them nowhere, and copy them only when you ask.',
      'The camera, when you scan a code, is read on the device; no frame leaves it. The clipboard is written only when you copy something, and other apps can read it, so clear it after copying your seed phrase. The app never reads the clipboard by itself: it sees only what you paste, into a field or, as an image, into the scanner' +
        (NATIVE ? '.' : ', and the site tells the browser to refuse it clipboard reads altogether.'),
      ANDROID
        ? "Fingerprint unlock uses a key made in the phone's secure hardware, which never leaves it and which Android erases when a fingerprint is added. The app is told only whether the finger matched. Removing a wallet, or turning fingerprint unlock off, deletes its key."
        : "Passkeys are made and kept by your device or its platform account, under that platform's own rules, and the platform may sync them; yours is listed there as Abyss followed by the wallet's network, such as Abyss (main), or as Neptune Vault if it was made before the app was renamed. The app keeps only the passkey's id and a key that is useless without it. Removing a wallet does not delete its passkey: delete it in your device's password settings.",
      ...(ANDROID ? ['Connect through Tor, when it is on, sends every request the app makes through the Orbot app, so the node and the price sites do not see your internet address. With Orbot off, nothing is sent. Links you open go to your browser, without Tor.'] : []),
    ],
  },
  {
    title: 'Your choices',
    paragraphs: [
      "You choose the node, and can run your own. You choose how to restore or rescan: Fast, which is preselected, tells the node which payments are yours; Private downloads the blocks and tells it nothing about your coins. You choose what goes into a payment request. Backup files are yours: written where you save them and never uploaded. The seed phrase, contacts, address names, the addresses you have given out, who each send paid with its amounts and fee, your notes, and your categories, budget and savings goal in them are encrypted with your password. Without it, anyone holding a file can still read its network, start block and date, and the file's name says the wallet's name and network. History can also be exported as a spreadsheet, and so can your contacts. Those files are yours too, written where you save them and never uploaded, but they are not encrypted: anyone holding one can read the payments in it, with the addresses, the amounts and your notes, or the names and addresses of your contacts.",
      'This statement describes the app as published under this version. If a later version changes what leaves the device, this page changes with it, and the date above moves.',
    ],
  },
];
