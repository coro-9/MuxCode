"""Bounded decoded asset gate and one proof sheet; no desktop inspection."""
import io,json,struct,sys
from pathlib import Path
from PIL import Image,ImageChops,ImageDraw,ImageFont
sys.dont_write_bytecode = True
sys.path.insert(0,str(Path(__file__).resolve().parent))
from importlib import import_module
m=import_module('tile-assets')
r,src=m.inputs(); cutout,mask,master,layout=m.extract(r,src)
# Independent source-space witnesses: dark gaps, side surfaces, rim, all corners.
inside=[(620,600),(420,620),(820,720),(200,620),(1050,600),(620,1050),(620,118),(119,620),(1133,620),(620,1126),(220,180),(1030,180),(180,1030),(1060,1030)]
for p in inside: assert mask.getpixel(p)==255,('opaque tile witness',p)
for p in [(0,0),(1253,0),(0,1253),(1253,1253),(115,115),(1135,115),(115,1130),(1135,1130),(626,90),(626,1160)]: assert mask.getpixel(p)==0,('exterior witness',p)
interior=mask.point(lambda a:255 if a==255 else 0)
difference=ImageChops.difference(src.convert('RGB'),cutout.convert('RGB'))
assert ImageChops.multiply(difference,Image.merge('RGB',(interior,)*3)).getbbox() is None,'interior RGB changed'
assert mask.histogram()[255]>900000,'entire opaque tile retained'
dark=sum(1 for pixel,a in zip(src.getdata(),mask.getdata()) if a==255 and max(pixel[:3])<20)
assert dark>100000,'dark interior retained'
expected=m.outputs() # Second complete generation with identical tooling, compared byte-for-byte.
for path,data in expected.items(): assert (m.ROOT/path).read_bytes()==data,('deterministic derivative bytes',path)

def validate(im,label):
 a=im.getchannel('A'); assert a.getextrema()==(0,255),(label,'real alpha')
 assert all(a.getpixel(p)==0 for p in [(0,0),(im.width-1,0),(0,im.height-1),(im.width-1,im.height-1)])
 x0,y0,x1,y1=a.getbbox(); assert x0>=1 and y0>=1 and x1<im.width and y1<im.height,(label,'clipped canvas')
 assert im.getpixel((im.width//2,im.height//2))[3]==255,(label,'dark center not opaque')
 return {'alpha_range':list(a.getextrema()),'transparent_pixels':a.histogram()[0],'alpha_bbox':list(a.getbbox())}
results={'source_sha256':m.sha((m.ROOT/r['source']).read_bytes()),'source_dimensions':list(src.size),'source_alpha_range':[255,255],'layout':layout,'opaque_source_pixels':mask.histogram()[255],'dark_interior_pixels_preserved':dark,'interior_RGB_exact':True,'deterministic_outputs':len(expected),'master':validate(Image.open(m.ROOT/r['master']).convert('RGBA'),'master'),'frames':{}}
ico_data=(m.ROOT/'apps/desktop/assets/icon.ico').read_bytes(); ico=Image.open(io.BytesIO(ico_data)); assert ico.ico.sizes()=={(s,s) for s in r['ico_sizes']}
for i,s in enumerate(r['ico_sizes']):
 at=6+16*i; length,offset=struct.unpack_from('<II',ico_data,at+8)
 assert ico_data[offset:offset+8]==b'\x89PNG\r\n\x1a\n','PNG alpha frames; no legacy AND mask'
 decoded=ico.ico.getimage((s,s)).convert('RGBA'); desired=m.frame(master,s)
 assert decoded.tobytes()==desired.tobytes(),('decoded ICO artwork',s)
 results['frames'][str(s)]=validate(decoded,str(s))
for name,size in m.TARGETS.items():
 im=Image.open(m.ROOT/'apps/desktop/assets'/name).convert('RGBA'); assert im.size==(size,size)
 assert im.tobytes()==m.frame(master,size).tobytes(),('direct master derivation',name)
 validate(im,name)
ev=m.ROOT/'evidence/muxcode-mux03-brand-ux/repair-icon-transparency-halo'
(ev/'asset-gate.json').write_text(json.dumps(results,indent=2)+'\n')
# One labeled proof sheet. No checkerboard pixels exist in any shipping derivative.
sheet=Image.new('RGB',(1400,550),'#edf0f4'); d=ImageDraw.Draw(sheet)
font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',18); small=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',15)
d.text((24,15),'MUX-03 | original tile, exterior cutout | ASSET EVIDENCE ONLY',font=font,fill='#17202c')
for i,(name,color) in enumerate([('WHITE','#ffffff'),('MEDIUM GRAY','#808080'),('BLUE','#236aca'),('CHECKERBOARD',None)]):
 x=24+i*344; d.text((x,50),name,font=small,fill='#17202c'); bg=Image.new('RGBA',(320,440),color or '#ddd')
 if color is None:
  bd=ImageDraw.Draw(bg)
  for yy in range(0,440,16):
   for xx in range(0,320,16): bd.rectangle((xx,yy,xx+15,yy+15),fill='#ddd' if (xx//16+yy//16)%2 else '#aaa')
 bg.alpha_composite(m.frame(master,300),(10,5))
 for j,s in enumerate([16,32,48]):
  px=30+j*96; bg.alpha_composite(ico.ico.getimage((s,s)).convert('RGBA'),(px,340))
  ImageDraw.Draw(bg).text((px,400),f'{s} px',font=small,fill='black')
 sheet.paste(bg.convert('RGB'),(x,75))
d.text((24,525),'Large views: 300 px. Small examples: decoded ICO frames at native 16 / 32 / 48 px. Original source preserved.',font=small,fill='#17202c')
sheet.save(ev/'asset-proof-sheet.png')
print(json.dumps({'ASSET_GATE':'PASS','ICO_frames':r['ico_sizes'],'interior_RGB_exact':True,'dark_pixels':dark,'deterministic_outputs':len(expected),'layout':layout}))
