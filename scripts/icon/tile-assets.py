"""Deterministic alpha-only extraction. Requires local Pillow 12.2.0."""
import hashlib,io,json,math,struct
from pathlib import Path
import PIL
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parents[2]
RECIPE_PATH=ROOT/'scripts/icon/tile-silhouette.json'
APPROVED_SHA='17057ce0b79de38856c5c01c7cba16b91ba2033a42fd73d137187ed3122f5944'
TARGETS={'icon.png':256,'icon-16.png':16,'icon-32.png':32,'icon-48.png':48,'icon-256.png':256,'muxcode-app.png':512,'muxcode-tray-32.png':32,'muxcode-notification-48.png':48}
sha=lambda b:hashlib.sha256(b).hexdigest()
def inputs():
 recipe=json.loads(RECIPE_PATH.read_text()); data=(ROOT/recipe['source']).read_bytes()
 assert sha(data)==recipe['source_sha256']==APPROVED_SHA,'immutable source identity'
 assert PIL.__version__==recipe['tooling']['Pillow'],'recipe Pillow version'
 src=Image.open(io.BytesIO(data)).convert('RGBA')
 assert list(src.size)==recipe['source_dimensions']
 assert src.getchannel('A').getextrema()==(255,255)
 return recipe,src
def extract(recipe,src):
 ss=recipe['coverage_supersample']; mask=Image.new('L',(src.width*ss,src.height*ss))
 ImageDraw.Draw(mask).polygon([(round(x*ss),round(y*ss)) for x,y in recipe['vertices']],fill=255)
 mask=mask.resize(src.size,Image.Resampling.BOX)
 cutout=src.copy(); cutout.putalpha(mask)
 cutout.paste((0,0,0,0),(0,0),mask.point(lambda a:255 if a==0 else 0))
 bounds=mask.getbbox(); tile=cutout.crop(bounds); span=max(tile.size)
 n=math.ceil(span/.92); gutter=max(1,math.floor(.04*n+.5)); n=span+2*gutter
 master=Image.new('RGBA',(n,n)); offset=((n-tile.width)//2,(n-tile.height)//2); master.paste(tile,offset)
 return cutout,mask,master,{'source_crop_bounds':list(bounds),'master_size':n,'master_offset':list(offset),'master_gutter':gutter}
def frame(master,size):
 tile=master.crop(master.getchannel('A').getbbox()); gutter=max(1,math.floor(size*.04+.5)); fit=(size-2*gutter)/max(tile.size)
 dims=tuple(max(1,math.floor(d*fit+.5)) for d in tile.size)
 # Premultiplied-alpha colour filtering, exported as straight RGBA.
 scaled=tile.convert('RGBa').resize(dims,Image.Resampling.LANCZOS).convert('RGBA')
 # Geometric BOX coverage prevents Lanczos alpha ringing outside the silhouette.
 coverage=tile.getchannel('A').resize(dims,Image.Resampling.BOX); scaled.putalpha(coverage)
 scaled.paste((0,0,0,0),(0,0),coverage.point(lambda a:255 if a==0 else 0))
 out=Image.new('RGBA',(size,size)); out.paste(scaled,((size-dims[0])//2,(size-dims[1])//2)); return out
def png(im):
 b=io.BytesIO(); im.save(b,format='PNG',compress_level=9); return b.getvalue()
def outputs():
 recipe,src=inputs(); _,_,master,layout=extract(recipe,src); out={recipe['master']:png(master)}; files={}
 for name,size in TARGETS.items():
  data=png(frame(master,size)); out['apps/desktop/assets/'+name]=data; files[name]={'size':size,'sha256':sha(data)}
 sizes=recipe['ico_sizes']; chunks=[png(frame(master,s)) for s in sizes]; header=struct.pack('<HHH',0,1,len(sizes)); entries=b''; offset=6+16*len(sizes)
 for size,data in zip(sizes,chunks):
  entries+=struct.pack('<BBBBHHII',size%256,size%256,0,0,1,32,len(data),offset); offset+=len(data)
 ico=header+entries+b''.join(chunks); out['apps/desktop/assets/icon.ico']=ico; files['icon.ico']={'entries':sizes,'sha256':sha(ico)}
 manifest={'generator':'scripts/icon/build-icon.mjs','design':'MUX-03 original tile, exterior transparency only','source':recipe['source'],'source_sha256':APPROVED_SHA,'master':recipe['master'],'master_sha256':sha(out[recipe['master']]),'recipe':'scripts/icon/tile-silhouette.json','recipe_sha256':sha(RECIPE_PATH.read_bytes()),'layout':layout,'tooling':{'Pillow':PIL.__version__},'files':files}
 out['apps/desktop/assets/icon-manifest.json']=(json.dumps(manifest,indent=2)+'\n').encode(); return out
if __name__=='__main__':
 for path,data in outputs().items(): (ROOT/path).write_bytes(data)
 print('Generated transparent original tile master and 9 shipping derivatives.')
