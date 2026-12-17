# crop.py SRC OUT x0 y0 x1 y1  -> crops a browser screenshot into docs/fsm-presentation/screenshots
import sys
from PIL import Image
src, out, *box = sys.argv[1:]
Image.open(src).convert("RGB").crop(tuple(int(b) for b in box)).save(out)
print(out, Image.open(out).size)
