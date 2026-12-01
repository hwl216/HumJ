# Analyze burst-*.png screen captures (ASCII only; avoid non-ASCII characters in this file)
param([string]$Tag = 'transparent')
$py = 'C:\Users\legion\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe'
& $py -c @"
import glob, numpy as np
from PIL import Image
files = sorted(glob.glob(r'.selftest/burst-$Tag-*.png'))
base = None
print(f'{len(files)} frames')
for f in files:
    im = np.array(Image.open(f).convert('RGB')).astype(int)
    if base is None: base = im
    lum = im.mean(axis=2)
    d = np.abs(im - base).mean(axis=2)
    h, w = d.shape
    pill = (d[h-60:h, w-700:w] > 8).mean()*100        # bottom-right pill zone
    hud  = (d[0:140, 0:520] > 8).mean()*100           # top-left HUD zone
    ratio = (lum.mean()+1)/(base.mean(axis=2).mean()+1)
    print(f'{f.split(chr(92))[-1]:28s} mean={im.mean():6.1f} std={im.std():5.1f} vs-frame0 changed={((d>8).mean()*100):5.1f}%  pillZone={pill:5.1f}%  hudZone={hud:5.1f}%  lumaRatio={ratio:.2f}')
"@