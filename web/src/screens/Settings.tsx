// Settings: a short list, each row with its current value, and a page for
// each row with its explanations. Backup, lock and passkey, the node with
// its connectivity check, rescan and diagnostics (a page of its own),
// appearance, currency, about (with its pages: report a problem, privacy,
// open-source licences), removal.

import { Anchor, Button, Checkbox, Divider, Group, Kbd, Paper, Select, Stack, Switch, Text, TextInput, Title, UnstyledButton, useMantineColorScheme } from '@mantine/core';
import {
  IconAdjustmentsHorizontal,
  IconChevronLeft,
  IconChevronRight,
  IconCircleHalf2,
  IconCoin,
  IconDownload,
  IconExternalLink,
  IconFingerprint,
  IconInfoCircle,
  IconKey,
  IconLock,
  IconPencil,
  IconShield,
  IconTrash,
  IconUsers,
  type TablerIcon,
} from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';

import { Sheet } from '../components/Sheet';
import { crossFade } from '../app/screenTransition';
import { Logo } from '../components/Logo';
import { BACKGROUND_LOCK_CHOICES_MS, backgroundLockOf, LOCK_CHOICES_MS, lockTimeoutOf } from '../app/accounts';
import { formatNau, NAU_PER_COIN, showBlock, showNau, useApp } from '../app/AppContext';
import { errorText } from '../app/errorText';
import { nextJoin } from '../app/joinCoins';
import { NewPasswordFields, newPasswordOk } from '../components/NewPasswordFields';
import { LANG, YOURSELF, chooseLang, t } from '../i18n/translate';
import { Caution, Done, ErrorLine, Info } from '../components/Notice';
import { ANDROID, DESKTOP, NATIVE } from '../app/platform';
import { SETTINGS_SPLIT, useLayout } from '../app/layout';
import { installState, onInstallChange, promptInstall, type InstallState } from '../app/install';
import { LINKS } from '../app/links';
import { confirmsSends, DEFAULT_NODE_URLS, offeredNetworks, requestPersistentStorage, showsTestNetworks, shownWallets, walletName, type AccountRecord, type ContactRecord, type HistoryRecord } from '../storage/db';
import { abbreviateAddress } from '../util/address';
import { WrongPasswordError } from '../storage/envelope';
import { StartBlockPicker, type StartLookup } from '../components/StartBlockPicker';
import { MethodChoice } from '../components/MethodChoice';
import { CopyWords, WordGrid } from '../components/WordGrid';
import { Spoken } from '../components/Spoken';
import { PartsSheet } from '../components/RecoveryParts';
import { PasswordField } from '../components/PasswordField';
import { ContactsPanel } from './Contacts';
import { DeviceDetails } from './Diagnostics';
import { PrivacyStatement } from './Privacy';
import { ThirdPartyLicences } from './Licences';
import { usePendingSends } from '../app/pending';
import { isCancellation } from '../app/passkey';
import { CLIPBOARD_RISK, FAST_SCAN, INSTALL_BENEFITS, MONTH_WHY, NOT_DURING_SEND, PASSKEY_NAME, PASSKEY_UNLOCK } from '../app/words';
import { FIAT_CURRENCIES, FIAT_LABELS, formatFiat, isFiatCurrency } from '../util/fiat';
import { useQuote } from '../app/price';
import { NETWORK_LABELS } from '../util/network';
import { DEEP_SCAN_LOOKAHEAD, SCAN_LOOKAHEAD, type CheckedChain } from '../backend/types';
import { formatDate, formatTime, timeAgo } from '../util/time';
import { showInt } from '../util/format';

// One inline form open at a time: opening one (a new password, a passkey,
// turning send confirmation off) closes any other, so the page shows one
// main button at a time, as every step elsewhere does.
type FormKey = 'password' | 'passkey' | 'confirm-sends';
const OpenFormContext = createContext<{ open: FormKey | null; setOpen: Dispatch<SetStateAction<FormKey | null>> }>({ open: null, setOpen: () => undefined });
function useOpenForm(key: FormKey): [boolean, (on: boolean) => void] {
  const { open, setOpen } = useContext(OpenFormContext);
  const set = useCallback((on: boolean) => setOpen((current) => (on ? key : current === key ? null : current)), [key, setOpen]);
  return [open === key, set];
}

