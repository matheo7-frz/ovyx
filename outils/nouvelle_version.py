"""Change le numéro de version partout : python outils/nouvelle_version.py 1.1.0"""
import json, re, sys, pathlib

v = sys.argv[1].lstrip('v')
assert re.fullmatch(r'\d+\.\d+\.\d+', v), 'Format : 1.2.3'
root = pathlib.Path(__file__).resolve().parent.parent

m = root / 'extension/manifest.json'
d = json.loads(m.read_text(encoding='utf-8')); d['version'] = v
m.write_text(json.dumps(d, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')

c = root / 'appli-pc/core.py'
c.write_text(re.sub(r"VERSION = '[^']+'", f"VERSION = '{v}'", c.read_text(encoding='utf-8')), encoding='utf-8')

g = root / 'android/app/build.gradle.kts'
t = g.read_text(encoding='utf-8')
code = int(re.search(r'versionCode = (\d+)', t).group(1)) + 1
t = re.sub(r'versionCode = \d+', f'versionCode = {code}', t)
t = re.sub(r'versionName = "[^"]+"', f'versionName = "{v}"', t)
g.write_text(t, encoding='utf-8')

print(f'Version {v} (Android versionCode {code}). Ensuite : git commit puis git push (GitHub publie la version tout seul)')
