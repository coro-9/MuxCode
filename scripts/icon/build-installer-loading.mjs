// Maker-only branded Squirrel animation. Existing approved logo and bundled Inter.
// No acquisition, package build, installer execution or external artwork.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const app = path.join(root, 'apps/desktop');
const require = createRequire(path.join(app, 'package.json'));
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const logoPath = path.join(app, 'assets/icon.png');
const fontPath = path.join(app, 'assets/fonts/inter/regular.ttf');
const logoPin = '34ff2a46e87feec0a898952b4419b2ce2f35622845251e7153b6faa42c9f0327';
const fontPin = '29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031';
if (sha(fs.readFileSync(logoPath)) !== logoPin || sha(fs.readFileSync(fontPath)) !== fontPin) throw Error('Approved logo/font changed');
if (!GlobalFonts.registerFromPath(fontPath, 'MuxCode Installer')) throw Error('Bundled Inter registration failed');
const logo = await loadImage(logoPath);
const width = 400, height = 300, frames = 48, delayCs = 5;
const bar = { x: 68, y: 250, width: 264, height: 3 };
const delta = { x: 66, y: 247, width: 268, height: 9 };
const palette = [];
for (let n = 0; n < 224; n++) { const gray = Math.round(n * 255 / 223); palette.push([gray,gray,gray]); }
for (let n = 0; n < 32; n++) { const t = n / 31; palette.push([Math.round(18+93*t),Math.round(18+180*t),Math.round(18+216*t)]); }
const paletteCache = new Map();
function indices(rgba) {
  const out = Buffer.alloc(rgba.length / 4);
  for (let at = 0; at < out.length; at++) {
    const r=rgba[at*4],g=rgba[at*4+1],b=rgba[at*4+2],key=(r<<16)|(g<<8)|b;
    let selected=paletteCache.get(key);
    if(selected===undefined){let best=Infinity;for(let p=0;p<256;p++){const q=palette[p],distance=(r-q[0])**2+(g-q[1])**2+(b-q[2])**2;if(distance<best){best=distance;selected=p;}}paletteCache.set(key,selected);}
    out[at]=selected;
  }
  return out;
}
// Literal GIF LZW with frequent clear codes keeps code width fixed at9 bits.
// Small delta rectangles keep the final animated asset comfortably below1MiB.
function lzw(pixels) {
  const bytes=[];let bits=0,count=0;
  const emit=code=>{bits|=code<<count;count+=9;while(count>=8){bytes.push(bits&255);bits>>>=8;count-=8;}};
  for(let at=0;at<pixels.length;at+=200){emit(256);for(let n=at;n<Math.min(at+200,pixels.length);n++)emit(pixels[n]);}
  emit(257);if(count)bytes.push(bits&255);
  const chunks=[Buffer.from([8])];for(let at=0;at<bytes.length;at+=255){const block=Buffer.from(bytes.slice(at,at+255));chunks.push(Buffer.from([block.length]),block);}chunks.push(Buffer.from([0]));return Buffer.concat(chunks);
}
const u16=value=>Buffer.from([value&255,(value>>>8)&255]);
const chunks=[Buffer.from('GIF89a'),u16(width),u16(height),Buffer.from([0xf7,0,0]),Buffer.from(palette.flat()),Buffer.from([0x21,0xff,11]),Buffer.from('NETSCAPE2.0'),Buffer.from([3,1,0,0,0])];
for(let frame=0;frame<frames;frame++){
  const canvas=createCanvas(width,height),ctx=canvas.getContext('2d');
  ctx.fillStyle='#121212';ctx.fillRect(0,0,width,height);
  ctx.drawImage(logo,148,48,104,104);
  ctx.textAlign='center';ctx.textBaseline='alphabetic';ctx.fillStyle='#f4f4f4';ctx.font='28px "MuxCode Installer"';ctx.fillText('MuxCode',200,198);
  ctx.fillStyle='#969696';ctx.font='14px "MuxCode Installer"';ctx.fillText('Getting things ready',200,224);
  ctx.fillStyle='#2a2a2a';ctx.beginPath();ctx.roundRect(bar.x,bar.y,bar.width,bar.height,2);ctx.fill();
  const segment=92,x=bar.x-segment+(bar.width+segment)*(frame/(frames-1));
  ctx.save();ctx.beginPath();ctx.rect(bar.x,bar.y,bar.width,bar.height);ctx.clip();
  const gradient=ctx.createLinearGradient(x,0,x+segment,0);gradient.addColorStop(0,'#2a2a2a');gradient.addColorStop(.45,'#6fc6ea');gradient.addColorStop(.55,'#6fc6ea');gradient.addColorStop(1,'#2a2a2a');ctx.fillStyle=gradient;ctx.fillRect(x,bar.y,segment,bar.height);ctx.restore();
  const rect=frame===0?{x:0,y:0,width,height}:delta;
  const pixels=indices(ctx.getImageData(rect.x,rect.y,rect.width,rect.height).data);
  chunks.push(Buffer.from([0x21,0xf9,4,4]),u16(delayCs),Buffer.from([0,0]),Buffer.from([0x2c]),u16(rect.x),u16(rect.y),u16(rect.width),u16(rect.height),Buffer.from([0]),lzw(pixels));
}
chunks.push(Buffer.from([0x3b]));
const gif=Buffer.concat(chunks);if(gif.length>=1024*1024)throw Error('Installer animation exceeds1MiB');
const output=path.join(root,'scripts/windows/assets');fs.mkdirSync(output,{recursive:true});
fs.writeFileSync(path.join(output,'muxcode-loading.gif'),gif);
const provenance={schema:1,generator:'scripts/icon/build-installer-loading.mjs',asset:'scripts/windows/assets/muxcode-loading.gif',sha256:sha(gif),bytes:gif.length,width,height,frames,frameDelayCs:delayCs,loopCount:0,cycleMs:frames*delayCs*10,
  design:'Approved MuxCode tile on a dark neutral card; bundled Inter wordmark; subtle cyan indeterminate bar; no percentage or external artwork.',
  logo:{path:'apps/desktop/assets/icon.png',sha256:logoPin,upstreamSource:'brand/official/MuxCode_Official_Logo_v1_SOURCE.png',upstreamSourceSha256:'17057ce0b79de38856c5c01c7cba16b91ba2033a42fd73d137187ed3122f5944',rights:'Existing project-owned MuxCode mark; apps/desktop/assets/legal/muxcode/TRADEMARKS.md. No new third-party artwork.'},
  font:{path:'apps/desktop/assets/fonts/inter/regular.ttf',sha256:fontPin,copyright:'Copyright 2020 The Inter Project Authors',license:'SIL Open Font License 1.1',licensePath:'apps/desktop/assets/fonts/inter/OFL.txt'},
  renderer:{package:'@napi-rs/canvas',version:require('@napi-rs/canvas/package.json').version,scope:'Build-time rasterizer only; not copied into installer by this change.'},
  encoder:'Project-authored GIF89a encoder; fixed global palette, opaque first frame, bounded delta frames, disposal1 and 50ms delay.',installerExecuted:false,packageBuilt:false};
fs.writeFileSync(path.join(output,'muxcode-loading.json'),JSON.stringify(provenance,null,2)+'\n');
console.log(JSON.stringify(provenance));
