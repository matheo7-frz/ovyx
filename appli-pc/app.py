"""OVYX — appli Windows / Linux. Fait par math_0235."""
import os
import subprocess
import sys
import threading

from PySide6.QtCore import QObject, Qt, QTimer, QUrl, Signal
from PySide6.QtNetwork import QLocalServer, QLocalSocket
from PySide6.QtGui import QDesktopServices, QGuiApplication, QIcon, QPixmap
from PySide6.QtWidgets import (QMessageBox, QApplication, QComboBox, QFileDialog, QFrame, QHBoxLayout, QLabel, QLineEdit,
                               QProgressBar, QPushButton, QScrollArea, QStackedWidget, QVBoxLayout, QWidget)

import core


def res(path):
    base = getattr(sys, '_MEIPASS', os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, path)


CSS = """
* { font-family: 'Segoe UI', 'Inter', 'Noto Sans', sans-serif; color: #f2eefa; }
QWidget#root { background: #0b0812; }
QLabel#brand { font-size: 26px; font-weight: 800; letter-spacing: 1px; }
QLabel#by, QLabel.dim { color: #9a8fb0; font-size: 12px; }
QLabel#lic { padding: 6px 12px; border-radius: 12px; font-weight: 600; font-size: 12px; }
QLabel#h1 { font-size: 22px; font-weight: 800; }
QLineEdit { background: #151020; border: 1px solid #2a2238; border-radius: 10px; padding: 12px 14px; font-size: 14px; selection-background-color: #ff1e50; }
QLineEdit:focus { border-color: #ff1e50; }
QComboBox { background: #151020; border: 1px solid #2a2238; border-radius: 10px; padding: 11px 12px; font-size: 13px; min-width: 120px; }
QComboBox:disabled { color: #5a5070; }
QComboBox QAbstractItemView { background: #151020; border: 1px solid #2a2238; selection-background-color: #ff1e50; }
QPushButton { background: #ff1e50; border: 0; border-radius: 10px; padding: 12px 20px; font-weight: 700; font-size: 14px; }
QPushButton:hover { background: #ff3d68; }
QPushButton:disabled { background: #3a2a3a; color: #8a7a8a; }
QPushButton.ghost { background: transparent; border: 1px solid #2a2238; color: #c9c0da; font-weight: 600; }
QPushButton.ghost:hover { border-color: #00e6ff; color: #fff; }
QPushButton.discord { background: #5865f2; }
QPushButton.discord:hover { background: #6d78f5; }
QPushButton.small { padding: 6px 12px; font-size: 12px; }
QFrame.card { background: #151020; border: 1px solid #221a30; border-radius: 14px; }
QProgressBar { background: #221a30; border: 0; border-radius: 4px; height: 8px; }
QProgressBar::chunk { border-radius: 4px; background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #ff1e50, stop:1 #00e6ff); }
QScrollArea { border: 0; background: transparent; }
QScrollBar:vertical { background: transparent; width: 8px; }
QScrollBar::handle:vertical { background: #2a2238; border-radius: 4px; }
"""


def klass(w, name):
    w.setProperty('class', name)
    return w


class Bus(QObject):
    job = Signal(object)
    lic = Signal(object)
    update = Signal(object)
    ext = Signal(object)


