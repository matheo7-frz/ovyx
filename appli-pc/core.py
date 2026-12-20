"""OVYX — partie « moteur » de l'appli PC : clé d'accès et téléchargements.
Fait par math_0235. Ne lit, ne modifie et ne supprime jamais les cookies du navigateur."""
import json
import os
import shutil
import sys
import threading
import time
import urllib.request
import uuid

import yt_dlp

APP_NAME = 'OVYX'
VERSION = '1.0.5'
API = 'https://ctlpisttwjiyfygfsiqm.supabase.co/functions/v1/license'
SITE = 'https://matheo7-frz.github.io/ovyx'
OFFLINE_GRACE = 3 * 86400
GITHUB_REPO = 'matheo7-frz/ovyx'

QUALITIES = [
    ('Meilleure qualité (jusqu\'à 4K)', 'best'),
    ('2160p · 4K', 2160), ('1440p · 2K', 1440), ('1080p · Full HD', 1080),
    ('720p · HD', 720), ('480p', 480),
]
FORMATS = [('🎬  Vidéo (MP4)', 'mp4'), ('🎵  Musique (MP3)', 'mp3')]
LANGS = [('🇫🇷  Français', 'fr'), ('🇬🇧  English', 'en'), ('🌐  Original', 'orig')]


# ---------- Réglages ----------
def data_dir():
    if sys.platform == 'win32':
        base = os.environ.get('APPDATA') or os.path.expanduser('~')
        d = os.path.join(base, APP_NAME)
    else:
        d = os.path.join(os.path.expanduser('~'), '.config', 'ovyx')
    os.makedirs(d, exist_ok=True)
    return d


def default_out_dir():
    d = os.path.join(os.path.expanduser('~'), 'Downloads', APP_NAME)
    return d


class Config:
    def __init__(self):
        self.path = os.path.join(data_dir(), 'config.json')
        try:
            with open(self.path, encoding='utf-8') as f:
                self.d = json.load(f)
        except Exception:
            self.d = {}
        self.d.setdefault('install_id', str(uuid.uuid4()))
        self.d.setdefault('out_dir', default_out_dir())
        self.save()

    def get(self, k, default=None):
        return self.d.get(k, default)

    def set(self, k, v):
        self.d[k] = v
        self.save()

    def save(self):
        tmp = self.path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(self.d, f, indent=2)
        os.replace(tmp, self.path)


# ---------- Clé d'accès ----------
def machine_id():
    """Identifiant de l'ordinateur, envoyé seulement sous forme d'empreinte."""
    raw = ''
    try:
        if sys.platform == 'win32':
            import winreg
            k = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\Microsoft\Cryptography', 0,
                               winreg.KEY_READ | winreg.KEY_WOW64_64KEY)
            raw = winreg.QueryValueEx(k, 'MachineGuid')[0]
        else:
            for f in ('/etc/machine-id', '/var/lib/dbus/machine-id'):
                if os.path.exists(f):
                    raw = open(f).read().strip()
                    break
    except Exception:
        pass
    if not raw:
        return ''
    import hashlib
    return hashlib.sha256(('ovyx-pc|' + raw).encode()).hexdigest()


def _call_api(key, install_id):
    body = json.dumps({'action': 'check', 'key': key, 'install_id': install_id, 'device_id': machine_id(),
                       'product': 'pc'}).encode()
    req = urllib.request.Request(API, data=body, headers={'Content-Type': 'application/json'}, method='POST')
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read().decode())


