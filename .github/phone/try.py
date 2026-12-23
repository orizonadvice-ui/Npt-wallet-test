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
    sh(f"monkey -p {APP} -c android.intent.category.LAUNCHER 1")
    wait("Create a new wallet", 90)
    time.sleep(2)
    shot("1-accueil")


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