class JobCard(QFrame):
    def __init__(self, job):
        super().__init__()
        klass(self, 'card')
        self.job = job
        lay = QVBoxLayout(self)
        lay.setContentsMargins(16, 14, 16, 14)
        top = QHBoxLayout()
        self.title = QLabel(job.url)
        self.title.setStyleSheet('font-weight:700; font-size:14px;')
        self.title.setMinimumWidth(10)
        top.addWidget(self.title, 1)
        self.btn = klass(QPushButton('Annuler'), 'ghost')
        self.btn.setProperty('class', 'ghost small')
        self.btn.clicked.connect(self.action)
        top.addWidget(self.btn)
        lay.addLayout(top)
        self.bar = QProgressBar()
        self.bar.setTextVisible(False)
        self.bar.setFixedHeight(8)
        self.bar.setRange(0, 1000)
        lay.addWidget(self.bar)
        bottom = QHBoxLayout()
        self.status = klass(QLabel(job.status), 'dim')
        self.speed = klass(QLabel(''), 'dim')
        bottom.addWidget(self.status, 1)
        bottom.addWidget(self.speed)
        lay.addLayout(bottom)

    def refresh(self):
        j = self.job
        fm = self.title.fontMetrics()
        self.title.setText(fm.elidedText(j.title, Qt.ElideRight, max(200, self.width() - 160)))
        self.bar.setValue(int(j.progress * 1000))
        self.status.setText(j.status)
        self.speed.setText(j.speed)
        if j.state == 'error':
            self.status.setStyleSheet('color:#ff5c7a;')
        if j.state == 'done':
            self.status.setStyleSheet('color:#3dffa0;')
            self.btn.setText('Ouvrir le dossier')
        elif j.state in ('error', 'cancel'):
            self.btn.setText('Retirer')

    def action(self):
        j = self.job
        if j.state in ('wait', 'run'):
            j.cancelled = True
            self.btn.setEnabled(False)
        elif j.state == 'done' and j.file:
            open_in_folder(j.file)
        else:
            self.setParent(None)
            self.deleteLater()


def open_in_folder(path):
    try:
        if sys.platform == 'win32':
            subprocess.Popen(['explorer', '/select,', os.path.normpath(path)])
        else:
            QDesktopServices.openUrl(QUrl.fromLocalFile(os.path.dirname(path)))
    except Exception:
        pass


