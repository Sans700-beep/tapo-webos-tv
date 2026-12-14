#!/usr/bin/env python3
"""Empaqueta la app para webOS (.ipk) sin herramientas externas: python3 build.py"""
import gzip, io, json, os, tarfile, time

ROOT = os.path.dirname(os.path.abspath(__file__))
APP = json.load(open(os.path.join(ROOT, 'app/appinfo.json'), encoding='utf-8'))
AID, VER = APP['id'], APP['version']
SID = json.load(open(os.path.join(ROOT, 'service/package.json'), encoding='utf-8'))['name']
NOW = int(time.time())

def targz(entries):
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode='w', format=tarfile.GNU_FORMAT) as t:
        dirs = set()
        for name, data in entries:
            parts = name.split('/')[:-1]
            for i in range(1, len(parts) + 1):
                d = '/'.join(parts[:i])
                if d not in dirs:
                    dirs.add(d)
                    x = tarfile.TarInfo(d + '/'); x.type = tarfile.DIRTYPE; x.mode = 0o755; x.mtime = NOW; t.addfile(x)
            x = tarfile.TarInfo(name); x.size = len(data); x.mode = 0o644; x.mtime = NOW
            t.addfile(x, io.BytesIO(data))
    return gzip.compress(raw.getvalue(), 9)

def tree(src, dst):
    out = []
    for base, dirs, files in os.walk(os.path.join(ROOT, src)):
        dirs.sort()
        for f in sorted(files):
            if f.startswith('.'):
                continue
            p = os.path.join(base, f)
            out.append((dst + '/' + os.path.relpath(p, os.path.join(ROOT, src)), open(p, 'rb').read()))
    return out

data = tree('app', 'usr/palm/applications/' + AID) + tree('service', 'usr/palm/services/' + SID)
data.append(('usr/palm/packages/%s/packageinfo.json' % AID, json.dumps({'id': AID, 'version': VER, 'app': AID, 'services': [SID]}, indent=2).encode()))
size = sum(len(d) for _, d in data)
control = ('Package: %s\nVersion: %s\nSection: misc\nPriority: optional\nArchitecture: all\nInstalled-Size: %d\nMaintainer: N/A <nobody@example.com>\n'
           'Description: This is a webOS application.\nwebOS-Package-Format-Version: 2\nwebOS-Packager-Version: x.y.x\n' % (AID, VER, size)).encode()

def ar(members):
    out = b'!<arch>\n'
    for n, d in members:
        out += ('%-16s%-12d%-6d%-6d%-8s%-10d`\n' % (n, NOW, 0, 0, '100644', len(d))).encode() + d + (b'\n' if len(d) % 2 else b'')
    return out

dst = os.path.join(ROOT, '%s_%s_all.ipk' % (AID, VER))
open(dst, 'wb').write(ar([('debian-binary', b'2.0\n'), ('control.tar.gz', targz([('control', control)])), ('data.tar.gz', targz(data))]))
print(os.path.basename(dst), os.path.getsize(dst), 'bytes')
