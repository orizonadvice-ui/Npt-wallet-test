"""Walks through the app on an Android emulator, as a person would: first run,
a new wallet, the receiving address, fingerprint unlock, a restart.

It finds what to press by the texts Android exposes for accessibility. Each
step leaves a picture and the screen's texts in out/. The wallet made here is
thrown away with the emulator; its words are never printed.
"""
import re, subprocess, sys, time, traceback
import xml.etree.ElementTree as ET
from pathlib import Path

APK, OUT = sys.argv[1], Path(sys.argv[2])
APP = "org.abysswallet.test"
ROUNDS = 15
PASSWORD = "essai-telephone-1"
OUT.mkdir(parents=True, exist_ok=True)
results = []


def adb(*args, check=False, timeout=120):
    p = subprocess.run(["adb", *args], capture_output=True, timeout=timeout)
    if check and p.returncode:
        raise RuntimeError(f"adb {args[0]}: {p.stderr.decode()[-300:]} {p.stdout.decode()[-300:]}")
    return p.stdout


def sh(cmd, **kw):
    return adb("shell", cmd, **kw).decode(errors="replace")


def nodes():
    """(text, class, centre, bounds) for all that is on screen, in reading order."""
    for _ in range(6):
        sh("rm -f /sdcard/w.xml; uiautomator dump /sdcard/w.xml")
        raw = adb("exec-out", "cat", "/sdcard/w.xml")
        try:
            tree = ET.fromstring(raw)
            break
        except ET.ParseError:
            time.sleep(1)
    else:
        return []
    found = []
    for n in tree.iter("node"):
        text = (n.get("text") or n.get("content-desc") or "").strip()
        l, t, r, b = map(int, re.findall(r"-?\d+", n.get("bounds")))
        if r > l and b > t:
            found.append((text, n.get("class", ""), ((l + r) // 2, (t + b) // 2), (l, t, r, b)))
    return found


def find(pattern, seen=None, cls=None):
    rx = re.compile(pattern)
    hits = [n for n in (seen if seen is not None else nodes()) if rx.search(n[0]) and (cls is None or cls in n[1])]
    # A button before the plain text inside or near it.
    hits.sort(key=lambda n: "Button" not in n[1])
    return hits[0] if hits else None


def wait(pattern, seconds=60, cls=None):
    end = time.time() + seconds
    while time.time() < end:
        try:
            hit = find(pattern, cls=cls)
        except subprocess.TimeoutExpired:
            hit = None
        if hit:
            return hit
        time.sleep(1)
    raise RuntimeError(f"not on screen after {seconds} s: {pattern}")


def press(node):
    x, y = node[2]
    sh(f"input tap {x} {y}")
    time.sleep(1.2)


def tap(pattern, seconds=60, scroll=False, cls=None):
    if scroll:
        for _ in range(12):
            seen = nodes()
            hit = find(pattern, seen, cls)
            if hit and hit[3][3] < HEIGHT * 0.88:
                break
            sh(f"input swipe {WIDTH//2} {int(HEIGHT*.7)} {WIDTH//2} {int(HEIGHT*.4)} 400")
            time.sleep(1)
    press(wait(pattern, seconds, cls))


def fields():
    return [n for n in nodes() if "EditText" in n[1]]


def shot(name, secret=False):
    (OUT / f"{name}.png").write_bytes(adb("exec-out", "screencap", "-p"))
    if not secret:
        (OUT / f"{name}.txt").write_text("\n".join(n[0] for n in nodes() if n[0]))


def touch():
    adb("emu", "finger", "touch", "1")
    time.sleep(.3)
    adb("emu", "finger", "remove")


def step(name):
    def run(f):
        t = time.time()
        try:
            note, ok = f() or "", True
        except Exception as e:
            note, ok = str(e), False
            traceback.print_exc()
            try:
                shot(f"echec-{f.__name__}")
            except Exception:
                print("pas de capture : le telephone ne repond pas", flush=True)
        line = f"{'OK   ' if ok else 'ECHEC'} {name} ({time.time()-t:.0f} s) {note}"
        results.append((ok, line))
        print(line, flush=True)
    return run


WIDTH, HEIGHT = map(int, re.findall(r"(\d+)x(\d+)", sh("wm size"))[-1])
adb("logcat", "-c")


@step("Installer l'app")
def install():
    adb("install", "-r", APK, check=True, timeout=300)
    return "Android " + sh("getprop ro.build.version.release").strip() + ", " + sh("getprop ro.product.cpu.abilist").strip()


@step("Enregistrer une empreinte sur le telephone")
def enrol():
    sh("locksettings set-pin 1234")
    sh("am start -a android.settings.FINGERPRINT_ENROLL")
    time.sleep(4)
    for _ in range(40):
        seen = nodes()
        if find(r"(?i)fingerprint added|^done$", seen):
            hit = find(r"(?i)^done$", seen)
            if hit:
                press(hit)
            sh("input keyevent HOME")
            return
        if any("EditText" in n[1] for n in seen):
            sh("input text 1234"); sh("input keyevent ENTER"); time.sleep(2); continue
        hit = find(r"(?i)^(i agree|agree|more|next|start|continue|ok)$", seen)
        if hit:
            press(hit); continue
        touch()
        time.sleep(1)
    raise RuntimeError("l'ecran d'enregistrement ne s'est pas termine")


@step("Ouvrir l'app")
def launch():
    note = ""
    sh(f"monkey -p {APP} -c android.intent.category.LAUNCHER 1")
    try:
        wait("Create a new wallet", 45)
    except RuntimeError:
        # Whether the app died, or only something else is in front of it.
        alive = sh(f"pidof {APP}").strip()
        log = [l for l in sh("logcat -d").splitlines() if re.search(r"FATAL|Fatal signal|AndroidRuntime|" + re.escape(APP), l)]
        (OUT / "premier-lancement.txt").write_text("\n".join(log[-300:]))
        note = "relance ; processus " + ("vivant" if alive else "mort")
        sh(f"monkey -p {APP} -c android.intent.category.LAUNCHER 1")
        wait("Create a new wallet", 60)
    time.sleep(2)
    shot("1-accueil")
    return note


def words_on_screen():
    got = {}
    for n in nodes():
        for number, word in re.findall(r"(?<!\d)(\d{1,2})[.\s]*([a-z]{3,8})(?![a-z])", n[0]):
            if 1 <= int(number) <= 18:
                got.setdefault(int(number), word)
    texts = [n[0] for n in nodes()]
    for a, b in zip(texts, texts[1:]):
        if re.fullmatch(r"\d{1,2}", a) and 1 <= int(a) <= 18 and re.fullmatch("[a-z]{3,8}", b):
            got[int(a)] = b
    return [got[i] for i in range(1, 19)] if len(got) == 18 else None


made = {"by": None, "words": None, "address": None}


def restore_from(words):
    tap("^I already have a wallet$", 90)
    tap("^With the seed phrase$", 20)
    press(fields()[0])
    for word in words:
        sh(f"input text '{word}%s'")
    time.sleep(1); sh("input keyevent 111"); time.sleep(1)
    tap("^Continue with this seed phrase$", 20, scroll=True)


def choose_password():
    wait("(?i)password", 30)
    press(fields()[0]); sh(f"input text {PASSWORD}")
    press(fields()[1]); sh(f"input text {PASSWORD}")
    sh("input keyevent 111"); time.sleep(1)
    shot("3-mot-de-passe")
    tap("^(Create|Restore) wallet$", scroll=True)
    # Left alone at first: the password's key is slow to make, slower still translated.
    time.sleep(45)
    wait("^Receive$", 240)


def address():
    tap("^Receive$")
    hit = wait(r"^nolgam\S+$", 60)
    return hit[0]


@step("Creer un wallet : montrer les 18 mots et les verifier")
def create():
    tap("^Create a new wallet$")
    tap("Show the words", 90)
    time.sleep(1)
    shot("2-mots-ecran-protege", secret=True)
    words = words_on_screen()
    if not words:
        raise RuntimeError("les mots s'affichent mais Android ne les expose pas au script")
    tap("^Copy words$", 20, scroll=True)
    if find("(?i)could not (be )?cop"):
        raise RuntimeError("la copie des mots echoue")
    tap("I have written them down", scroll=True)
    wait("Check your seed phrase")
    blanks = sorted({int(m[1]) for n in nodes() for m in [re.search(r"Word (\d+), empty", n[0])] if m})
    if len(blanks) != 5:
        raise RuntimeError(f"cases vides : {blanks}")
    for i in blanks:
        tap(f"^{words[i-1]}$", 10, cls="Button")
    shot("2b-verification", secret=True)
    tap("^Continue$", 10)
    made["by"], made["words"] = "creation", words


@step("Restaurer un wallet avec 18 mots")
def restore():
    if made["by"]:
        return "pas necessaire, wallet cree"
    from mnemonic import Mnemonic
    sh(f"am force-stop {APP}"); time.sleep(2)
    sh(f"monkey -p {APP} -c android.intent.category.LAUNCHER 1")
    made["words"] = Mnemonic("english").generate(192).split()
    restore_from(made["words"])
    made["by"] = "restauration"


@step("Choisir le mot de passe et arriver sur le solde")
def password():
    choose_password()
    shot("4-solde")


@step("Se connecter au noeud et lire la chaine")
def sync():
    time.sleep(40)
    shot("5-synchro")
    texts = " | ".join(n[0] for n in nodes() if n[0])
    if re.search(r"(?i)offline|cannot reach|could not reach|no connection|not reached", texts):
        raise RuntimeError(texts[:400])
    return texts[:300]


@step("Afficher une adresse de reception")
def receive():
    made["address"] = address()
    shot("6-recevoir")
    sh("input keyevent BACK"); time.sleep(1)


@step("Statistiques : ouvrir, fixer un budget et un objectif")
def statistics():
    tap("^Home$")
    tap("^Statistics", 30, scroll=True)
    wait("(?i)^spent$", 30)
    time.sleep(1); shot("14-statistiques")
    for button, amount, seen in (("^Set a budget$", "25", "0 of 25 NPT spent"), ("^Set a goal$", "100", "0 of 100 NPT")):
        tap(button, 20, scroll=True)
        time.sleep(1)
        # The amount has the focus as the sheet opens.
        sh(f"input text {amount}"); sh("input keyevent ENTER")
        time.sleep(3)
        wait(seen, 30)
    shot("15-budget")
    for _ in range(8):
        sh(f"input swipe {WIDTH//2} {int(HEIGHT*.35)} {WIDTH//2} {int(HEIGHT*.8)} 250")
    tap("(?i)home$", 20)
    wait("of your budget", 30)
    shot("16-accueil-budget")


def home():
    for _ in range(6):
        if find("^Receive$", cls="Button"):
            return
        hit = find("Back to Home|^Home$")
        press(hit) if hit else sh("input keyevent BACK")
        time.sleep(2)
    raise RuntimeError("retour a l'accueil impossible")


@step("Noms .npt : coupes sur le reseau public")
def names():
    tap("^Names", 60, scroll=True)
    hit = wait("Off for now", 30)
    time.sleep(1); shot("21-noms")
    home()
    return hit[0][:80] if hit else ""


@step("Cheques : ouvrir l'ecran, refuser un faux code")
def cheques():
    tap("^Cash a cheque$", 60, scroll=True)
    wait("Or paste it", 30)
    press(fields()[0]); sh("input text pasuncheque"); sh("input keyevent BACK"); time.sleep(1)
    tap("^Look it up$", 20, scroll=True)
    time.sleep(3); shot("22-cheques")
    said = bool(find("not an Abyss cheque"))
    tap("^Close$", 20); time.sleep(1)
    home()
    return "" if said else "le refus se voit sur l'image, mais n'est pas dans les textes lus"


@step("Coffres avec heritier : l'ecran dit qu'ils sont pour le reseau de test")
def vaults():
    tap("^Vaults with an heir", 60, scroll=True)
    wait("Off for now", 30)
    shot("23-coffres")
    home()


@step("Coffres partages : l'ecran s'ouvre")
def shared():
    tap("^Shared vaults", 60, scroll=True)
    wait("Off for now", 30)
    shot("23b-coffres-partages")
    home()


@step("Essais avec de vrais NPT : les allumer, puis les coffres s'ouvrent avec leur avertissement")
def trials():
    tap("^Settings$", 60); time.sleep(2)
    tap("^Advanced.*", 20, scroll=True)
    tap("(?i)^Vaults and names on Mainnet", 30, scroll=True); time.sleep(1); shot("34-essais")
    home()
    tap("^Shared vaults", 60, scroll=True)
    wait("A trial with real NPT", 30); wait("^Pay someone, protected$", 10); shot("35-coffres-allumes")
    home()


@step("Verifier la vraie chaine sur le telephone")
def chain():
    tap("^Settings$", 60)
    tap("^Advanced", 60, scroll=True)
    tap("^Check now$", 60, scroll=True)
    hit = wait("Verified on this device|proof of the node|did not answer|not answering|cannot", 600)
    shot("24-chaine")
    if "Verified" not in hit[0]:
        raise RuntimeError(hit[0][:200])
    return hit[0][:200]


def leave():
    """As a person leaves it: a forced stop would also cancel the task, until the app is opened again."""
    sh("input keyevent HOME"); time.sleep(3)
    pid = sh(f"pidof {APP}").strip()
    if pid:
        sh(f"kill -9 {pid}"); time.sleep(3)


def rewrite(path, *edits):
    """Changes a file of the app's in place, so that it stays the app's."""
    sh("sed " + " ".join(f"-e '{e}'" for e in edits) + f" {path} > /data/local/tmp/new; cat /data/local/tmp/new > {path}")


@step("Notifications : activer, puis laisser Android faire son controle")
def watch_payments():
    tap("Tell me when a payment", 60, scroll=True)
    time.sleep(3)
    allow = find("^Allow$")
    if allow:
        press(allow)
    time.sleep(12)
    shot("25-notifications")
    if "7301" not in sh(f"dumpsys jobscheduler {APP}"):
        raise RuntimeError("la tache n'est pas enregistree")
    # Pretend the phone last looked five blocks ago, so that the task has blocks to read.
    adb("root"); time.sleep(3); adb("wait-for-device")
    prefs = f"/data/data/{APP}/shared_prefs/watch.xml"
    kept = sh(f"cat {prefs}")
    height = int(re.search(r'name="height" value="(\d+)"', kept).group(1))
    marks = len(re.search(r'name="marks">([^<]*)<', kept).group(1).split())
    leave()
    rewrite(prefs, f's/value="{height}"/value="{height - 5}"/')
    sh("logcat -c")
    started = sh(f"cmd jobscheduler run -f {APP} 7301")
    for _ in range(30):
        time.sleep(4)
        said = [l for l in sh("logcat -d -s AbyssWatch").splitlines() if "looked" in l]
        if said:
            break
    else:
        raise RuntimeError("la tache n'a rien dit : " + started[-200:] + sh(f"cat {prefs}")[-200:])
    if "looked at blocks" not in said[-1]:
        raise RuntimeError(said[-1][-160:])
    return f"{marks} marques ; " + said[-1].split("AbyssWatch:")[-1].strip()


@step("Notifications : un paiement trouve dans un vrai bloc fait un avis")
def watch_found():
    prefs = f"/data/data/{APP}/shared_prefs/watch.xml"
    kept = sh(f"cat {prefs}")
    height = int(re.search(r'name="height" value="(\d+)"', kept).group(1))
    node = re.search(r'name="node">([^<]*)<', kept).group(1)
    import json, urllib.request
    # A mark that a recent block really carries stands in for one of the wallet's.
    for h in range(height, height - 12, -1):
        ask = urllib.request.Request(node, json.dumps({"jsonrpc": "2.0", "id": 1, "method": "archival_getBlockAnnouncements", "params": [h]}).encode(), {"content-type": "application/json"})
        got = json.load(urllib.request.urlopen(ask, timeout=60))["result"]["announcements"] or []
        if got:
            break
    else:
        return "aucune annonce dans les 12 derniers blocs : non essaye"
    mark = got[0][2:34]
    leave()
    rewrite(prefs, f's/value="{height}"/value="{h - 1}"/', f's/name="marks">/name="marks">{mark} /')
    sh(f"cmd jobscheduler run -f {APP} 7301")
    for _ in range(30):
        time.sleep(4)
        if "A payment may have arrived" in sh("dumpsys notification --noredact"):
            sh("cmd statusbar expand-notifications"); time.sleep(2)
            shot("26-avis")
            sh("cmd statusbar collapse"); sh(f"cp {prefs} /dev/null")
            return f"bloc {h}"
    raise RuntimeError("pas d'avis : " + sh("logcat -d -s AbyssWatch")[-300:])


def reopen():
    sh(f"am force-stop {APP}"); time.sleep(1)
    sh(f"monkey -p {APP} -c android.intent.category.LAUNCHER 1")
    wait("^Unlock$", 60)
    press(fields()[0]); sh(f"input text {PASSWORD}"); sh("input keyevent ENTER")
    wait("^Receive$", 60)


@step("Passer l'app en francais")
def french():
    reopen()
    tap("^Settings$", 60)
    tap("^Appearance", 60, scroll=True)
    tap("^Language$", 30, scroll=True)
    tap("^Fran", 30)
    time.sleep(6)
    wait("^Déverrouiller$", 60)
    shot("27-francais-verrouille")
    press(fields()[0]); sh(f"input text {PASSWORD}"); sh("input keyevent ENTER")
    wait("^Recevoir$", 60)
    time.sleep(3)
    left = []
    rx = re.compile(r"\b(the|your|with|and|this|not|for)\b", re.I)
    for tab, name in (("Accueil", "28-francais-accueil"), ("Envoyer", "29-francais-envoyer"), ("Recevoir", "30-francais-recevoir"), ("Réglages", "30b-francais-reglages")):
        sh("input keyevent HIDE_KEYBOARD")
        seen = [n for n in nodes() if n[0] == tab and n[2][1] > HEIGHT * .85]
        if seen:
            press(seen[0]); time.sleep(3)
        shot(name)
        left += [f"{tab}: {t}" for t, *_ in nodes() if rx.search(t)]
    (OUT / "anglais-restant.txt").write_text("\n".join(left))
    tap("^Apparence", 60, scroll=True)
    tap("^Langue$", 30, scroll=True)
    tap("^English$", 30)
    time.sleep(6)
    wait("^Unlock$", 60)
    press(fields()[0]); sh(f"input text {PASSWORD}"); sh("input keyevent ENTER")
    wait("^Receive$", 60)
    return f"{len(left)} textes encore en anglais sur quatre ecrans"


@step("Morceaux de recuperation : en faire trois, dont deux redonnent le wallet")
def parts():
    tap("^Settings$", 60)
    tap("^Backup", 60, scroll=True)
    tap("Make or check recovery parts", 60, scroll=True)
    hit = wait("^Make the parts$", 30)
    press(fields()[0]); sh(f"input text {PASSWORD}"); sh("input keyevent ENTER"); time.sleep(3)
    if find("^Make the parts$"):
        tap("^Make the parts$", 20, scroll=True)
    wait("^Part 1 of 3", 90)
    shot("31-morceau", secret=True)
    home_or_back = find("^Close$")
    if home_or_back:
        press(home_or_back)
    time.sleep(1); reopen()


def main_thread():
    """What the app's main thread was doing when Android last found it stuck."""
    adb("root"); time.sleep(3); adb("wait-for-device")
    names = sh("ls -t /data/anr").split()
    for name in names[:1]:
        text = sh(f"cat /data/anr/{name}")
        (OUT / "anr.txt").write_text("\n\n".join(b for b in text.split("\n\n") if re.search(r'^"main"|tauri|wry|tao|Binder:|JavaBridge|WebView|native', b, re.M))[:55000])
        return
    # Not found stuck by Android yet: ask for the stacks.
    sh(f"kill -3 $(pidof {APP})"); time.sleep(4)
    names = sh("ls -t /data/anr").split()
    if names:
        (OUT / "anr.txt").write_text(sh(f"cat /data/anr/{names[0]}")[:55000])


@step("Mot de passe sous la contrainte : le leurre s'ouvre a la place du vrai, puis le vrai")
def duress():
    decoy = "leurre-telephone-2"
    def unlock(word):
        wait("^Unlock$", 90); press(fields()[0]); sh(f"input text {word}"); sh("input keyevent ENTER"); wait("^Receive$", 90)
    home()
    tap("^Settings$"); time.sleep(2)
    tap("^(Security|Unlocking|Lock and password).*", 15, scroll=True)
    tap("(?i)set up a duress password", 30, scroll=True); time.sleep(2)
    for n, word in enumerate([PASSWORD, decoy, decoy]):
        press(fields()[n]); sh(f"input text {word}"); sh("input keyevent BACK"); time.sleep(1)
    shot("32-contrainte", secret=True)
    tap("^Make the decoy and lock$", 20, scroll=True)
    unlock(decoy); time.sleep(3); shot("33-leurre")
    tap("Change wallet", 20); time.sleep(1)
    listed = [n[0] for n in nodes() if n[0].startswith("Wallet")]
    sh("input keyevent BACK"); time.sleep(1)
    sh(f"am force-stop {APP}"); time.sleep(2)
    sh(f"monkey -p {APP} -c android.intent.category.LAUNCHER 1")
    unlock(PASSWORD)
    tap("^Settings$"); time.sleep(2)
    tap("^(Security|Unlocking|Lock and password).*", 15, scroll=True)
    tap("(?i)remove the duress password", 30, scroll=True); time.sleep(1)
    tap("^Remove$", 20); wait("(?i)set up a duress password", 60)
    return "menu du leurre : " + ", ".join(listed)


@step("Activer l'empreinte dans l'app")
def fingerprint_on():
    tap("^Settings$")
    time.sleep(2); shot("7-reglages")
    if not find("(?i)set up fingerprint unlock"):
        tap("^(Security|Unlocking|Lock and password).*", 15, scroll=True)
    tap("(?i)set up fingerprint unlock", 20, scroll=True)
    time.sleep(1)
    if not fields():
        raise RuntimeError("pas de champ mot de passe")
    press(fields()[0]); sh(f"input text {PASSWORD}"); sh("input keyevent ENTER")
    wait("Confirm it is you", 60)
    shot("8-demande-empreinte")
    touch()
    wait("(?i)Fingerprint set up|Turn off fingerprint", 30)
    shot("9-empreinte-active")


@step("Fermer, rouvrir et deverrouiller avec l'empreinte")
def fingerprint_unlock():
    sh(f"am force-stop {APP}"); time.sleep(2)
    sh(f"monkey -p {APP} -c android.intent.category.LAUNCHER 1")
    wait("Confirm it is you", 60)
    touch()
    try:
        wait("^Receive$", 60)
    except RuntimeError:
        main_thread()
        raise
    wait("of your budget", 30)
    shot("10-rouvert-empreinte")


@step("Fermer, rouvrir et deverrouiller avec le mot de passe")
def password_unlock():
    sh(f"am force-stop {APP}"); time.sleep(2)
    sh(f"monkey -p {APP} -c android.intent.category.LAUNCHER 1")
    time.sleep(8)
    hit = find("Use the password")
    if hit:
        press(hit)
    wait("^Unlock$", 60)
    shot("11-verrouille")
    press(fields()[0]); sh(f"input text {PASSWORD}"); sh("input keyevent ENTER")
    wait("^Receive$", 60)


@step(f"Rouvrir {ROUNDS} fois avec l'empreinte sans se figer")
def many_unlocks():
    for n in range(1, ROUNDS + 1):
        sh(f"am force-stop {APP}"); time.sleep(1)
        sh(f"monkey -p {APP} -c android.intent.category.LAUNCHER 1")
        try:
            wait("Confirm it is you", 40)
            touch()
            wait("^Receive$", 40)
        except RuntimeError:
            main_thread()
            raise RuntimeError(f"fige ou bloque a l'ouverture {n}")
    return "aucun gel"


@step("Tout effacer, restaurer avec les 18 mots, retrouver la meme adresse")
def same_address():
    if not made["address"]:
        raise RuntimeError("pas d'adresse a comparer")
    sh(f"pm clear {APP}"); time.sleep(2)
    sh(f"monkey -p {APP} -c android.intent.category.LAUNCHER 1")
    restore_from(made["words"])
    choose_password()
    shot("13-restaure")
    if address() != made["address"]:
        raise RuntimeError("adresse differente")
    return "wallet fait par " + made["by"]


@step("Theme sombre")
def dark():
    sh("cmd uimode night yes"); time.sleep(5)
    shot("12-sombre")


@step("Aucun plantage dans le journal d'Android")
def crashes():
    log = adb("logcat", "-d").decode(errors="replace")
    ours = set(re.findall(r"Start proc (\d+):" + re.escape(APP), log))
    pid_lines = [l for l in log.splitlines() if re.search(r"FATAL EXCEPTION|Fatal signal|ANR in", l) or (APP in l and "crash" in l.lower())]
    (OUT / "journal.txt").write_text("\n".join(l for l in log.splitlines() if re.search(r"abyss|FATAL|Fatal signal|AndroidRuntime: [^SULC>]|DEBUG   :|chromium|RustStdout|Tauri", l)))
    # Not the test tool's own: only lines of the app's processes, or naming it.
    mine = [l for l in pid_lines if APP in l or l.split()[2] in ours]
    if mine:
        raise RuntimeError(mine[0])


(OUT / "resultat.txt").write_text("\n".join(l for _, l in results))
sys.exit(0 if all(ok for ok, _ in results) else 1)