// Settings is a short list, each row with its current value; a row opens
// its page, where its explanations are, so each is read only by someone
// changing that setting. On a wide window the list and the open page sit
// side by side.
type SectionKey = 'backup' | 'security' | 'contacts' | 'name' | 'autolock' | 'appearance' | 'currency' | 'advanced' | 'about' | 'remove' | 'diagnostics' | 'report' | 'privacy' | 'licences';
const SECTION_TITLES: Record<SectionKey, string> = {
  backup: 'Backup',
  security: 'Security',
  contacts: 'Contacts',
  name: 'Name',
  autolock: 'Auto-lock',
  appearance: 'Appearance',
  currency: 'Currency',
  advanced: 'Advanced',
  about: 'About',
  remove: 'Remove wallet',
  diagnostics: 'Diagnostics',
  report: 'Report a problem',
  privacy: 'Privacy statement',
  licences: 'Open-source licences',
};
const SECTION_ICONS: Partial<Record<SectionKey, TablerIcon>> = {
  backup: IconKey,
  security: IconShield,
  contacts: IconUsers,
  name: IconPencil,
  autolock: IconLock,
  appearance: IconCircleHalf2,
  currency: IconCoin,
  advanced: IconAdjustmentsHorizontal,
  about: IconInfoCircle,
  remove: IconTrash,
};
// Pages reached from another page rather than from the list: their way
// back is to that page, and on a wide window the list beside them marks it.
const PARENT_OF: Partial<Record<SectionKey, SectionKey>> = { diagnostics: 'advanced', report: 'about', privacy: 'about', licences: 'about' };
/** A node's address as the list shows it: its host, or a path on this site as written. */
function nodeHost(url: string): string {
  if (url.startsWith('/')) return url;
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * One item of a Settings page: its name, then its sentence and its own
 * button, 6 px apart, so each button is plainly the one its sentence
 * explains. Items are set apart by the list's hairline (global.css). The
 * name is a heading under the page's, so a screen reader can move from
 * item to item.
 */
function SettingItem({ name, children, id, className }: { name?: ReactNode; children: ReactNode; id?: string; className?: string }) {
  return (
    <div className={className ? `vault-setting-item ${className}` : 'vault-setting-item'} id={id}>
      {name && (
        <Text component="h3" size="sm" fw={600}>
          {name}
        </Text>
      )}
      {children}
    </div>
  );
}

/**
 * A link as a row of a list, as the Settings list's rows are: a page of
 * Settings with a chevron, a website with an arrow out of its box, and
 * the same said in words to a screen reader.
 */
function LinkRow({ to, href, children }: { to?: string; href?: string; children: ReactNode }) {
  const label = <span className="vault-settings-row-label">{children}</span>;
  return to ? (
    <Link to={to} className="vault-settings-row">
      {label}
      <IconChevronRight size={16} aria-hidden className="vault-settings-row-chevron" />
    </Link>
  ) : (
    <a href={href} target="_blank" rel="noreferrer" className="vault-settings-row">
      <span className="vault-settings-row-text">
        {label}
        {/* Where it goes, before it is tapped: the address itself, which is
            what tells a real site from a look-alike. */}
        <span className="vault-settings-row-value">{shownAddress(href ?? '')}</span>
      </span>
      <IconExternalLink size={16} aria-hidden className="vault-settings-row-chevron" />
      <span className="sr-only"> (opens outside the app)</span>
    </a>
  );
}

/** Link rows under a small label, as the Settings list groups its rows. */
function LinkGroup({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="vault-settings-group">
      <div id={id} className="vault-group-label vault-settings-group-label">
        {label}
      </div>
      <Paper p={0} className="vault-link-rows">
        {children}
      </Paper>
    </div>
  );
}

/** A web address as people read it: the host and the path, without the scheme or a closing slash. */
function shownAddress(href: string): string {
  try {
    const url = new URL(href);
    return (url.host + url.pathname).replace(/\/$/, '');
  } catch {
    return href;
  }
}

/** A row's label and its page's title; removal names the wallet it removes. */
const titleOf = (key: SectionKey, account: AccountRecord | null): string => (key === 'remove' && account ? `Remove ${walletName(account)}` : SECTION_TITLES[key]);
const isSection = (key: string | undefined): key is SectionKey => key !== undefined && Object.hasOwn(SECTION_TITLES, key);
/** A Settings page's own title, as its heading reads, for the window's title; null for no page. */
export const settingsPageTitle = (section: string | undefined, account: AccountRecord | null): string | null => (isSection(section) ? titleOf(section, account) : null);

// A page changed a value the list shows (the lock time, the currency): the
// list beside it on a wide window shows the new one.
const SettingsChangedContext = createContext<() => void>(() => undefined);

export function Settings() {
  const { services, account } = useApp();
  const { section } = useParams<{ section?: string }>();
  const navigate = useNavigate();
  // A page opened from elsewhere (Home's backup reminder or status line,
  // Send's contact picker or node notice) leads back there: the detour
  // returns to the task it interrupted.
  const from = (useLocation().state as { from?: string } | null)?.from;
  const cameFrom = from === 'send' ? 'Send' : from === 'home' ? 'Home' : null;
  // Side by side from here: a list of 360 px and a page of 600 px or so.
  const wide = useLayout(SETTINGS_SPLIT);
  const [revision, setRevision] = useState(0);
  const changed = useCallback(() => setRevision((n) => n + 1), []);
  if (section !== undefined && !isSection(section)) return <Navigate to="/settings" replace />;
  const current: SectionKey | null = isSection(section) ? section : wide ? 'backup' : null;
  const parent = current !== null ? PARENT_OF[current] : undefined;
  const list = <SettingsList current={parent ?? current} revision={revision} lockMinutes={Math.round(lockTimeoutOf(services.settings.lockTimeoutMs) / 60_000)} currency={services.settings.fiatCurrency} />;
  if (!current) {
    return (
      <Stack gap="md">
        <Title order={2} className="sr-only">
          Settings
        </Title>
        {list}
      </Stack>
    );
  }
  const page = (
    <Stack gap="md" className="vault-settings-page">
      {cameFrom ? (
        <UnstyledButton onClick={() => navigate(-1)} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start vault-back-link">
          <IconChevronLeft size={16} aria-hidden />
          <span className="sr-only">Back to </span>
          {cameFrom}
        </UnstyledButton>
      ) : parent ? (
        <UnstyledButton component={Link} to={`/settings/${parent}`} c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start vault-back-link">
          <IconChevronLeft size={16} aria-hidden />
          <span className="sr-only">Back to </span>
          {SECTION_TITLES[parent]}
        </UnstyledButton>
      ) : (
        !wide && (
          <UnstyledButton component={Link} to="/settings" c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start vault-back-link">
            <IconChevronLeft size={16} aria-hidden />
            <span className="sr-only">Back to </span>
            Settings
          </UnstyledButton>
        )
      )}
      <Title order={2}>
        <bdi>{t(titleOf(current, account))}</bdi>
      </Title>
      {/* A new page for each section, so what one page was doing is not carried to the next. */}
      <SettingsSections key={current} section={current} />
    </Stack>
  );
  return (
    <SettingsChangedContext.Provider value={changed}>
      {wide ? (
        <div className="vault-settings-split">
          {list}
          {page}
        </div>
      ) : (
        page
      )}
    </SettingsChangedContext.Provider>
  );
}

/**
 * The sections as rows, each with its current value, in two groups by
 * where they apply: the open wallet, named, since each wallet has its own
 * password, passkey, send confirmation, backup and contacts and wallets
 * are switched from the header; and the app, shared by every wallet on
 * this device, auto-lock included: it is how long the app stays open when
 * left alone, and only one wallet is ever open. Backup comes first (it carries the warning when nothing is
 * saved), expert rows come last, and removal stands alone, naming what goes.
 */
function SettingsList({ current, revision, lockMinutes, currency }: { current: SectionKey | null; revision: number; lockMinutes: number; currency: string | undefined }) {
  const { services, account } = useApp();
  const { colorScheme } = useMantineColorScheme();
  const [contacts, setContacts] = useState<number | null>(null);
  useEffect(() => {
    if (account) void services.contacts.list(account.id).then((list) => setContacts(list.length), () => setContacts(null));
    // Counted again when a page says a value the list shows has changed.
  }, [services, account, revision]);
  const backedUp = Boolean(account?.lastBackupAt || account?.backupConfirmed);
  const backup = account?.lastBackupAt ? `File saved ${formatDate(account.lastBackupAt)}` : account?.backupConfirmed ? 'Seed phrase written down' : 'Not backed up';
  // Every value is a current state: the node in use, not what the page holds.
  const nodeUrl = services.settings.nodeUrls[services.settings.network] ?? '';
  const node = !nodeUrl || nodeUrl === DEFAULT_NODE_URLS[services.settings.network] ? 'Default node' : nodeHost(nodeUrl);
  const row = (key: SectionKey, value: string, tone?: 'warn' | 'danger') => {
    const Icon = SECTION_ICONS[key];
    return (
      <Link key={key} to={`/settings/${key}`} className={`vault-settings-row${current === key ? ' current' : ''}${tone === 'danger' ? ' danger' : ''}`} aria-current={current === key ? 'page' : undefined}>
        {Icon && <Icon size={16} aria-hidden className="vault-settings-row-icon" data-tile={key} />}
        <span className="vault-settings-row-text">
          <span className="vault-settings-row-label">
            <bdi>{t(titleOf(key, account))}</bdi>
          </span>
          {value && (
            <span className={`vault-settings-row-value${tone === 'warn' ? ' warn' : ''}`}>
              <bdi>{typeof value === 'string' ? t(value) : value}</bdi>
            </span>
          )}
        </span>
        <IconChevronRight size={16} aria-hidden className="vault-settings-row-chevron" />
      </Link>
    );
  };
  return (
    <nav aria-label="Settings" className="vault-settings-list">
      {/* A named group, not a heading: the page's own title stays its first heading. */}
      <div role="group" aria-labelledby="settings-group-wallet" className="vault-settings-group">
        <div id="settings-group-wallet" className="vault-group-label vault-settings-group-label">
          This wallet
        </div>
        <Paper p={0}>
          {row('backup', backup, backedUp ? undefined : 'warn')}
          {row('security', !account || confirmsSends(account) ? 'Asked before each send' : 'Sends without asking', !account || confirmsSends(account) ? undefined : 'warn')}
          {row('contacts', contacts === null ? '' : contacts === 0 ? 'None' : contacts === 1 ? '1 contact' : `${showInt(contacts)} contacts`)}
          {row('name', account ? walletName(account) : '')}
        </Paper>
      </div>
      <div role="group" aria-labelledby="settings-group-app" className="vault-settings-group">
        <div id="settings-group-app" className="vault-group-label vault-settings-group-label">
          App
        </div>
        <Paper p={0}>
          {row('autolock', `After ${lockMinutes} min`)}
          {row('appearance', colorScheme === 'dark' ? 'Dark' : colorScheme === 'light' ? 'Light' : 'System')}
          {/* The code as it is written, in capitals, as the currency menu shows it ("Euro (EUR)"). */}
          {row('currency', currency ? currency.toUpperCase() : 'Off')}
          {row('advanced', node)}
          {row('about', `Version ${__APP_VERSION__}`)}
        </Paper>
      </div>
      <Paper p={0}>{row('remove', '', 'danger')}</Paper>
    </nav>
  );
}

function SettingsSections({ section }: { section: SectionKey }) {
  const { services, account, network, refresh, sendJob, sync, lastSyncedAt } = useApp();
  const sending = Boolean(sendJob && !sendJob.done);
  // A saved node shows in the list beside this page at once.
  const changed = useContext(SettingsChangedContext);
  // Testnet and Regtest are for developers and testers: offered in setup and
  // the wallet menu once asked for here. Without it new wallets go on
  // Mainnet, and the menu keeps a test network only while a wallet of this
  // device is on it (offeredNetworks), so that wallet stays reachable.
  const [testNets, setTestNets] = useState(services.settings.developerNetworks === true);
  const [allAccounts, setAllAccounts] = useState<AccountRecord[]>([]);
  useEffect(() => {
    void services.db.getAll('accounts').then((all) => setAllAccounts(shownWallets(all, account)), () => undefined);
  }, [services, account]);
  const testNetsShown = showsTestNetworks({ developerNetworks: testNets, network }, allAccounts);
  const kept = offeredNetworks({ network }, allAccounts).filter((n) => n !== 'main');
  const testNetsWhy = testNets || kept.length === 0 ? null : `${kept.map((n) => NETWORK_LABELS[n]).join(' and ')} ${kept.length === 1 ? 'stays' : 'stay'} in the menu while this device has ${kept.length === 1 ? 'a wallet on it' : 'wallets on them'}.`;
  const [trials, setTrials] = useState(services.settings.realTrials === true);
  const toggleTestNets = (on: boolean) => {
    setTestNets(on);
    void services.updateSettings({ developerNetworks: on });
  };
  const lastBackup = account?.lastBackupAt ? formatDate(account.lastBackupAt) : null;
  const [passwordChangedAt, setPasswordChangedAt] = useState<number | null>(null);
  useEffect(() => {
    if (!account) return;
    void services.accounts.passwordChangedAt(account.id).then(setPasswordChangedAt, () => setPasswordChangedAt(null));
  }, [services, account]);
  const [nodeUrl, setNodeUrl] = useState(services.settings.nodeUrls[network] ?? '');
  const [probe, setProbe] = useState<{ ok: boolean; text: string; at?: number } | null>(services.settings.nodeProbe?.[network] ?? null);
  const [phrase, setPhrase] = useState<string[] | null>(null);
  // What the last export came to, shown under its button: a file saved, or not.
  const [message, setMessage] = useState<{ done: boolean; text: string } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  // Home's rescan hint links to /settings/advanced#rescan: the rescan is
  // brought into view, with focus on its button. After a frame, since the
  // app scrolls every new screen to its top once this screen has mounted.
  const { hash } = useLocation();
  useEffect(() => {
    if (hash !== '#rescan' && hash !== '#chain') return;
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(hash.slice(1));
      target?.scrollIntoView({ block: 'start' });
      target?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [hash]);

  // Saving is explicit; the test result is kept per network.
  const [testing, setTesting] = useState(false);
  // A message about the node says where the node is set. On that page itself it need not.
  const onThisPage = (message: string) => message.split(' in Settings, Advanced').join('');
  // A node URL is looked at, then asked two things: whether it answers,
  // and which network it runs. Only a URL that passes is ever saved, since
  // a saved URL is used at once, by the sync, for this wallet.
  const testNode = async (): Promise<boolean> => {
    setTesting(true);
    setProbe({ ok: true, text: 'Testing…' });
    let result: { ok: boolean; text: string; at: number };
    try {
      const { NodeClient, nodeNetworkLabel, nodeUrlProblem } = await import('../node/rpc');
      const problem = nodeUrlProblem(nodeUrl, network);
      if (problem) throw new Error(problem);
      const node = new NodeClient(nodeUrl.trim());
      const height = await node.probe();
      const theirs = await node.network();
      if (theirs !== null && !(theirs === network || (network === 'testnet' && theirs.startsWith('testnet')))) {
        throw new Error(`This node runs ${nodeNetworkLabel(theirs)}, and the wallet is on ${NETWORK_LABELS[network]}.`);
      }
      result = { ok: true, text: `Connected · block ${showBlock(height)}`, at: Date.now() };
    } catch (e) {
      result = { ok: false, text: onThisPage(errorText(e)), at: Date.now() };
    }
    setProbe(result);
    setTesting(false);
    // Remembered for the next visit only when it is about the node in use:
    // a failed try of some other URL says nothing about that one.
    if (nodeUrl.trim() === (services.settings.nodeUrls[network] ?? '')) await services.updateSettings({ nodeProbe: { ...services.settings.nodeProbe, [network]: result } });
    return result.ok;
  };

  const savedUrl = services.settings.nodeUrls[network] ?? '';
  const dirty = nodeUrl.trim() !== savedUrl;
  // What the line under the URL says: the last test, or the last sync when
  // that is newer, so it does not go on saying "Connected" about a node
  // that has stopped answering since.
  const fromSync: { ok: boolean; text: string; at?: number } | null =
    dirty || !sync
      ? null
      : sync.phase === 'done'
        ? { ok: true, text: `Connected · block ${showBlock(sync.syncedHeight)}`, at: lastSyncedAt ?? undefined }
        : sync.phase === 'error' && sync.nodeDown
          ? { ok: false, text: onThisPage(sync.message ?? 'The node is not answering.') }
          : null;
  const shown = testing || !fromSync || (probe?.at && fromSync.at && probe.at > fromSync.at) ? probe : fromSync;
  const nodeSaid = (
    <>
      <Spoken text={shown?.text} />
      {shown?.at && shown.text !== 'Testing…' ? ` · checked ${formatTime(shown.at)}` : ''}
    </>
  );
  // The way back after trying another node: it fills the field, and the
  // button then tests it before it is saved, like any other URL.
  const defaultUrl = DEFAULT_NODE_URLS[network];
  const offerDefault = Boolean(defaultUrl && savedUrl !== defaultUrl && nodeUrl.trim() !== defaultUrl);
  const saveAndTestNode = async () => {
    if (!(await testNode())) {
      setProbe((p) => (p ? { ...p, text: `Not saved. ${p.text}` } : p));
      return;
    }
    await services.updateSettings({
      nodeUrls: { ...services.settings.nodeUrls, [network]: nodeUrl.trim() },
      nodeProbe: { ...services.settings.nodeProbe, [network]: { ok: true, text: 'Connected when it was saved', at: Date.now() } },
    });
    changed();
  };

  // The backup file's contacts are encrypted and the rest of it is sealed
  // against changes, under a key only the password opens: so the export
  // asks for it, unlocked or not.
  const [exportAsking, setExportAsking] = useState(false);
  const [partsOpen, setPartsOpen] = useState(false);
  const [exportPassword, setExportPassword] = useState('');
  const [exportPasswordError, setExportPasswordError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const askExport = () => {
    setExportPassword('');
    setExportPasswordError(null);
    setExportAsking(true);
  };
  const exportBackup = async () => {
    if (!account) return;
    let file;
    setExporting(true);
    try {
      file = await services.accounts.exportFile(account.id, exportPassword);
    } catch (e) {
      if (e instanceof WrongPasswordError) {
        setExportPasswordError('Wrong password. Try again.');
        return;
      }
      setExportAsking(false);
      setMessage(null);
      setExportError(errorText(e));
      return;
    } finally {
      setExportPassword('');
      setExporting(false);
    }
    setExportAsking(false);
    setExportError(null);
    const slug = walletName(account).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const today = new Date();
    const localDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const fileName = `abyss-${account.network}-${slug}-${localDate}.json`;
    const text = JSON.stringify(file, null, 2);
    if (NATIVE) {
      // The system's Save dialog: the person chooses where it goes, and hears where it went.
      try {
        const { saveFile } = await import('../backend/native/appClient');
        const saved = await saveFile(fileName, text, services.accounts);
        if (!saved) {
          setMessage({ done: false, text: 'Not saved. Export it again when you are ready.' });
          return;
        }
        // Only a file that was written counts as a backup: the dialog says so, unlike a browser download.
        await services.accounts.markBackedUp(account.id, file.exportedAt);
        await refresh();
        setMessage({ done: true, text: `Backup file saved to ${saved}. It is encrypted with your password.` });
      } catch (e) {
        setMessage(null);
        setExportError(errorText(e));
      }
      return;
    }
    await services.accounts.markBackedUp(account.id, file.exportedAt);
    await refresh();
    setMessage({ done: true, text: 'Backup file ready, encrypted with your password.' });
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Showing the phrase asks for the password again: an unlocked wallet may
  // be in someone else's hand, and the phrase is the whole wallet, for good.
  // It is dropped from this screen on hide, after a minute at most, and as
  // soon as the app goes to the background or this screen is left.
  const PHRASE_SECONDS = 60;
  const [phraseLeft, setPhraseLeft] = useState(PHRASE_SECONDS);
  const [asking, setAsking] = useState(false);
  const [revealPassword, setRevealPassword] = useState('');
  const [revealError, setRevealError] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const togglePhrase = () => {
    if (phrase) {
      setPhrase(null);
      return;
    }
    setRevealPassword('');
    setRevealError(null);
    setAsking(true);
  };
  const reveal = async () => {
    if (!account) return;
    setRevealing(true);
    setRevealError(null);
    try {
      setPhrase(await services.accounts.revealPhrase(account.id, revealPassword));
      setAsking(false);
    } catch (e) {
      setRevealError(e instanceof WrongPasswordError ? 'Wrong password. Try again.' : errorText(e));
    } finally {
      setRevealPassword('');
      setRevealing(false);
    }
  };
  useEffect(() => {
    if (!phrase) return;
    setPhraseLeft(PHRASE_SECONDS);
    const tick = setInterval(() => setPhraseLeft((n) => n - 1), 1000);
    const onVisibility = () => {
      if (document.hidden) setPhrase(null);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [phrase]);
  useEffect(() => {
    if (phrase && phraseLeft <= 0) setPhrase(null);
  }, [phrase, phraseLeft]);
  // The month to write down with the phrase: the date of the block this
  // wallet's scan starts at, or when it was made while that block is not
  // known yet. None for a wallet that looks at the whole chain (a scan from
  // the first block, a restore through the node's coin index): its start
  // says nothing about when its payments began.
  const [startMs, setStartMs] = useState<number | null>(null);
  useEffect(() => {
    setStartMs(null);
    if (!phrase || !account || account.restore === 'fast' || account.restoredAt || account.birthdayHeight === 1) return;
    if (account.birthdayHeight === 0) {
      setStartMs(account.createdAt);
      return;
    }
    let live = true;
    void services
      .node()
      .blockHeaderAt(account.birthdayHeight)
      .then(
        (h) => live && setStartMs(h?.timestamp ?? null),
        () => {},
      );
    return () => {
      live = false;
    };
  }, [phrase, account, services]);

  // Without persistent storage the browser may evict the wallet's data when
  // space runs low. The first request happens at start-up; this one is the
  // person's, which browsers weigh more.
  const [persistent, setPersistent] = useState(services.persistent);
  const [persistAsked, setPersistAsked] = useState(false);
  const [openForm, setOpenForm] = useState<FormKey | null>(null);
  const openFormValue = useMemo(() => ({ open: openForm, setOpen: setOpenForm }), [openForm]);
  const requestPersistent = async () => {
    const granted = await requestPersistentStorage();
    services.persistent = granted;
    setPersistent(granted);
    setPersistAsked(true);
  };

  return (
    <OpenFormContext.Provider value={openFormValue}>
      {section === 'contacts' && <ContactsPanel onChanged={changed} />}
      {section === 'name' && <WalletCard />}
      {section === 'backup' && (
        <Paper>
          {/* The answer to "am I backed up?" first: the two backups, each
              with its state and its one button; then, in a browser, the one
              thing that can still lose the wallet. */}
          <div className="vault-setting-items">
            <SettingItem name="Seed phrase">
              <Text size="sm" c="dimmed">
                {account?.backupConfirmed ? 'Checked at setup. Brings back your coins.' : 'Not checked yet. Brings back your coins.'}
              </Text>
              <Button variant="light" onClick={togglePhrase} disabled={!account} aria-label={phrase ? 'Hide seed phrase' : 'Show seed phrase'}>
                {phrase ? 'Hide' : 'Show'}
              </Button>
              {phrase && (
                <Stack gap="xs" mt="xs" w="100%">
                  <WordGrid words={phrase} month={startMs ?? undefined} />
                  {/* The button, then what copying means, beneath it, as on the setup step. */}
                  <Stack gap={6} align="flex-start">
                    <CopyWords words={phrase} />
                    <Text size="sm" c="dimmed">
                      {CLIPBOARD_RISK}
                    </Text>
                  </Stack>
                  {startMs !== null && (
                    <Text size="sm" c="dimmed">
                      {MONTH_WHY}
                    </Text>
                  )}
                  <Text size="sm" c="dimmed" aria-live="off">
                    Hidden again in {Math.max(0, phraseLeft)} s, or when you leave this screen.
                  </Text>
                  <UnstyledButton c="var(--v-accent-text)" fz="sm" className="vault-tap-link vault-tap-link-start" onClick={() => setPhraseLeft((n) => n + PHRASE_SECONDS)}>
                    Keep showing
                  </UnstyledButton>
                  <div className="sr-only" role="status">
                    {phraseLeft <= 20 && phraseLeft > 0 ? 'The seed phrase hides in 20 seconds. Keep showing adds a minute.' : ''}
                  </div>
                </Stack>
              )}
            </SettingItem>
            <SettingItem name="Recovery parts">
              <Text size="sm" c="dimmed">
                Your seed phrase in parts for people you trust: some of them together bring the wallet back.
              </Text>
              <Button variant="light" onClick={() => setPartsOpen(true)} disabled={!account} aria-label="Make or check recovery parts">
                Open
              </Button>
            </SettingItem>
            <SettingItem name="Backup file">
              <Text size="sm" c="dimmed">
                {lastBackup ? `Saved ${lastBackup}.` : 'None saved yet.'} Also brings back the wallet&apos;s name, contacts, address names, who each send paid with its note, and your notes on payments received.
              </Text>
              {/* After a password change the saved file still opens with the old password, until a new one is saved. */}
              {account?.lastBackupAt && passwordChangedAt !== null && passwordChangedAt > account.lastBackupAt && (
                <Caution>The password changed on {formatDate(passwordChangedAt)}, after this file was saved, so it still opens with the old password. Export a new one if you keep one.</Caution>
              )}
              <Button variant="light" leftSection={<IconDownload size={16} />} onClick={askExport} disabled={!account} aria-label="Export backup file">
                Export
              </Button>
              {message &&
                (message.done ? (
                  <Done onClose={() => setMessage(null)} focusOnMount>
                    {message.text}
                  </Done>
                ) : (
                  <Info onClose={() => setMessage(null)} focusOnMount>
                    {message.text}
                  </Info>
                ))}
              {exportError && <ErrorLine onClose={() => setExportError(null)}>Could not make the backup file: {exportError}</ErrorLine>}
            </SettingItem>
            {!NATIVE && (
              <SettingItem>
                {persistent ? (
                  <Text size="sm" c="dimmed">
                    The browser keeps this wallet's data; clearing site data still deletes it.
                  </Text>
                ) : (
                  <Caution>
                    <span>The browser may delete this wallet when space runs low; installing the app usually stops that.</span>
                    <Group mt={4} gap="sm" align="center">
                      {installState().kind === 'promptable' ? (
                        <Button variant="light" size="compact-sm" className="vault-tap" onClick={() => void promptInstall()}>
                          Install app
                        </Button>
                      ) : (
                        <Button variant="light" size="compact-sm" className="vault-tap" onClick={() => void requestPersistent()}>
                          Ask the browser again
                        </Button>
                      )}
                      {/* Always there, so the answer is announced as it comes. */}
                      <Text size="sm" c="dimmed" role="status">
                        {persistAsked ? 'The browser said no again.' : ''}
                      </Text>
                    </Group>
                  </Caution>
                )}
              </SettingItem>
            )}
          </div>
            <PartsSheet opened={partsOpen} onClose={() => setPartsOpen(false)} />
            <Sheet opened={exportAsking} onClose={() => setExportAsking(false)} title="Export backup file">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void exportBackup();
                }}
              >
                <Stack>
                  <Text size="sm">The file restores this wallet, its name, its contacts, its address names, who each send paid with its note, and your notes on payments received. It is encrypted with this password, which you will need to open it, and any change to it is detected. Keep it somewhere safe.</Text>
                  <PasswordField label="Password" value={exportPassword} onChange={(e) => setExportPassword(e.currentTarget.value)} error={exportPasswordError} errorProps={{ role: 'alert' }} autoComplete="current-password" data-autofocus />
                  <Group grow>
                    <Button variant="default" onClick={() => setExportAsking(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" loading={exporting} disabled={exportPassword === ''}>
                      Export
                    </Button>
                  </Group>
                </Stack>
              </form>
            </Sheet>
            <Sheet opened={asking} onClose={() => setAsking(false)} title="Show the seed phrase">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void reveal();
                }}
              >
                <Stack>
                  <Text size="sm">Anyone who sees these words can take everything in this wallet, from anywhere, for good. Make sure nobody is watching the screen.</Text>
                  <PasswordField label="Password" value={revealPassword} onChange={(e) => setRevealPassword(e.currentTarget.value)} error={revealError} errorProps={{ role: 'alert' }} autoComplete="current-password" data-autofocus />
                  <Group grow>
                    <Button variant="default" onClick={() => setAsking(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" loading={revealing} disabled={revealPassword === ''}>
                      Show
                    </Button>
                  </Group>
                </Stack>
              </form>
            </Sheet>
        </Paper>
      )}
      {/* Named items, the everyday one first: unlocking, then the password,
          then what each send asks for. */}
      {section === 'security' && (
        <Paper>
          <div className="vault-setting-items">
            <PasskeyCard />
            <ChangePassword />
            <ConfirmSendsSetting />
            <DuressCard />
          </div>
        </Paper>
      )}
      {section === 'autolock' && (
        <Paper>
          <Stack>
            <AutoLockSetting />
            {/* Not during a send: a lock takes the keys the send is using, and it would end without a word. */}
            <Stack gap={6} align="flex-start">
              <Button variant="light" onClick={() => void services.accounts.lock()} disabled={sending}>
                Lock wallet
              </Button>
              {sending && (
                <Text size="sm" c="dimmed">
                  {NOT_DURING_SEND}
                </Text>
              )}
            </Stack>
          </Stack>
        </Paper>
      )}
      {/* Three named items. The node: its address, how it answers, and a
          button only when there is something to do (an edit to test and save,
          a failure to try again); Home's Sync checks a node that answers.
          Networks are switched in the wallet menu. Then the rescan, and
          diagnostics, for whoever wants to see how the wallet runs here. */}
      {section === 'advanced' && (
        <Paper>
          <div className="vault-setting-items">
            <SettingItem name="Node">
              <Text size="sm" c="dimmed">
                The node is the server this app asks about the chain and hands your sends to.
              </Text>
              <TextInput
                w="100%"
                label="Node URL"
                description={testNetsShown ? `Used on ${NETWORK_LABELS[network]}; each network has its own.` : undefined}
                value={nodeUrl}
                onChange={(e) => setNodeUrl(e.currentTarget.value)}
                placeholder="https://…"
              />
              {/* Always there, so what the test says as it runs and ends is announced. */}
              <div role="status" className={shown?.text ? undefined : 'sr-only'}>
                {shown && !shown.ok ? (
                  <ErrorLine role="none">{nodeSaid}</ErrorLine>
                ) : (
                  <Text size="sm" c="dimmed">
                    {nodeSaid}
                  </Text>
                )}
              </div>
              {(dirty || testing || (shown && !shown.ok) || offerDefault) && (
                <Group>
                  {(dirty || testing || (shown && !shown.ok)) && (
                    <Button variant={dirty ? 'filled' : 'light'} onClick={() => void (dirty ? saveAndTestNode() : testNode())} loading={testing}>
                      {dirty ? 'Test and save' : 'Try again'}
                    </Button>
                  )}
                  {offerDefault && (
                    <Anchor component="button" type="button" size="sm" className="vault-tap-link" onClick={() => setNodeUrl(defaultUrl)}>
                      Use the default node
                    </Anchor>
                  )}
                </Group>
              )}
            </SettingItem>
            <ChainCheck />
            {ANDROID && <TorSetting onChange={() => void testNode()} />}
            {ANDROID && <WatchSetting />}
            {/* Not about the node: which networks the wallet menu offers. */}
            <SettingItem name="Networks">
              <Switch
                labelPosition="left"
                classNames={SWITCH_ROW}
                label="Developer networks"
                description={`Lets you add wallets on Testnet and Regtest, and switch to them in the wallet menu. For developers and testers.${testNetsWhy ? ` ${testNetsWhy}` : ''}`}
                checked={testNets}
                onChange={(e) => toggleTestNets(e.currentTarget.checked)}
              />
            </SettingItem>
            <SettingItem name="Trials with real NPT">
              <Switch
                labelPosition="left"
                classNames={SWITCH_ROW}
                label="Vaults and names on Mainnet"
                description="For trying them with a few NPT you can afford to lose. Nobody else has checked the rule of the vaults: a mistake in it locks the money for good. A vault holds 5 NPT at most."
                checked={trials}
                onChange={(e) => {
                  setTrials(e.currentTarget.checked);
                  void services.updateSettings({ realTrials: e.currentTarget.checked });
                }}
              />
            </SettingItem>
            <JoinCoinsCard />
            <RescanCard />
            <SettingItem name="Diagnostics">
              <Text size="sm" c="dimmed">
                How this device runs the wallet, the app's version, and how the last proof went.
              </Text>
              <Group>
                <Button variant="light" component={Link} to="/settings/diagnostics">
                  Show diagnostics
                </Button>
              </Group>
            </SettingItem>
          </div>
        </Paper>
      )}
      {section === 'appearance' && (
        <Paper>
          <Stack>
            <AppearanceCard />
            <LanguageField />
          </Stack>
        </Paper>
      )}
      {section === 'currency' && (
        <Paper>
          <Stack>
            <FiatCard />
          </Stack>
        </Paper>
      )}
      {section === 'about' && (
        <Stack gap="md">
          <Paper>
            <Stack gap="md">
              <div className="vault-about-face">
                <Logo kind="stone" size={48} />
                <Text fz="xl" fw={600}>
                  Abyss
                </Text>
                <Text size="sm" c="dimmed">
                  Version {__APP_VERSION__} ({__APP_COMMIT__}), built {formatDate(Date.parse(__APP_BUILT_AT__))}
                </Text>
              </div>
              <Text size="sm" c="dimmed">
                {NATIVE ? 'A Neptune Cash wallet' : 'A Neptune Cash wallet that runs in your browser'}. Your keys stay on this device, and only the node set in Advanced learns about your wallet. Abyss is unofficial and based on Neptune Onyx.
              </Text>
            </Stack>
          </Paper>
          <nav aria-label="About">
            <Stack gap="md">
              <LinkGroup label="Help">
                <LinkRow to="/settings/report">Report a problem</LinkRow>
                <LinkRow href={LINKS.telegram}>Ask on Telegram</LinkRow>
                <LinkRow href={LINKS.forum}>Ask on the forum</LinkRow>
              </LinkGroup>
              <LinkGroup label="Learn more">
                <LinkRow to="/settings/privacy">Privacy statement</LinkRow>
                <LinkRow to="/settings/licences">Open-source licences</LinkRow>
                <LinkRow href={LINKS.neptune}>Official website</LinkRow>
                <LinkRow href={LINKS.project}>Community website</LinkRow>
              </LinkGroup>
            </Stack>
          </nav>
          {(!NATIVE || DESKTOP) && (
            <Paper>
              <Stack>
                {!NATIVE && <InstallCard />}
                {DESKTOP && <Shortcuts />}
              </Stack>
            </Paper>
          )}
        </Stack>
      )}
      {section === 'remove' && <RemoveWalletCard />}
      {section === 'diagnostics' && <DeviceDetails />}
      {section === 'report' && <DeviceDetails report />}
      {section === 'privacy' && <PrivacyStatement />}
      {section === 'licences' && <ThirdPartyLicences />}
    </OpenFormContext.Provider>
  );
}

// How long the wallet may sit idle before it locks, and how soon it locks
// once the app goes to the background: at once unless the person chooses a
// short grace, for copying an address into another app and coming back.
function AutoLockSetting() {
  const { services } = useApp();
  const changed = useContext(SettingsChangedContext);
  const [ms, setMs] = useState(lockTimeoutOf(services.settings.lockTimeoutMs));
  const [background, setBackground] = useState(backgroundLockOf(services.settings.backgroundLockMs));
  return (
    <Stack>
      <Select
        label="Lock after"
        data={LOCK_CHOICES_MS.map((choice) => ({ value: String(choice), label: `${choice / 60_000} ${choice === 60_000 ? 'minute' : 'minutes'} idle` }))}
        value={String(ms)}
        allowDeselect={false}
        onChange={(v) => {
          if (!v) return;
          const next = Number(v);
          setMs(next);
          services.accounts.setLockTimeout(next);
          void services.updateSettings({ lockTimeoutMs: next }).then(changed);
        }}
      />
      <Stack gap={6}>
        <Select
          label={DESKTOP ? 'When the window is minimized' : 'When the app goes to the background'}
          data={BACKGROUND_LOCK_CHOICES_MS.map((choice) => ({ value: String(choice), label: choice === 0 ? 'Lock at once' : choice < 60_000 ? `Lock after ${choice / 1000} seconds` : `Lock after ${choice / 60_000} minutes` }))}
          value={String(background)}
          allowDeselect={false}
          onChange={(v) => {
            if (!v) return;
            const next = Number(v);
            setBackground(next);
            services.accounts.setBackgroundLock(next);
            void services.updateSettings({ backgroundLockMs: next });
          }}
        />
        <Text size="sm" c="dimmed">
          {background === 0
            ? 'Locking at once is the safest. A short wait lets you copy an address into another app and come back without unlocking again.'
            : 'While it waits, anyone who picks up the unlocked device can use the wallet. A send still asks for the password or a ' + PASSKEY_NAME + ' unless you turned that off.'}
        </Text>
      </Stack>
    </Stack>
  );
}

// An on/off setting as phones show one: what it is on the left, the switch
// at the row's end.
const SWITCH_ROW = { body: 'vault-switch-row', labelWrapper: 'vault-switch-text' };

// Each send asks for the password or passkey before it goes out, so an
// unlocked device left alone cannot be emptied. On unless turned off, for
// each wallet. Turning it off is proven the same way, or whoever holds the
// unlocked device could turn it off and then send: the switch stays on
// until then, as in a phone's settings. Turning it on needs nothing.
function ConfirmSendsSetting() {
  const { services, account, refresh } = useApp();
  const on = confirmsSends(account);
  const [asking, setAsking] = useOpenForm('confirm-sends');
  const switchRef = useRef<HTMLInputElement>(null);
  // Proven or not, focus goes back to the switch, which says which it was.
  const close = useCallback(() => {
    setAsking(false);
    switchRef.current?.focus();
  }, [setAsking]);
  return (
    <SettingItem>
      <Switch
        ref={switchRef}
        labelPosition="left"
        classNames={SWITCH_ROW}
        label={`Ask for the password or ${PASSKEY_NAME} before each send`}
        description={on ? 'Asked on the review, before anything leaves this wallet.' : 'Sends from this wallet go out as soon as they are ready. Anyone with the unlocked device can send.'}
        checked={on}
        onChange={(e) => {
          if (!account) return;
          if (!e.currentTarget.checked) setAsking(true);
          else void services.accounts.enableSendConfirmation(account.id).then(() => refresh());
        }}
      />
      {asking && <ConfirmSendsOff onClose={close} />}
    </SettingItem>
  );
}

/**
 * The proof for turning send confirmation off: the passkey where one is set
 * up (its sheet opens by itself, as for a send), the password otherwise and
 * as the fallback.
 */
function ConfirmSendsOff({ onClose }: { onClose: () => void }) {
  const { services, account, refresh } = useApp();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const hasPasskey = Boolean(account?.passkey) && supported === true;
  useEffect(() => {
    void services.accounts.passkeySupported().then(setSupported, () => setSupported(false));
  }, [services]);

  const withPasskey = useCallback(async () => {
    if (!account) return;
    setPasskeyBusy(true);
    setPasskeyError(null);
    try {
      await services.accounts.disableSendConfirmationWithPasskey(account.id);
      await refresh();
      onClose();
    } catch (e) {
      // Closing the system sheet is a choice: the password is there instead.
      if (!isCancellation(e)) setPasskeyError(errorText(e));
      inputRef.current?.focus();
    } finally {
      setPasskeyBusy(false);
    }
  }, [services, account, refresh, onClose]);

  // Once it is known whether a passkey can answer: its sheet opens by
  // itself, the person having just asked; otherwise the field takes focus.
  const started = useRef(false);
  useEffect(() => {
    if (supported === null || started.current) return;
    started.current = true;
    if (hasPasskey) void withPasskey();
    else inputRef.current?.focus();
  }, [supported, hasPasskey, withPasskey]);

  const withPassword = async () => {
    if (!account) return;
    setBusy(true);
    setError(null);
    try {
      await services.accounts.disableSendConfirmation(account.id, password);
      setPassword('');
      await refresh();
      onClose();
    } catch (e) {
      setError(e instanceof WrongPasswordError ? 'Wrong password. Try again.' : errorText(e));
      inputRef.current?.focus();
      inputRef.current?.select();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      aria-label="Stop asking before each send"
      onSubmit={(e) => {
        e.preventDefault();
        void withPassword();
      }}
    >
      <Stack gap="sm" pl={32} pt="xs">
        {hasPasskey && (
          <>
            <Button leftSection={<IconFingerprint size={16} />} loading={passkeyBusy} onClick={() => void withPasskey()}>
              Turn off with {PASSKEY_NAME}
            </Button>
            {passkeyError && <ErrorLine>{passkeyError}</ErrorLine>}
            <Divider label="or use the password" labelPosition="center" />
          </>
        )}
        <PasswordField
          ref={inputRef}
          label="Password"
          value={password}
          onChange={(e) => {
            setPassword(e.currentTarget.value);
            setError(null);
          }}
          error={error}
          errorProps={{ role: 'alert' }}
          autoComplete="current-password"
        />
        <Group grow>
          <Button variant="default" onClick={onClose}>
            Keep it on
          </Button>
          <Button type="submit" variant={hasPasskey ? 'light' : 'filled'} loading={busy} disabled={!password}>
            Turn off
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function ChangePassword() {
  const { services, account } = useApp();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [checked, setChecked] = useState(0);
  const currentRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  // A wrong current password is said at that field; anything else under the buttons.
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useOpenForm('password');
  // The button goes while the form is open: focus goes into the form, and
  // back to the button after; not when another form opening closed this
  // one, since focus is in that form by then.
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (wasOpen.current && !open && lost) buttonRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  const submit = async () => {
    if (!account) return;
    // Pressed early: what is missing is said at its field, which gets the focus.
    if (!current) {
      setCurrentError('Enter the current password');
      currentRef.current?.focus();
      return;
    }
    if (!newPasswordOk(next, again)) {
      setChecked((n) => n + 1);
      return;
    }
    setBusy(true);
    setError(null);
    setCurrentError(null);
    setDone(false);
    try {
      await services.accounts.changePassword(account.id, current, next);
      setCurrent('');
      setNext('');
      setAgain('');
      setDone(true);
      setOpen(false);
    } catch (e) {
      if (e instanceof WrongPasswordError) setCurrentError('Wrong password. Try again.');
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <SettingItem name="Password">
        <Button ref={buttonRef} variant="light" disabled={!account} aria-label="Change password" onClick={() => { setDone(false); setOpen(true); }}>
          Change
        </Button>
        {done && <Done onClose={() => setDone(false)} focusOnMount>Password changed. An older backup file still opens with the old password, so export a new one if you keep one.</Done>}
      </SettingItem>
    );
  }

  return (
    <SettingItem name="Password">
    <form
      style={{ width: '100%' }}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Stack>
        <PasswordField
          ref={currentRef}
          autoFocus
          label="Current password"
          value={current}
          onChange={(e) => {
            setCurrent(e.currentTarget.value);
            setCurrentError(null);
          }}
          error={currentError}
          errorProps={{ role: 'alert' }}
          autoComplete="current-password"
        />
        <NewPasswordFields password={next} onPassword={setNext} again={again} onAgain={setAgain} label="New password (at least 8 characters)" repeatLabel="Repeat new password" checked={checked} />
        <Group grow>
          <Button variant="default" onClick={() => { setOpen(false); setError(null); setCurrentError(null); setCurrent(''); setNext(''); setAgain(''); }}>
            Cancel
          </Button>
          <Button type="submit" loading={busy} disabled={!account}>
            Save
          </Button>
        </Group>
        {error && <ErrorLine onClose={() => setError(null)}>{error}</ErrorLine>}
      </Stack>
    </form>
    </SettingItem>
  );
}

// The desktop app's keyboard shortcuts, which nothing else mentions. They
// are the ones App.tsx listens for, in the desktop app only (in a browser
// these keys are the browser's), and only while a wallet is open.
function Shortcuts() {
  const mod = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? 'Cmd' : 'Ctrl';
  const rows: [string, string][] = [
    ['1', 'Home'],
    ['2', 'Send'],
    ['3', 'Receive'],
    ['4', 'Settings'],
    ['N', 'New send'],
    ['L', 'Lock wallet'],
    ['+', 'Larger text'],
    ['-', 'Smaller text'],
    ['0', 'Text size as it was'],
  ];
  return (
    <Stack gap="xs">
      <Text size="sm" c="dimmed">
        Keyboard shortcuts, while the wallet is unlocked
      </Text>
      <dl className="vault-shortcuts">
        {rows.map(([key, what]) => (
          <div key={key}>
            <dt>
              <Kbd>{mod}</Kbd> + <Kbd>{key}</Kbd>
            </dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
    </Stack>
  );
}

const THEMES = [
  { value: 'auto', name: 'System' },
  { value: 'light', name: 'Light' },
  { value: 'dark', name: 'Dark' },
] as const;

// Light, dark, or whatever the device says, each a small picture of the app
// in it. The library remembers a manual choice in this browser's storage;
// "System" is the default and follows the device, so nothing changes unless
// a person asks.
function AppearanceCard() {
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  return (
    <fieldset className="vault-theme-choice">
      <Text component="legend" size="sm" fw={600}>
        Theme
      </Text>
      {THEMES.map((t) => (
        <label key={t.value} className="vault-theme-tile">
          <input type="radio" name="vault-theme" className="sr-only" checked={colorScheme === t.value} onChange={() => crossFade(() => setColorScheme(t.value))} />
          <span className="vault-theme-preview" data-preview={t.value} aria-hidden>
            <i />
            <i />
            <i />
            <i />
          </span>
          {t.name}
        </label>
      ))}
    </fieldset>
  );
}

// English or French (i18n/translate.ts). The texts are chosen as the app
// starts, so a change starts it again, with the wallet locked.
function LanguageField() {
  const { services } = useApp();
  return (
    <Select
      label="Language"
      description="The app starts again in the new language. You unlock the wallet once more."
      data={[
        { value: 'en', label: 'English' },
        { value: 'fr', label: 'Français' },
      ]}
      value={LANG}
      allowDeselect={false}
      onChange={(v) => {
        if (v !== 'en' && v !== 'fr') return;
        if (v === LANG) return;
        chooseLang(v);
        void services.core.lock().catch(() => undefined).then(() => window.location.reload());
      }}
    />
  );
}

// The balance in an ordinary currency, off unless asked for: turning it on
// means asking a price site, which learns this device's address and that it
// runs a Neptune Cash wallet. The field's description says so, and that the
// figure is rough; which service is asked when is in Privacy.
function FiatCard() {
  const { services } = useApp();
  const changed = useContext(SettingsChangedContext);
  const [currency, setCurrency] = useState<string>(services.settings.fiatCurrency ?? 'off');
  // The estimate under the balance names neither its source nor, while it
  // is fresh, its age: both are here.
  const quote = useQuote(isFiatCurrency(currency) ? currency : undefined);
  return (
    <Stack gap={6}>
      <Select
        label="Value in another currency"
        description="Shows a rough estimate under your balance. While it is on, the app asks CoinGecko or CoinPaprika for the NPT price every 10 minutes: they see this device's IP address, which can show roughly where you are, but not your wallet."
        allowDeselect={false}
        value={currency}
        onChange={(v) => {
          const next = v ?? 'off';
          setCurrency(next);
          void services.updateSettings({ fiatCurrency: isFiatCurrency(next) ? next : undefined }).then(changed);
        }}
        data={[{ value: 'off', label: 'Off' }, ...FIAT_CURRENCIES.map((c) => ({ value: c, label: FIAT_LABELS[c] })).sort((a, b) => a.label.localeCompare(b.label, 'en'))]}
      />
      {quote && (
        <Text size="sm" c="dimmed" className="vault-tabular">
          Last price from {quote.source}, <Spoken text={timeAgo(quote.at)} />: <span style={{ whiteSpace: 'nowrap' }}>1 NPT ≈ <Spoken text={formatFiat(quote.price, quote.currency)} /></span>.
        </Text>
      )}
    </Stack>
  );
}

function InstallCard() {
  const [state, setState] = useState<InstallState>(installState());
  const [declined, setDeclined] = useState(false);
  useEffect(() => onInstallChange(() => setState(installState())), []);

  if (state.kind === 'installed') {
    return (
      <Text size="sm" c="dimmed">
        Installed as an app on this device.
      </Text>
    );
  }
  if (state.kind === 'promptable') {
    return (
      <Stack gap="xs">
        <Text size="sm" c="dimmed">
          {INSTALL_BENEFITS}
        </Text>
        <Group>
          <Button
            variant="light"
           
            onClick={() => void promptInstall().then((ok) => setDeclined(!ok))}
          >
            Install app
          </Button>
        </Group>
        {/* Always there, so the answer is announced as it comes. */}
        <Text size="sm" c="dimmed" role="status">
          {declined ? 'Not installed. The option is also in the browser menu whenever you want it.' : ''}
        </Text>
      </Stack>
    );
  }
  if (state.kind === 'ios-share') {
    return (
      <Text size="sm" c="dimmed">
        To install on iPhone or iPad: tap Share in Safari, then "Add to Home Screen". The app starts empty: bring a wallet with its seed phrase or a backup file.
      </Text>
    );
  }
  return (
    <Text size="sm" c="dimmed">
      To install: open the browser menu and choose "Install app" or "Add to Home screen".
    </Text>
  );
}

// Payments that arrive while the app is closed (app/watch.ts).
function WatchSetting() {
  const { services, syncNow } = useApp();
  const [on, setOn] = useState(services.settings.notifyPayments ?? false);
  const [allowed, setAllowed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void import('../backend/native/appClient').then(({ watchState }) => watchState()).then((s) => setAllowed(s.allowed), () => undefined);
  }, []);
  const change = async (next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const { watchAllow, watchForget } = await import('../backend/native/appClient');
      const state = next ? await watchAllow(services.accounts) : await watchForget();
      setAllowed(state.allowed);
      const kept = next && state.allowed;
      await services.updateSettings({ notifyPayments: kept });
      setOn(kept);
      // The next sync hands the phone what to look for.
      if (kept) void syncNow();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingItem name="Notifications">
      <Switch
        labelPosition="left"
        classNames={SWITCH_ROW}
        label="Tell me when a payment may have arrived"
        description="About every half hour, this phone reads the new blocks from your node and looks for your addresses itself: the node does not learn them, and no push service is used. The notice never shows an amount."
        checked={on}
        disabled={busy}
        onChange={(e) => void change(e.currentTarget.checked)}
      />
      {!allowed && <Caution>Notifications are off for Abyss. Allow them in Android's settings: Apps, Abyss, Notifications.</Caution>}
      {error && <ErrorLine onClose={() => setError(null)}>{error}</ErrorLine>}
    </SettingItem>
  );
}

// The newest block's proof, verified on this device (chainproof.rs): it
// stands for every block since the rule that made blocks prove their
// predecessors. Asked for by the person: it is a few megabytes.
function ChainCheck() {
  const { services, account } = useApp();
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<{ chain: CheckedChain; seconds: number; linked: boolean; old: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const check = async () => {
    setBusy(true);
    setError(null);
    setShown(null);
    try {
      const block = await services.node().tipBlockRaw();
      const started = performance.now();
      const chain = await services.core.checkChain!(block, services.networkName(), Date.now());
      const seconds = (performance.now() - started) / 1000;
      // The proof is about the node's newest block: it says something of this wallet only if they are on one chain.
      const own = account ? ((await services.core.storeRead!(account.id, 'blocks')) as { height: number; hash: string }[]) : [];
      const at = own.find((b) => b.height === chain.height) ?? own.find((b) => b.height === chain.height - 1);
      if (at && at.hash !== (at.height === chain.height ? chain.hash : chain.previous)) throw new Error('The node proves a chain that is not the one it gave this wallet. If this stays so after the next sync, choose another node.');
      setShown({ chain, seconds, linked: at !== undefined, old: Date.now() - chain.timestampMs > 2 * 3600 * 1000 });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (!services.core.checkChain) return null;
  return (
    <SettingItem name="Check the chain" id="chain">
      <Text size="sm" c="dimmed">
        Each new block carries a mathematical proof that the blocks before it follow the rules. This device can verify it itself, without trusting the node. It downloads a few megabytes.
      </Text>
      <Group>
        <Button variant="light" loading={busy} onClick={() => void check()}>
          Check now
        </Button>
      </Group>
      <div role="status">
        {shown &&
          (shown.chain.mock ? (
            <Text size="sm">This is a private test network: its proofs prove nothing.</Text>
          ) : (
            <Text size="sm">
              Verified on this device in {shown.seconds.toFixed(1)} s: blocks {showBlock(shown.chain.from)} to {showBlock(shown.chain.height - 1)} follow every rule of the network.
              {shown.linked ? ' This wallet’s blocks are on that chain.' : ''}
              {shown.old ? ' But the newest of them is over two hours old: the node may be behind, or hiding newer ones.' : ''}
            </Text>
          ))}
      </div>
      {error && <ErrorLine onClose={() => setError(null)}>{error}</ErrorLine>}
    </SettingItem>
  );
}

// Everything the app asks the network, the node and the price site alike,
// through Orbot, the Tor app for Android. There is no way around it: with
// Orbot off, the app is offline rather than exposed.
function TorSetting({ onChange }: { onChange: () => void }) {
  const [tor, setTor] = useState<{ supported: boolean; on: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void import('../backend/native/appClient').then(({ applyTor }) => applyTor()).then(setTor, (e) => setError(errorText(e)));
  }, []);
  const change = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const { setTor: route } = await import('../backend/native/appClient');
      setTor(await route(on));
      onChange();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingItem name="Tor">
      <Switch
        labelPosition="left"
        classNames={SWITCH_ROW}
        label="Connect through Tor"
        description={
          tor && !tor.supported
            ? "This phone's web view cannot use a proxy."
            : 'Needs the Orbot app, running. Hides your internet address from the node. While this is on and Orbot is off, the wallet stays offline. Links open in your browser, without Tor.'
        }
        checked={tor?.on ?? false}
        disabled={busy || !tor?.supported}
        onChange={(e) => void change(e.currentTarget.checked)}
      />
      {error && <ErrorLine onClose={() => setError(null)}>{error}</ErrorLine>}
    </SettingItem>
  );
}

function PasskeyCard() {
  const { services, account, refresh } = useApp();
  const [supported, setSupported] = useState<boolean | null>(null);
  const [open, setOpen] = useOpenForm('passkey');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set up just now, on this visit: said under where the button was.
  const [justEnabled, setJustEnabled] = useState(false);
  // Turning it off is asked first, as removals are: a slip would take it at once.
  const [confirmOff, setConfirmOff] = useState(false);
  const enabled = Boolean(account?.passkey);
  // Whichever button is showing takes the focus when the one pressed has gone.
  const actionRef = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    actionRef.current?.focus();
  }, [open, enabled]);

  useEffect(() => {
    void services.accounts.passkeySupported().then(setSupported);
  }, [services]);

  const enable = async () => {
    if (!account) return;
    setBusy(true);
    setError(null);
    setPasswordError(null);
    try {
      await services.accounts.enablePasskey(account.id, password);
      setPassword('');
      setOpen(false);
      setJustEnabled(true);
      moved.current = true;
      await refresh();
    } catch (e) {
      // Closing the system sheet is a choice, not a failure, as on the lock screen.
      if (e instanceof WrongPasswordError) setPasswordError('Wrong password. Try again.');
      else if (!isCancellation(e)) setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    if (!account) return;
    setJustEnabled(false);
    moved.current = true;
    await services.accounts.disablePasskey(account.id);
    await refresh();
  };

  // Where the passkey is kept is said in Privacy; here, what it does.
  if (supported === false && !enabled) {
    return (
      <SettingItem name={PASSKEY_UNLOCK}>
        <Text size="sm" c="dimmed">
          {ANDROID ? 'Not available: it needs Android 11 or later and a fingerprint set up in the phone\'s settings. The password unlocks the wallet.' : NATIVE ? 'Not available in this app. The password unlocks it.' : 'Not available here: it needs a device with a screen lock and a browser that supports passkeys.'}
        </Text>
      </SettingItem>
    );
  }
  if (enabled) {
    return (
      <SettingItem name={PASSKEY_UNLOCK}>
        <Text size="sm" c="dimmed">
          On. The password still works, and backup files still use it.
        </Text>
        <Button ref={actionRef} variant="light" aria-label={`Turn off ${PASSKEY_NAME} unlock`} onClick={() => setConfirmOff(true)}>
          Turn off
        </Button>
        <Sheet opened={confirmOff} onClose={() => setConfirmOff(false)} title={`Turn off ${PASSKEY_NAME} unlock`}>
          <Stack>
            <Text size="sm">Unlocking and sending then take the password. {PASSKEY_UNLOCK} can be set up again here.</Text>
            <Group grow>
              <Button variant="default" onClick={() => setConfirmOff(false)}>
                Cancel
              </Button>
              <Button
                onClick={() => {
                  setConfirmOff(false);
                  void disable();
                }}
              >
                Turn off
              </Button>
            </Group>
          </Stack>
        </Sheet>
        {justEnabled && <Done onClose={() => setJustEnabled(false)} focusOnMount>{ANDROID ? 'Fingerprint set up. From now on, unlock and approve sends with it.' : 'Passkey set up. From now on, unlock and approve sends with your fingerprint, face or device PIN.'}</Done>}
      </SettingItem>
    );
  }
  if (!open) {
    return (
      <SettingItem name={PASSKEY_UNLOCK}>
        <Text size="sm" c="dimmed">
          {ANDROID ? 'Unlock and approve sends with your fingerprint.' : 'Unlock and approve sends with your fingerprint, face or device PIN.'}
        </Text>
        <Button ref={actionRef} variant="light" aria-label={`Set up ${PASSKEY_NAME} unlock`} disabled={!account || supported === null} onClick={() => setOpen(true)}>
          Set up
        </Button>
      </SettingItem>
    );
  }
  return (
    <SettingItem name={PASSKEY_UNLOCK}>
    <form
      style={{ width: '100%' }}
      onSubmit={(e) => {
        e.preventDefault();
        void enable();
      }}
    >
      <Stack>
        <PasswordField
          label="Your password"
          description={`Needed once, to connect the ${PASSKEY_NAME} to this wallet.`}
          value={password}
          onChange={(e) => {
            setPassword(e.currentTarget.value);
            setPasswordError(null);
          }}
          error={passwordError}
          errorProps={{ role: 'alert' }}
          autoComplete="current-password"
          autoFocus
        />
        <Group grow>
          <Button variant="default" onClick={() => { moved.current = true; setOpen(false); setPassword(''); setError(null); setPasswordError(null); }}>
            Cancel
          </Button>
          <Button type="submit" loading={busy} disabled={!password}>
            {ANDROID ? 'Continue' : 'Create passkey'}
          </Button>
        </Group>
        {error && <ErrorLine onClose={() => setError(null)}>{error}</ErrorLine>}
      </Stack>
    </form>
    </SettingItem>
  );
}

// This wallet's name, on this device. Adding another wallet is in the
// wallet menu in the header, where wallets are switched.
function WalletCard() {
  const { services, account, refresh } = useApp();
  const [name, setName] = useState(account ? walletName(account) : '');
  const [nameError, setNameError] = useState<string | null>(null);
  useEffect(() => {
    setName(account ? walletName(account) : '');
  }, [account?.id, account?.name]);
  if (!account) return null;

  const save = async () => {
    if (name.trim() === walletName(account)) return;
    try {
      await services.accounts.rename(account.id, name);
      setNameError(null);
      await refresh();
    } catch (e) {
      setNameError(errorText(e));
    }
  };

  return (
    <Paper>
      <Stack>
        <TextInput
          label="Wallet name"
          description="Kept on this device and in your backup file. It is also in the names of files you export."
          value={name}
          maxLength={40}
          error={nameError}
          errorProps={{ role: 'alert' }}
          onChange={(e) => {
            setName(e.currentTarget.value);
            setNameError(null);
          }}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save();
          }}
        />
      </Stack>
    </Paper>
  );
}

// Removal from this device, on a page of its own at the foot of Settings,
// away from everyday buttons. The page is the decision: what the wallet
// holds, so the stakes are in front of the person, what is forgotten and
// what stays on the chain, a check that a backup exists, the password and
// the red button, with no dialog saying it all again. Afterwards a notice
// says what happened: the next screen is another lock screen, or setup.
function RemoveWalletCard() {
  const { services, account, balance, loaded, removeAccount, sendJob } = useApp();
  // What Home shows, with pending sends counted as gone.
  const { balanceNau, ready, sends, toSelf } = usePendingSends();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [haveBackup, setHaveBackup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Contacts, to name who the pending sends pay.
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  useEffect(() => {
    if (!account || sends.length === 0) return;
    let live = true;
    void services.contacts.list(account.id).then((list) => live && setContacts(list), () => undefined);
    return () => {
      live = false;
    };
  }, [services, account, sends.length]);
  const toWhom = (h: HistoryRecord) => {
    if (toSelf(h)) return YOURSELF;
    if ((h.payments?.length ?? 0) > 1) return `${h.payments!.length} recipients`;
    if (!h.recipient) return 'a recipient not known here';
    return contacts.find((c) => c.address === h.recipient)?.name ?? abbreviateAddress(h.recipient);
  };
  if (!account) return null;
  const sending = Boolean(sendJob && !sendJob.done);
  const name = walletName(account);
  // Everything the wallet owns: Home's balance, plus what is time-locked.
  const holds = balanceNau + balance.lockedNau;

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await services.accounts.verifyPassword(account.id, password);
      await removeAccount(account.id);
      notifications.show({ color: 'green', message: `${name} was removed from this device.` });
      navigate('/');
    } catch (e) {
      setError(e instanceof WrongPasswordError ? 'Wrong password. Try again.' : errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Paper>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void remove();
        }}
      >
        <Stack>
          {loaded && ready && (
            <Text size="sm" fw={600}>
              {/* Shown even with amounts hidden: it is what the decision is about. */}
              {name} holds <Spoken text={showNau(holds)} /> NPT.
            </Text>
          )}
          <Text size="sm">
            This device forgets the wallet, its history and its contacts. The coins stay on the chain, and only the seed phrase or a backup file brings them back.
          </Text>
          {sends.length > 0 && (
            <Caution title={sends.length === 1 ? 'A send is still waiting for a block' : `${sends.length} sends are still waiting for a block`}>
              <ul className="vault-notice-list">
                {sends.map((h) => (
                  <li key={h.key}>
                    <Spoken text={showNau(BigInt(h.amountNau))} /> NPT to <bdi>{toWhom(h)}</bdi>
                  </li>
                ))}
              </ul>
              Removing the wallet does not stop {sends.length === 1 ? 'it: it' : 'them: each'} may still go through and pay its recipient. Coins that do not go out, and the change from those that do, stay with the seed phrase, and a restore finds them.
            </Caution>
          )}
          <Checkbox label="I have this wallet's seed phrase or a backup file" checked={haveBackup} onChange={(e) => setHaveBackup(e.currentTarget.checked)} />
          <PasswordField label="This wallet's password" value={password} onChange={(e) => setPassword(e.currentTarget.value)} error={error} errorProps={{ role: 'alert' }} autoComplete="current-password" />
          <Stack gap={6} align="flex-start">
            <Button type="submit" color="red" loading={busy} disabled={sending || !haveBackup || !password}>
              Remove from this device
            </Button>
            {sending && (
              <Text size="sm" c="dimmed">
                {NOT_DURING_SEND}
              </Text>
            )}
          </Stack>
        </Stack>
      </form>
    </Paper>
  );
}

/** A second password that opens a decoy (accounts.ts, makeDecoy). Within the decoy this shows as not set up. */
function DuressCard() {
  const { services, account } = useApp();
  const [decoy, setDecoy] = useState<AccountRecord | null>(null);
  const [open, setOpen] = useState<'make' | 'remove' | null>(null);
  const [current, setCurrent] = useState('');
  const [currentError, setCurrentError] = useState<string | null>(null);
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [checked, setChecked] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!account || account.decoyOf) return setDecoy(null);
    void services.accounts.pairOf(account.id).then(setDecoy, () => setDecoy(null));
  }, [services, account]);
  const close = () => {
    setOpen(null);
    setCurrent('');
    setNext('');
    setAgain('');
    setError(null);
    setCurrentError(null);
  };
  const make = async () => {
    if (!account) return;
    if (!current) return setCurrentError('Enter the current password');
    if (!newPasswordOk(next, again)) return setChecked((n) => n + 1);
    setBusy(true);
    setError(null);
    try {
      const { height } = await services.node().tipHeader();
      // It ends on the lock screen, where the new password can be tried at once.
      await services.accounts.makeDecoy(account.id, current, next, height);
      close();
    } catch (e) {
      if (e instanceof WrongPasswordError) setCurrentError('Wrong password. Try again.');
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!decoy) return;
    setBusy(true);
    try {
      await services.accounts.deleteAccount(decoy.id);
      setDecoy(null);
      close();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingItem name="Duress password">
      <Text size="sm" c="dimmed">
        {decoy ? 'On. The second password opens the decoy wallet, in place of this one.' : 'If someone makes you open the app, a second password opens a small decoy wallet instead of this one.'}
      </Text>
      <Button variant="light" disabled={!account} aria-label={decoy ? 'Remove the duress password' : 'Set up a duress password'} onClick={() => setOpen(decoy ? 'remove' : 'make')}>
        {decoy ? 'Remove' : 'Set up'}
      </Button>
      <Sheet opened={open === 'make'} onClose={close} title="Duress password">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void make();
          }}
        >
          <Stack>
            <Text size="sm">The decoy is a real wallet of its own, under the same name. Open it once with the second password and send it a few NPT: an empty one convinces nobody. Its seed phrase is in its own Settings.</Text>
            <Caution>It fools a person who looks at the screen. Someone who searches the phone with special tools can see that a decoy exists, though not what the real wallet holds. Notifications can still speak of the wallet last open.</Caution>
            <PasswordField
              label="Current password"
              value={current}
              onChange={(e) => {
                setCurrent(e.currentTarget.value);
                setCurrentError(null);
              }}
              error={currentError}
              autoComplete="current-password"
            />
            <NewPasswordFields label="Duress password (at least 8 characters)" password={next} onPassword={setNext} again={again} onAgain={setAgain} checked={checked} />
            <Button type="submit" loading={busy}>
              Make the decoy and lock
            </Button>
            {error && <ErrorLine>{error}</ErrorLine>}
          </Stack>
        </form>
      </Sheet>
      <Sheet opened={open === 'remove'} onClose={close} title="Remove the duress password">
        <Stack>
          <Text size="sm">The decoy wallet is deleted from this device. Take its NPT back first: without its seed phrase they are lost.</Text>
          <Group grow>
            <Button variant="default" onClick={close}>
              Cancel
            </Button>
            <Button color="red" loading={busy} onClick={() => void remove()}>
              Remove
            </Button>
          </Group>
          {error && <ErrorLine>{error}</ErrorLine>}
        </Stack>
      </Sheet>
    </SettingItem>
  );
}

/** Many small coins, joined into one by a send to oneself (app/joinCoins.ts). */
function JoinCoinsCard() {
  const { services, utxos } = useApp();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const join = nextJoin(utxos, (NAU_PER_COIN * 3n) / 10n, Date.now());
  if (!join) return null;
  const start = async () => {
    setError(null);
    try {
      const address = await services.core.address('generation', 0);
      const amount = formatNau(join.sumNau - (NAU_PER_COIN * 3n) / 10n);
      navigate('/send', { state: { again: { payments: [{ recipient: address, amount }], fee: '0.3', note: 'Small coins joined', join: { coins: join.coins, sumNau: join.sumNau } } } });
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <SettingItem name="Small coins">
      <Text size="sm" c="dimmed">
        Your balance is made of {join.free} coins. A send that needs many of them is slow and may not finish. Joining sends the smallest {join.coins.length} to yourself as one coin, for the network fee.
      </Text>
      <Group>
        <Button variant="light" onClick={() => void start()}>
          Join small coins
        </Button>
      </Group>
      {error && <ErrorLine onClose={() => setError(null)}>{error}</ErrorLine>}
    </SettingItem>
  );
}

function RescanCard() {
  const { services, account, utxos, history, sendJob, rescan: rescanFrom } = useApp();
  const sending = Boolean(sendJob && !sendJob.done);
  // This device's sends still waiting for a block: a rescan keeps them as they are.
  const waiting = history.filter((h) => h.kind === 'sent' && h.status === 'pending' && h.key.includes(':sent:')).length;
  const [open, setOpen] = useState(false);
  const [height, setHeight] = useState<number | string>(account?.birthdayHeight ?? 1);
  const [busy, setBusy] = useState(false);
  // A start above the chain is the block field's problem; anything else
  // that stops the rescan is shown under its button, in either mode.
  const [startError, setStartError] = useState<string | null>(null);
  const [rescanError, setRescanError] = useState<string | null>(null);
  const [lookup, setLookup] = useState<StartLookup>('idle');
  const [started, setStarted] = useState(false);
  const [fast, setFast] = useState(true);
  const [deep, setDeep] = useState(false);
  // Each press of Rescan is an attempt, and closing the sheet ends it: a
  // node that answers after Cancel starts nothing.
  const attempt = useRef(0);
  const close = () => {
    attempt.current += 1;
    setBusy(false);
    setOpen(false);
  };
  if (!account) return null;
  const from = account.birthdayHeight === 0 ? 'the newest block (not set yet)' : `block ${showBlock(account.birthdayHeight)}`;
  // After a fast restore nothing was left out: the index was asked about the
  // whole chain. Saying which blocks "were not scanned" read as a gap where
  // coins might hide. The first payment's block comes from the coins
  // themselves, so the sentence stays true as later payments arrive.
  const firstPayment = utxos.length > 0 ? Math.min(...utxos.map((u) => u.confirmedHeight)) : null;
  const restoredOn = account.restoredAt ? formatDate(account.restoredAt) : '';
  const how = account.restoredAt
    ? firstPayment !== null
      ? `Found by a fast restore on ${restoredOn}, which checks the whole chain. First payment: block ${showBlock(firstPayment)}.`
      : `Found by a fast restore on ${restoredOn}, which checks the whole chain. No payments to this wallet found.`
    : `${walletName(account)} was scanned from ${from}.`;

  const rescan = async (fast: boolean) => {
    const mine = ++attempt.current;
    const ended = () => attempt.current !== mine;
    setBusy(true);
    setStartError(null);
    setRescanError(null);
    try {
      // The wallet is emptied before it is rebuilt, so the node is asked
      // first whether it can rebuild it: a node that is down, or has no coin
      // index for a fast rescan, changes nothing.
      const node = services.node();
      let tip: number;
      try {
        tip = await node.probe();
      } catch {
        if (!ended()) setRescanError('The node is not answering, so nothing was changed. Try again when it does.');
        return;
      }
      if (fast) {
        let indexed: boolean;
        try {
          indexed = await node.hasCoinIndex();
        } catch {
          if (!ended()) setRescanError('The node is not answering, so nothing was changed. Try again when it does.');
          return;
        }
        if (ended()) return;
        if (!indexed) {
          setRescanError('This node cannot do a fast rescan, so nothing was changed. Choose Private rescan, or another node.');
          return;
        }
      } else if (ended()) {
        return;
      } else if (Number(height) > tip) {
        setStartError(`The chain is only at block ${showBlock(tip)}; enter that or a lower block.`);
        return;
      }
      await rescanFrom(fast ? 0 : Number(height) || 0, fast, deep);
      setOpen(false);
      setStarted(true);
    } catch (e) {
      setRescanError(errorText(e));
    } finally {
      if (!ended()) setBusy(false);
    }
  };

  return (
    <SettingItem name="Rescan" id="rescan">
      <Text size="sm" c="dimmed">
        <Spoken text={how} />
      </Text>
      <Stack gap={6} align="flex-start">
        <Button
          variant="light"
          disabled={sending}
          onClick={() => {
            setHeight(account.birthdayHeight || 1);
            setStartError(null);
            setRescanError(null);
            setStarted(false);
            setDeep(false);
            setOpen(true);
          }}
        >
          Rescan
        </Button>
        {sending && (
          <Text size="sm" c="dimmed">
            {NOT_DURING_SEND}
          </Text>
        )}
      </Stack>
      {started && (
        <Done onClose={() => setStarted(false)} focusOnMount>Rescan started. The balance and history fill in again as it runs.</Done>
      )}
      <Sheet opened={open} onClose={close} title="Rescan">
        <Stack>
          <Text size="sm">
            The balance and History are rebuilt from the chain, and sends keep who they paid, their fees and their notes. Your coins are not affected.
            {waiting > 0 && ` ${waiting === 1 ? '1 send is' : `${waiting} sends are`} still waiting for a block: the rescan keeps ${waiting === 1 ? 'it' : 'them'} as ${waiting === 1 ? 'it is' : 'they are'}.`}
          </Text>
          <Stack gap={6}>
            <MethodChoice what="rescan" fast={fast} onChange={setFast} />
            {/* For a private rescan, the same question as a private restore: the month, with the block number behind a disclosure. */}
            <Text size="sm" c="dimmed">
              {fast ? FAST_SCAN : 'When did this wallet first receive a payment? Every block from then is downloaded and scanned here, so an earlier month takes longer.'}
            </Text>
          </Stack>
          {!fast && (
            <>
              <StartBlockPicker
                value={height}
                onChange={(v) => {
                  setHeight(v);
                  setStartError(null);
                }}
                node={() => services.node()}
                network={account?.network}
                onLookup={setLookup}
                error={startError}
              />
            </>
          )}
          <Checkbox
            label="Look for payments on more addresses"
            description={`For a seed phrase also used in another wallet, such as neptune-core, when this wallet shows less than that one. Looks ${DEEP_SCAN_LOOKAHEAD} addresses past the newest one in use, instead of ${SCAN_LOOKAHEAD}.${fast ? ' The node is asked about each of them.' : ''}`}
            checked={deep}
            onChange={(e) => setDeep(e.currentTarget.checked)}
          />
          <Group grow>
            <Button variant="default" onClick={close}>
              Cancel
            </Button>
            <Button loading={busy} onClick={() => void rescan(fast)} disabled={!fast && (!Number(height) || lookup === 'looking')}>
              Rescan
            </Button>
          </Group>
          {rescanError && <ErrorLine>Could not start the rescan: {rescanError}</ErrorLine>}
        </Stack>
      </Sheet>
    </SettingItem>
  );
}