def _to_result(r):
    if r.get('valid'):
        try:
            from datetime import datetime
            exp = datetime.fromisoformat(r['expires_at'].replace('Z', '+00:00')).timestamp()
            days = max(0, int((exp - time.time()) // 86400) + 1)
        except Exception:
            days = 0
        return {'ok': True, 'mode': 'pro' if r.get('plan') == 'pro' else 'trial', 'days': days, 'name': r.get('name'),
                'owner': bool(r.get('owner'))}
    return {'ok': False, 'mode': 'expired' if r.get('error') == 'expired' else 'nokey',
            'error': r.get('message') or 'Clé invalide.'}


def license_status(cfg, key=None):
    """Vérifie la clé (enregistrée ou nouvelle). Renvoie un dict {ok, mode, days, name, error}."""
    key = (key or cfg.get('key') or '').strip().upper()
    if not key:
        return {'ok': False, 'mode': 'nokey'}
    try:
        res = _to_result(_call_api(key, cfg.get('install_id')))
    except Exception:
        last = cfg.get('last_result')
        if last and last.get('ok') and time.time() - cfg.get('last_ok', 0) < OFFLINE_GRACE and key == cfg.get('key'):
            return last
        return {'ok': False, 'mode': 'offline', 'error': 'Impossible de joindre le serveur OVYX.'}
    if res['mode'] != 'nokey':
        cfg.set('key', key)
        cfg.set('last_result', res)
        if res['ok']:
            cfg.set('last_ok', time.time())
    return res


# ---------- Téléchargement ----------
def ffmpeg_dir():
    base = getattr(sys, '_MEIPASS', None)
    if base:
        for name in ('ffmpeg.exe', 'ffmpeg'):
            if os.path.exists(os.path.join(base, name)):
                return base
    found = shutil.which('ffmpeg')
    return os.path.dirname(found) if found else None


class Job:
    def __init__(self, url, quality, out_dir, fmt='mp4', lang='fr'):
        self.url = url
        self.quality = 'mp3' if fmt == 'mp3' else quality
        self.lang = lang
        self.out_dir = out_dir
        self.title = url
        self.status = 'En attente…'
        self.progress = 0.0
        self.speed = ''
        self.state = 'wait'      # wait, run, done, error, cancel
        self.file = None
        self.cancelled = False
        self.stream_no = 0


class Cancelled(Exception):
    pass


def _fmt_size(b):
    if not b:
        return ''
    for unit, div in (('Go', 1 << 30), ('Mo', 1 << 20), ('Ko', 1 << 10)):
        if b >= div:
            return f'{b / div:.1f} {unit}'
    return f'{b} o'


def build_options(job, hook, pp_hook):
    q = job.quality
    opts = {
        'outtmpl': os.path.join(job.out_dir, '%(title).150B%(height& [{}p]|)s.%(ext)s'),
        'merge_output_format': 'mp4',
        'noplaylist': True,
        'concurrent_fragment_downloads': 8,
        'retries': 10,
        'fragment_retries': 10,
        'windowsfilenames': True,
        'quiet': True,
        'no_warnings': True,
        'noprogress': True,
        'progress_hooks': [hook],
        'postprocessor_hooks': [pp_hook],
        # Préfère le son AAC quand c'est possible : le MP4 se lit partout
        'format_sort': ['res', 'fps', 'acodec:aac'],
    }
    ff = ffmpeg_dir()
    if ff:
        opts['ffmpeg_location'] = ff
    # Langue du son : on essaie d'abord la langue choisie, sinon le son par défaut
    la = '' if job.lang == 'orig' else f'[language^={job.lang}]'
    if q == 'best':
        opts['format'] = f'bv*+ba{la}/bv*+ba/b' if la else 'bv*+ba/b'
    elif q == 'mp3':
        opts['format'] = f'ba{la}/ba/b' if la else 'ba/b'
        opts['outtmpl'] = os.path.join(job.out_dir, '%(title).150B.%(ext)s')
        opts['postprocessors'] = [{'key': 'FFmpegExtractAudio', 'preferredcodec': 'mp3', 'preferredquality': '320'}]
        opts.pop('merge_output_format')
    else:
        h = int(q)
        opts['format'] = (f'bv*[height<={h}]+ba{la}/' if la else '') + f'bv*[height<={h}]+ba/b[height<={h}]/bv*+ba/b'
    return opts


def fix_unknown_audio(info):
    """Quand un flux HLS/DASH ne dit pas ses codecs mais qu'une piste son séparée existe,
    l'image ne contient pas le son : on le précise pour que le son soit bien ajouté."""
    fmts = info.get('formats') or []
    has_audio_only = any(f.get('vcodec') == 'none' and f.get('acodec') != 'none' for f in fmts)
    if not has_audio_only:
        return
    for f in fmts:
        if f.get('vcodec') not in (None, 'none') or (f.get('height') and f.get('vcodec') != 'none'):
            if f.get('acodec') in (None, 'unknown') and str(f.get('protocol', '')).startswith(('m3u8', 'http_dash', 'dash')):
                f['acodec'] = 'none'


MEDIA_RE = r'''["'(]([^"'()\s<>]+?\.(?:m3u8|mpd|mp4|webm|m4v|mov)(?:\?[^"'()\s<>]*)?)["')]'''


def find_media_in_page(page_url):
    """Cherche les liens de vidéos écrits dans la page (pour les sites que yt-dlp ne connaît pas)."""
    import re
    from urllib.parse import urljoin
    req = urllib.request.Request(page_url, headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) OVYX'})
    with urllib.request.urlopen(req, timeout=15) as r:
        html = r.read(3_000_000).decode('utf-8', errors='ignore')
    found = []
    for m in re.finditer(MEDIA_RE, html.replace('\\/', '/'), re.I):
        u = urljoin(page_url, m.group(1))
        if u.startswith('http') and u not in found:
            found.append(u)
    return found[:12]


def page_title(page_url):
    import re, html as h
    try:
        req = urllib.request.Request(page_url, headers={'User-Agent': 'Mozilla/5.0 OVYX'})
        with urllib.request.urlopen(req, timeout=10) as r:
            t = re.search(r'<title[^>]*>(.*?)</title>', r.read(500_000).decode('utf-8', 'ignore'), re.I | re.S)
        return h.unescape(t.group(1)).strip()[:150] if t else None
    except Exception:
        return None


def pick_longest(ydl, urls):
    """Analyse chaque vidéo trouvée et garde la plus longue (la vraie, pas la bande-annonce)."""
    best, best_d = None, -1
    for u in urls:
        try:
            info = ydl.extract_info(u, download=False)
        except Exception:
            continue
        d = info.get('duration') or 0
        if d > best_d:
            best, best_d = info, d
    return best


def run_job(job, on_update):
    """Télécharge la vidéo entière avec le son. on_update(job) est appelé à chaque changement."""
    os.makedirs(job.out_dir, exist_ok=True)
    job.state = 'run'
    job.status = 'Analyse du lien…'
    on_update(job)
    seen = set()
    last = [0.0]

    def hook(d):
        if job.cancelled:
            raise Cancelled()
        fname = d.get('filename') or ''
        if fname not in seen:
            seen.add(fname)
            job.stream_no = len(seen)
        if d['status'] == 'downloading':
            total = d.get('total_bytes') or d.get('total_bytes_estimate') or 0
            done = d.get('downloaded_bytes') or 0
            frac = done / total if total else 0
            part = 'Image' if job.stream_no == 1 and job.quality != 'mp3' else 'Son' if job.stream_no == 2 else 'Téléchargement'
            job.progress = min(frac, 1.0)
            job.speed = (_fmt_size(d.get('speed')) + '/s') if d.get('speed') else ''
            job.status = f'{part} : {frac * 100:.0f} %  ·  {_fmt_size(done)}' + (f' / {_fmt_size(total)}' if total else '')
            if time.time() - last[0] > 0.2:
                last[0] = time.time()
                on_update(job)

    def pp_hook(d):
        if d['status'] == 'started':
            name = d.get('postprocessor', '')
            job.status = 'Assemblage de l\'image et du son…' if 'Merger' in name else 'Finalisation…'
            job.progress = 1.0
            on_update(job)

    try:
        with yt_dlp.YoutubeDL(build_options(job, hook, pp_hook)) as ydl:
            try:
                info = ydl.extract_info(job.url, download=False)
            except yt_dlp.utils.DownloadError as e:
                if 'Unsupported URL' not in str(e):
                    raise
                job.status = 'Recherche de la vidéo dans la page…'
                on_update(job)
                info = pick_longest(ydl, find_media_in_page(job.url))
                if not info:
                    raise
                if not info.get('title') or info.get('title') in ('master', 'index', 'playlist', 'p'):
                    info['title'] = page_title(job.url) or info.get('title')
            if info.get('_type') == 'playlist' and info.get('entries'):
                # Page avec plusieurs vidéos : on prend la plus longue (la vraie vidéo, pas la bande-annonce)
                entries = [e for e in info['entries'] if e]
                info = max(entries, key=lambda e: e.get('duration') or 0)
                if info.get('_type') == 'url':
                    info = ydl.extract_info(info['url'], download=False)
            job.title = info.get('title') or job.url
            fix_unknown_audio(info)
            job.status = 'Démarrage…'
            on_update(job)
            info = ydl.process_ie_result(info, download=True)
            req = (info.get('requested_downloads') or [{}])[0]
            job.file = req.get('filepath') or ydl.prepare_filename(info)
        job.state = 'done'
        job.progress = 1.0
        size = os.path.getsize(job.file) if job.file and os.path.exists(job.file) else 0
        job.status = 'Terminé ✓  ' + _fmt_size(size)
        job.speed = ''
    except Cancelled:
        job.state = 'cancel'
        job.status = 'Annulé'
    except Exception as e:
        job.state = 'error'
        msg = str(e)
        if 'DRM' in msg or 'drm' in msg:
            msg = 'Cette vidéo est protégée par DRM : elle ne peut pas être téléchargée.'
        elif 'Unsupported URL' in msg:
            msg = 'Aucune vidéo trouvée à ce lien.'
        job.status = 'Erreur : ' + msg.replace('ERROR: ', '')[:180]
    on_update(job)


def start_job(job, on_update):
    t = threading.Thread(target=run_job, args=(job, on_update), daemon=True)
    t.start()
    return t


# ---------- Mises à jour (GitHub Releases) ----------
def _ver(t):
    try:
        return tuple(int(x) for x in t.lstrip('vV').split('.')[:3])
    except Exception:
        return (0,)


def check_update():
    """Renvoie {'version', 'url'} si une version plus récente est sur GitHub, sinon None."""
    try:
        req = urllib.request.Request(f'https://api.github.com/repos/{GITHUB_REPO}/releases/latest',
                                     headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'OVYX'})
        with urllib.request.urlopen(req, timeout=8) as r:
            rel = json.loads(r.read().decode())
        tag = rel.get('tag_name', '')
        if _ver(tag) <= _ver(VERSION):
            return None
        want = 'OVYX-Windows.exe' if sys.platform == 'win32' else 'OVYX-Linux'
        url = next((a['browser_download_url'] for a in rel.get('assets', []) if a.get('name') == want), rel.get('html_url'))
        return {'version': tag.lstrip('vV'), 'url': url}
    except Exception:
        return None


# ---------- Lien ovyx:// (bouton de l'extension) ----------
def register_protocol():
    """Fait en sorte que les liens ovyx:// ouvrent cette appli (Windows et Linux)."""
    exe = sys.executable if getattr(sys, 'frozen', False) else None
    if not exe:
        return
    try:
        if sys.platform == 'win32':
            import winreg
            base = r'Software\Classes\ovyx'
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, base) as k:
                winreg.SetValueEx(k, '', 0, winreg.REG_SZ, 'URL:OVYX')
                winreg.SetValueEx(k, 'URL Protocol', 0, winreg.REG_SZ, '')
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, base + r'\DefaultIcon') as k:
                winreg.SetValueEx(k, '', 0, winreg.REG_SZ, f'"{exe}",0')
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, base + r'\shell\open\command') as k:
                winreg.SetValueEx(k, '', 0, winreg.REG_SZ, f'"{exe}" "%1"')
        elif sys.platform.startswith('linux'):
            d = os.path.join(os.path.expanduser('~'), '.local', 'share', 'applications')
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, 'ovyx.desktop'), 'w') as f:
                f.write('[Desktop Entry]\nType=Application\nName=OVYX\n'
                        f'Exec="{exe}" %u\nMimeType=x-scheme-handler/ovyx;\nTerminal=false\n')
            import subprocess
            subprocess.run(['xdg-mime', 'default', 'ovyx.desktop', 'x-scheme-handler/ovyx'],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
    except Exception:
        pass


def parse_link(arg):
    """ovyx://telecharger?url=...&f=mp3&l=en -> (url, format, langue)"""
    from urllib.parse import urlparse, parse_qs
    if arg.startswith('ovyx://telecharger'):
        q = parse_qs(urlparse(arg).query)
        return (q.get('url') or [''])[0], (q.get('f') or [None])[0], (q.get('l') or [None])[0]
    return url_from_arg(arg), None, None


def url_from_arg(arg):
    """ovyx://telecharger?url=... -> lien de la vidéo ; ovyx://maj-extension -> 'maj-extension'"""
    from urllib.parse import urlparse, parse_qs
    if arg.startswith('ovyx://maj-extension'):
        return 'maj-extension'
    if arg.startswith('ovyx:'):
        q = parse_qs(urlparse(arg).query)
        return (q.get('url') or [''])[0]
    return arg if arg.startswith(('http://', 'https://')) else ''


# ---------- Extension gérée par l'appli (mise à jour en un clic) ----------
def ext_dir():
    return os.path.join(data_dir(), 'extension')


def installed_ext_version():
    try:
        with open(os.path.join(ext_dir(), 'manifest.json'), encoding='utf-8') as f:
            return json.load(f).get('version')
    except Exception:
        return None


def update_extension():
    """Télécharge la dernière extension sur GitHub et remplace les fichiers du dossier géré.
    Renvoie la version installée. Le navigateur garde la clé (elle est dans le profil, pas dans le dossier)."""
    import io, zipfile, tempfile
    url = f'https://github.com/{GITHUB_REPO}/releases/latest/download/OVYX-extension.zip'
    req = urllib.request.Request(url, headers={'User-Agent': 'OVYX'})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read()
    z = zipfile.ZipFile(io.BytesIO(data))
    dest = ext_dir()
    tmp = tempfile.mkdtemp(prefix='ovyx-ext-', dir=data_dir())
    root = os.path.realpath(tmp)
    for m in z.infolist():
        target = os.path.realpath(os.path.join(tmp, m.filename))
        if not target.startswith(root + os.sep):      # protection contre les chemins piégés
            continue
        if m.is_dir():
            os.makedirs(target, exist_ok=True)
        else:
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with z.open(m) as src, open(target, 'wb') as out:
                shutil.copyfileobj(src, out)
    if not os.path.exists(os.path.join(tmp, 'manifest.json')):
        shutil.rmtree(tmp, ignore_errors=True)
        raise Exception('Archive de l\'extension invalide.')
    # Remplace le contenu en gardant le même dossier (même identifiant d'extension dans le navigateur)
    os.makedirs(dest, exist_ok=True)
    for name in os.listdir(dest):
        pth = os.path.join(dest, name)
        shutil.rmtree(pth, ignore_errors=True) if os.path.isdir(pth) else os.remove(pth)
    for name in os.listdir(tmp):
        shutil.move(os.path.join(tmp, name), os.path.join(dest, name))
    shutil.rmtree(tmp, ignore_errors=True)
    return installed_ext_version()
