'use strict';
// Test-only synthetic fixture generator. No live profile or historical evidence input.
function canonical(p){return typeof p==='string'&&p.length>0&&path.isAbsolute(p)&&path.resolve(p)===p&&!/^\\\\|^\/\//.test(p)&&!/^\\\\[?.]\\/.test(p)&&!(/^[a-z]:[\\/]+Users(?:[\\/]|$)/i.test(p));}
function physical(p){for(let q=p;;q=path.dirname(q)){const s=fs.lstatSync(q);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Physical private fixture directory required');if(path.dirname(q)===q)break;}}
function privateTempRoot(){
 const temp=process.env.TEMP,tmp=process.env.TMP;
 if(!canonical(temp)||tmp!==temp||require('node:os').tmpdir()!==temp)throw Error('Exact private TEMP and TMP required');
 const profile=path.dirname(temp);
 if(path.basename(temp)!=='temp'||path.basename(profile)!=='private-profile'||process.env.HOME!==path.join(profile,'home')||process.env.USERPROFILE!==path.join(profile,'home')||process.env.APPDATA!==path.join(profile,'appdata')||process.env.LOCALAPPDATA!==path.join(profile,'local'))throw Error('Explicit private test profile required');
 physical(temp);return temp;
}
function assertFixtureRoot(root){const temp=privateTempRoot();if(!canonical(root))throw Error('Canonical private fixture path required');const relative=path.relative(temp,root),parts=relative.split(path.sep);if(relative===''||relative.startsWith('..')||path.isAbsolute(relative)||!/^message-files-[A-Za-z0-9]{6}$/.test(parts[0]))throw Error('Fresh synthetic task root required');physical(root);return root;}
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function crc(b){let v=0xffffffff;for(const x of b){v^=x;for(let k=0;k<8;k++)v=v&1?0xedb88320^(v>>>1):v>>>1;}return(v^0xffffffff)>>>0;}
function zip(parts){let pos=0;const files=[],central=[];for(const[name,text]of Object.entries(parts)){const n=Buffer.from(name),b=Buffer.from(text),h=Buffer.alloc(30),c=Buffer.alloc(46);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt32LE(crc(b),14);h.writeUInt32LE(b.length,18);h.writeUInt32LE(b.length,22);h.writeUInt16LE(n.length,26);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt32LE(crc(b),16);c.writeUInt32LE(b.length,20);c.writeUInt32LE(b.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(pos,42);files.push(h,n,b);central.push(c,n);pos+=h.length+n.length+b.length;}const cd=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(parts).length,8);end.writeUInt16LE(Object.keys(parts).length,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(pos,16);return Buffer.concat([...files,cd,end]);}
function pdf(marker){const stream=`BT /F1 14 Tf 40 750 Td (${marker}) Tj ET`,objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];let out='%PDF-1.4\n',offsets=[0];objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(out));out+=`${i+1} 0 obj\n${o}\nendobj\n`;});const xref=Buffer.byteLength(out);out+=`xref\n0 6\n0000000000 65535 f \n`+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;return Buffer.from(out);}
function docx(marker){return zip({'[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>','word/document.xml':`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${marker}</w:t></w:r></w:p></w:body></w:document>`});}
function chunk(type,bytes){const kind=Buffer.from(type),head=Buffer.alloc(4),sum=Buffer.alloc(4);head.writeUInt32BE(bytes.length);sum.writeUInt32BE(crc(Buffer.concat([kind,bytes])));return Buffer.concat([head,kind,bytes,sum]);}
const pngHeader=Buffer.alloc(13);pngHeader.writeUInt32BE(1,0);pngHeader.writeUInt32BE(1,4);pngHeader[8]=8;pngHeader[9]=6;
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',pngHeader),chunk('IDAT',require('node:zlib').deflateSync(Buffer.from([0,45,150,240,255]))),chunk('IEND',Buffer.alloc(0))]);

function writeSynthetic(root,name,bytes){
 const target=path.resolve(root,name),relative=path.relative(root,target);
 if(relative===''||relative.startsWith('..')||path.isAbsolute(relative))throw Error('Synthetic output escape');
 let parent=root;for(const part of path.dirname(relative).split(path.sep).filter(p=>p!=='.')){parent=path.join(parent,part);try{fs.mkdirSync(parent);}catch(e){if(e.code!=='EEXIST')throw e;}physical(parent);}
 physical(path.dirname(target));let before;try{before=fs.lstatSync(target);}catch(e){if(e.code!=='ENOENT')throw e;}
 if(before&&(!before.isFile()||before.isSymbolicLink()||before.nlink!==1))throw Error('Synthetic output alias refused');
 const fd=fs.openSync(target,before?'r+':'wx');try{
  physical(path.dirname(target));const opened=fs.fstatSync(fd),named=fs.lstatSync(target);
  if(!opened.isFile()||opened.nlink!==1||named.isSymbolicLink()||named.nlink!==1||opened.dev!==named.dev||opened.ino!==named.ino||(before&&(before.dev!==opened.dev||before.ino!==opened.ino)))throw Error('Synthetic output identity changed');
  fs.ftruncateSync(fd,0);fs.writeFileSync(fd,bytes);
 }finally{fs.closeSync(fd);}
}
function create(root,mode='tool'){root=assertFixtureRoot(root);if(!['tool','inbound','tool-extra'].includes(mode))throw Error('Unknown synthetic fixture mode');const nonce=crypto.randomBytes(6).toString('hex').toUpperCase(),body='BODY_GENERATED_'+nonce,files=mode==='inbound'?{'report عربي.pdf':pdf('BODY_PDF_'+nonce),'Memo with spaces.docx':docx('BODY_DOCX_'+nonce+' مرحبا'),'notes.txt':Buffer.from('BODY_TEXT_'+nonce),'image.png':png}:{'report.txt':Buffer.from(body+'\n'),'bundle.zip':zip({'report.txt':body+'\n','notes/readme.md':'# Local synthetic output\n'}),'summary.md':Buffer.from('# '+body+'\n'),'pixel.png':png};if(mode==='tool-extra')Object.assign(files,{'note.ts':Buffer.from('export const value = 23;\n'),'opaque.bin':Buffer.from([0,1,255]),'unsafe.zip':zip({'../escape.txt':'SYNTHETIC_NOT_EXTRACTED'}),'dupe-one/same.txt':Buffer.from('BODY_DUPLICATE_ONE'),'dupe-two/same.txt':Buffer.from('BODY_DUPLICATE_TWO')});const receipts=[];for(const[name,bytes]of Object.entries(files)){writeSynthetic(root,name,bytes);receipts.push({name,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')});}return{muxcodeFiles:{version:1,paths:Object.keys(files)},nonce,receipts};}
module.exports={zip,pdf,docx,png,create,privateTempRoot,assertFixtureRoot};if(require.main===module){process.stdout.write(JSON.stringify(create(process.argv[2],process.argv[3])));if(process.argv.includes('--fail-after-output'))process.exitCode=1;}