class Main(QWidget):
    def __init__(self):
        super().__init__()
        self.setObjectName('root')
        self.setWindowTitle('OVYX')
        self.setWindowIcon(QIcon(res('assets/logo.png')))
        self.resize(860, 640)
        self.cfg = core.Config()
        self.bus = Bus()
        self.bus.job.connect(self.on_job)
        self.bus.lic.connect(self.on_license)
        self.bus.update.connect(self.on_update)
        self.bus.ext.connect(self.on_ext)
        self.cards = {}
        self.unlocked = False

        root = QVBoxLayout(self)
        root.setContentsMargins(26, 20, 26, 20)
        root.setSpacing(16)

        # En-tête
        head = QHBoxLayout()
        logo = QLabel()
        logo.setPixmap(QPixmap(res('assets/logo.png')).scaled(44, 44, Qt.KeepAspectRatio, Qt.SmoothTransformation))
        head.addWidget(logo)
        names = QVBoxLayout()
        names.setSpacing(0)
        brand = QLabel('OV<span style="color:#ff1e50">YX</span>')
        brand.setObjectName('brand')
        by = QLabel('fait par math_0235')
        by.setObjectName('by')
        names.addWidget(brand)
        names.addWidget(by)
        head.addLayout(names)
        head.addStretch()
        self.upd = QPushButton('')
        self.upd.setProperty('class', 'small')
        self.upd.setStyleSheet('background:#00e6ff; color:#04121a;')
        self.upd.hide()
        head.addWidget(self.upd)
        self.lic = QLabel('')
        self.lic.setObjectName('lic')
        head.addWidget(self.lic)
        root.addLayout(head)

        self.stack = QStackedWidget()
        root.addWidget(self.stack, 1)
        self.stack.addWidget(self.build_lock())
        self.stack.addWidget(self.build_main())
        self.stack.setCurrentIndex(1 if self.cfg.get('key') else 0)

        self.check_license()
        threading.Thread(target=lambda: self.bus.update.emit(core.check_update()), daemon=True).start()
        if not core.installed_ext_version():
            self.update_ext(show=False)
        # Signal « en ligne » toutes les 10 minutes (compteurs du site)
        self.ping_timer = QTimer(self)
        self.ping_timer.timeout.connect(lambda: self.cfg.get('key') and self.check_license())
        self.ping_timer.start(10 * 60 * 1000)
        self.clip_timer = QTimer(self)
        self.clip_timer.timeout.connect(self.peek_clipboard)
        self.clip_timer.start(1200)
        self.last_clip = ''

    # ----- Écran de la clé -----
    def build_lock(self):
        w = QWidget()
        lay = QVBoxLayout(w)
        lay.addStretch()
        box = klass(QFrame(), 'card')
        box.setMaximumWidth(480)
        b = QVBoxLayout(box)
        b.setContentsMargins(32, 30, 32, 30)
        b.setSpacing(12)
        self.lock_title = QLabel('Active ton accès')
        self.lock_title.setObjectName('h1')
        self.lock_title.setAlignment(Qt.AlignCenter)
        self.lock_text = klass(QLabel("Crée ton compte avec Discord sur le site : tu as 1 mois gratuit. "
                                      "Copie ensuite ta clé d'accès ici."), 'dim')
        self.lock_text.setWordWrap(True)
        self.lock_text.setAlignment(Qt.AlignCenter)
        self.lock_text.setStyleSheet('font-size:13px;')
        site = klass(QPushButton('Créer mon compte avec Discord'), 'discord')
        site.clicked.connect(lambda: QDesktopServices.openUrl(QUrl(core.SITE + '/compte.html')))
        self.key_in = QLineEdit()
        self.key_in.setPlaceholderText('OVYX-XXXX-XXXX-XXXX')
        self.key_in.setAlignment(Qt.AlignCenter)
        self.key_in.returnPressed.connect(self.activate)
        go = QPushButton('Activer')
        go.clicked.connect(self.activate)
        self.key_msg = QLabel('')
        self.key_msg.setStyleSheet('color:#ff5c7a; font-size:12px;')
        self.key_msg.setAlignment(Qt.AlignCenter)
        self.key_msg.setWordWrap(True)
        for x in (self.lock_title, self.lock_text, site, self.key_in, go, self.key_msg):
            b.addWidget(x)
        row = QHBoxLayout()
        row.addStretch()
        row.addWidget(box, 1)
        row.addStretch()
        lay.addLayout(row)
        lay.addStretch()
        return w

    # ----- Écran principal -----
    def build_main(self):
        w = QWidget()
        lay = QVBoxLayout(w)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(12)
        row = QHBoxLayout()
        self.url = QLineEdit()
        self.url.setPlaceholderText('Colle le lien de la vidéo (YouTube, TikTok, Twitch, X, Instagram, n\'importe quel site…)')
        self.url.returnPressed.connect(self.add)
        row.addWidget(self.url, 1)
        paste = klass(QPushButton('Coller'), 'ghost')
        paste.clicked.connect(lambda: self.url.setText(QGuiApplication.clipboard().text().strip()))
        row.addWidget(paste)
        lay.addLayout(row)

        row2 = QHBoxLayout()
        self.fmt = QComboBox()
        for label, val in core.FORMATS:
            self.fmt.addItem(label, val)
        self.fmt.setCurrentIndex(1 if self.cfg.get('fmt') == 'mp3' else 0)
        self.fmt.currentIndexChanged.connect(self.on_fmt)
        row2.addWidget(self.fmt)
        self.quality = QComboBox()
        for label, val in core.QUALITIES:
            self.quality.addItem(label, val)
        self.quality.setEnabled(self.fmt.currentData() == 'mp4')
        row2.addWidget(self.quality)
        self.lang = QComboBox()
        for label, val in core.LANGS:
            self.lang.addItem(label, val)
        self.lang.setCurrentIndex([v for _, v in core.LANGS].index(self.cfg.get('lang') or 'fr'))
        self.lang.currentIndexChanged.connect(lambda: self.cfg.set('lang', self.lang.currentData()))
        self.lang.setToolTip('Langue du son (si le site en propose plusieurs)')
        row2.addWidget(self.lang)
        self.folder = klass(QPushButton('📁  ' + self.cfg.get('out_dir')), 'ghost')
        self.folder.clicked.connect(self.pick_folder)
        row2.addWidget(self.folder, 1)
        self.go = QPushButton('⬇  Télécharger')
        self.go.clicked.connect(self.add)
        row2.addWidget(self.go)
        lay.addLayout(row2)

        hint = klass(QLabel('La vraie vidéo entière, avec le son, dans un seul fichier. Tes cookies et tes comptes ne sont jamais touchés.'), 'dim')
        lay.addWidget(hint)

        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        holder = QWidget()
        holder.setStyleSheet('background: transparent;')
        self.list = QVBoxLayout(holder)
        self.list.setSpacing(10)
        self.list.setContentsMargins(0, 4, 4, 4)
        self.empty = klass(QLabel('🎬\n\nAucun téléchargement pour l\'instant.\nCopie un lien de vidéo : OVYX le repère tout seul.'), 'dim')
        self.empty.setAlignment(Qt.AlignCenter)
        self.empty.setStyleSheet('font-size:14px; padding:60px;')
        self.list.addWidget(self.empty)
        self.list.addStretch()
        scroll.setWidget(holder)
        lay.addWidget(scroll, 1)

        foot = QHBoxLayout()
        acc = klass(QPushButton('Mon compte'), 'ghost small')
        acc.clicked.connect(lambda: QDesktopServices.openUrl(QUrl(core.SITE + '/compte.html')))
        extb = klass(QPushButton('🧩 Extension'), 'ghost small')
        extb.clicked.connect(lambda: self.update_ext(show=True))
        foot.addWidget(extb)
        chg = klass(QPushButton('Changer de clé'), 'ghost small')
        chg.clicked.connect(self.change_key)
        foot.addWidget(acc)
        foot.addWidget(chg)
        foot.addStretch()
        foot.addWidget(klass(QLabel('v' + core.VERSION), 'dim'))
        lay.addLayout(foot)
        return w

    # ----- Clé -----
    def check_license(self, key=None):
        def work():
            self.bus.lic.emit(core.license_status(self.cfg, key))
        threading.Thread(target=work, daemon=True).start()

    def activate(self):
        k = self.key_in.text().strip()
        if k:
            self.key_msg.setStyleSheet('color:#9a8fb0; font-size:12px;')
            self.key_msg.setText('Vérification…')
            self.check_license(k)

    def change_key(self):
        self.cfg.set('key', None)
        self.cfg.set('last_result', None)
        self.on_license({'ok': False, 'mode': 'nokey'})

    def on_fmt(self):
        self.cfg.set('fmt', self.fmt.currentData())
        self.quality.setEnabled(self.fmt.currentData() == 'mp4')

    # ----- Extension gérée par l'appli -----
    def update_ext(self, show=False):
        def work():
            try:
                self.bus.ext.emit({'ok': True, 'version': core.update_extension(), 'show': show})
            except Exception as e:
                self.bus.ext.emit({'ok': False, 'error': str(e), 'show': True})
        threading.Thread(target=work, daemon=True).start()

    def on_ext(self, r):
        if not r.get('show'):
            return
        if r['ok']:
            path = core.ext_dir()
            QGuiApplication.clipboard().setText(path)
            self.last_clip = path
            QMessageBox.information(self, 'Extension OVYX',
                f"Extension OVYX {r['version']} prête ✓\n\n"
                f"Dossier (déjà copié) :\n{path}\n\n"
                "Première fois seulement :\n"
                "1. Ouvre opera://extensions (ou chrome://extensions)\n"
                "2. Active le « Mode développeur »\n"
                "3. Si une ancienne extension OVYX est là, supprime-la\n"
                "4. « Charger l'extension non empaquetée » → colle le dossier\n\n"
                "Ensuite, le bouton « Mettre à jour » de l'extension fait tout tout seul.")
        else:
            QMessageBox.warning(self, 'Extension OVYX', 'Mise à jour impossible : ' + r.get('error', ''))

    def receive(self, url):
        """Lien reçu de l'extension (ovyx://) : on lance le téléchargement."""
        if url == 'maj-extension':
            self.update_ext(show=False)
            return
        if not url:
            return
        url, f, l = core.parse_link(url)
        if f in ('mp4', 'mp3'):
            self.fmt.setCurrentIndex(1 if f == 'mp3' else 0)
        if l in ('fr', 'en', 'orig'):
            self.lang.setCurrentIndex([v for _, v in core.LANGS].index(l))
        self.showNormal(); self.raise_(); self.activateWindow()
        self.url.setText(url)
        if self.unlocked:
            self.add()
        else:
            self.pending = url

    def on_license(self, r):
        self.unlocked = r.get('ok', False)
        if self.unlocked and getattr(self, 'pending', None):
            self.url.setText(self.pending); self.pending = None
            QTimer.singleShot(200, self.add)
        if r.get('ok'):
            self.stack.setCurrentIndex(1)
            if r.get('owner'):
                self.lic.setText('👑 Créateur · accès à vie')
                self.lic.setStyleSheet('background:#ffd36b18; color:#ffd36b;')
            elif r['mode'] == 'pro':
                self.lic.setText('⭐ Premium' + (' · ' + r['name'] if r.get('name') else ''))
                self.lic.setStyleSheet('background:#ffd36b18; color:#ffd36b;')
            else:
                d = r.get('days', 0)
                self.lic.setText(f'🎁 Essai gratuit : {d} jour{"s" if d > 1 else ""}')
                self.lic.setStyleSheet('background:#00e6ff15; color:#00e6ff;')
        else:
            self.lic.setText('')
            self.lic.setStyleSheet('')
            self.stack.setCurrentIndex(0)
            if r.get('mode') == 'expired':
                self.lock_title.setText('Ton accès est terminé')
                self.lock_text.setText('Ton mois gratuit ou ton abonnement est fini. Abonne-toi sur le site pour continuer.')
            if r.get('error'):
                self.key_msg.setStyleSheet('color:#ff5c7a; font-size:12px;')
                self.key_msg.setText(r['error'])
            else:
                self.key_msg.setText('')

    def on_update(self, u):
        if not u:
            return
        self.upd.setText('⬆  Mise à jour ' + u['version'])
        self.upd.clicked.connect(lambda: QDesktopServices.openUrl(QUrl(u['url'])))
        self.upd.show()

    # ----- Téléchargements -----
    def pick_folder(self):
        d = QFileDialog.getExistingDirectory(self, 'Dossier de téléchargement', self.cfg.get('out_dir'))
        if d:
            self.cfg.set('out_dir', d)
            self.folder.setText('📁  ' + d)

    def peek_clipboard(self):
        if not self.isActiveWindow():
            return
        t = QGuiApplication.clipboard().text().strip()
        if t != self.last_clip:
            self.last_clip = t
            if t.startswith(('http://', 'https://')) and ' ' not in t and not self.url.text():
                self.url.setText(t)

    def add(self):
        if not self.unlocked:
            return
        u = self.url.text().strip()
        if not u.startswith(('http://', 'https://')):
            self.url.setFocus()
            return
        job = core.Job(u, self.quality.currentData(), self.cfg.get('out_dir'), self.fmt.currentData(), self.lang.currentData())
        card = JobCard(job)
        self.cards[id(job)] = card
        self.empty.hide()
        self.list.insertWidget(0, card)
        self.url.clear()
        core.start_job(job, self.bus.job.emit)

    def on_job(self, job):
        card = self.cards.get(id(job))
        if card:
            card.refresh()


