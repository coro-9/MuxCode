"""Decode every installed ICO entry; reject any opaque exterior, including 16px."""
import io,json,struct,sys
from pathlib import Path
from PIL import Image
SIZES=[16,20,24,32,40,48,64,128,256]
def decode(data):
 assert struct.unpack_from('<HHH',data)==(0,1,len(SIZES)), 'ICO header/frame count'
 frames=[]
 for i in range(len(SIZES)):
  w,h,colors,reserved,planes,bpp,length,offset=struct.unpack_from('<BBBBHHII',data,6+16*i)
  w=w or 256; h=h or 256
  assert (w,h)==(SIZES[i],SIZES[i]) and bpp==32,'expected dimensions/bpp'
  assert offset>=6+16*len(SIZES) and offset+length<=len(data),'frame bounds'
  payload=data[offset:offset+length]
  im=Image.open(io.BytesIO(payload)); assert im.mode=='RGBA' and im.size==(w,h),'decoded dimensions/alpha'
  frames.append(im)
 return frames

def validate(data,authority):
 frames=decode(data); refs=decode(authority); rows=[]
 for im,ref in zip(frames,refs):
  n=im.width; a=im.getchannel('A'); assert a.getextrema()==(0,255),f'{n}: alpha range'
  perimeter=[a.getpixel(p) for k in range(n) for p in [(k,0),(k,n-1),(0,k),(n-1,k)]]
  assert max(perimeter)==0,f'{n}: opaque exterior/perimeter'
  assert all(a.getpixel(p)==0 for p in [(0,0),(n-1,0),(0,n-1),(n-1,n-1)]),f'{n}: corners'
  assert all(x[3]==0 for x,y in zip(im.get_flattened_data(),ref.get_flattened_data()) if y[3]==0),f'{n}: outside authority silhouette'
  assert im.tobytes()==ref.tobytes(),f'{n}: obsolete artwork'
  rows.append({'nominal':[n,n],'decoded':list(im.size),'bpp':32,'mode':im.mode,'alpha_range':[0,255],'transparent_corners':True,'perimeter_max_alpha':max(perimeter),'corrected_RGBA_exact':True})
 return rows

def encode(frames):
 payload=[]; entries=[]; offset=6+16*len(frames)
 for im in frames:
  b=io.BytesIO(); im.save(b,format='PNG'); raw=b.getvalue(); n=im.width
  entries.append(struct.pack('<BBBBHHII',n%256,n%256,0,0,1,32,len(raw),offset)); payload.append(raw); offset+=len(raw)
 return struct.pack('<HHH',0,1,len(frames))+b''.join(entries+payload)

if __name__=='__main__':
 if sys.argv[1]=='--stale16':
  frames=decode(Path(sys.argv[2]).read_bytes()); frames[0]=Image.new('RGBA',(16,16),(216,216,216,255))
  Path(sys.argv[3]).write_bytes(encode(frames)); sys.exit(0)
 authority=Path(sys.argv[1]).read_bytes(); report={}
 for name in sys.argv[2:]: report[name]=validate(Path(name).read_bytes(),authority)
 # A valid container and all the larger correct frames must not mask one stale frame.
 rejected=[]
 for i,n in enumerate(SIZES):
  frames=decode(authority); frames[i]=Image.new('RGBA',(n,n),(216,216,216,255))
  try: validate(encode(frames),authority)
  except AssertionError: rejected.append(n)
  else: raise AssertionError(f'validator accepted opaque {n}px mutation')
 print(json.dumps({'frames':report,'opaque_mutations_rejected':rejected},indent=2))