def main():
    if sys.platform == 'win32':
        try:
            import ctypes
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID('math0235.ovyx')
        except Exception:
            pass
    app = QApplication(sys.argv)
    arg = sys.argv[1] if len(sys.argv) > 1 else ''
    link = 'maj-extension' if arg.startswith('ovyx://maj-extension') else arg if (arg.startswith('ovyx:') or arg.startswith('http')) else ''

    # Une seule fenêtre OVYX : si elle est déjà ouverte, on lui envoie le lien et on s'arrête
    name = 'ovyx-math0235'
    sock = QLocalSocket()
    sock.connectToServer(name)
    if sock.waitForConnected(300):
        sock.write((link or 'show').encode())
        sock.waitForBytesWritten(1000)
        sock.disconnectFromServer()
        return
    QLocalServer.removeServer(name)
    server = QLocalServer()
    server.listen(name)

    core.register_protocol()
    app.setStyleSheet(CSS)
    w = Main()
    w.show()

    def incoming():
        c = server.nextPendingConnection()
        if c and c.waitForReadyRead(1000):
            msg = bytes(c.readAll()).decode(errors='ignore')
            if msg == 'show':
                w.showNormal(); w.raise_(); w.activateWindow()
            else:
                w.receive(msg)
    server.newConnection.connect(incoming)

    if link:
        QTimer.singleShot(0, lambda: w.receive(link))
    sys.exit(app.exec())


if __name__ == '__main__':
    main()
