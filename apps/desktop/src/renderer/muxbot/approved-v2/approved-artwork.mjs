// EXACT vector-function extraction from the user-approved MuxBot_Character_V2.html.
// Do not redesign or change paths, gradients, transforms, or layer order.
const NS = 'http://www.w3.org/2000/svg';

// Primitive helper: builds real, editable vector nodes. Text never uses innerHTML.
function svgNode(tag, attrs = {}, children = []) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  for (const child of children) node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  return node;
}
const el = svgNode;
const path = (d, attrs = {}) => el('path', { d, ...attrs });
const rect = (x,y,width,height,rx,attrs = {}) => el('rect',{x,y,width,height,rx,...attrs});
const ellipse = (cx,cy,rx,ry,attrs = {}) => el('ellipse',{cx,cy,rx,ry,...attrs});
const group = (name, children, attrs = {}) => el('g', {'data-part':name,...attrs}, children);
function gradient(id, stops, extra = {}) {
  return el('linearGradient',{id,x1:'0',y1:'0',x2:'0.8',y2:'1',...extra},
    stops.map(([offset,color,opacity=1])=>el('stop',{offset,'stop-color':color,'stop-opacity':opacity})));
}
function createDefinitions() {
  return el('defs',{},[
    gradient('shell', [['0%','#fbfcff'],['38%','#e1eaf4'],['74%','#acbed3'],['100%','#7188a5']]),
    gradient('pearl', [['0%','#f6faff'],['55%','#c4d4e6'],['100%','#91a5c0']]),
    gradient('edge', [['0%','#4b6687'],['48%','#9bb6d6'],['100%','#354860']]),
    gradient('visor', [['0%','#162332'],['35%','#081322'],['100%','#020812']]),
    gradient('deskTop', [['0%','#26354a'],['55%','#1b2a3d'],['100%','#121d2c']], {x2:'0.2'}),
    gradient('deskEdge', [['0%','#34445a'],['100%','#101a29']]),
    gradient('laptopBack', [['0%','#34485f'],['45%','#25364a'],['100%','#141f30']]),
    gradient('glass', [['0%','#d4ecff',.16],['100%','#9bc6fb',0]]),
    gradient('pot', [['0%','#2a3f4a'],['100%','#14222c']]),
    el('filter',{id:'softGlow',x:'-55%',y:'-70%',width:'210%',height:'240%'},[
      el('feGaussianBlur',{stdDeviation:'2.4',result:'glow'}),
      el('feMerge',{},[el('feMergeNode',{in:'glow'}),el('feMergeNode',{in:'SourceGraphic'})])
    ]),
    el('filter',{id:'groundBlur',x:'-35%',y:'-80%',width:'170%',height:'260%'},[el('feGaussianBlur',{stdDeviation:7})])
  ]);
}
function drawFurnitureBack() {
  return group('furniture-back',[
    ellipse(263,391,172,14,{fill:'#000',opacity:.3,filter:'url(#groundBlur)'}),
    // Chair is behind the character, not attached to its body.
    rect(177,192,172,130,36,{fill:'#0a1423',stroke:'#344863','stroke-width':2}),
    rect(186,201,154,106,28,{fill:'#16243a',stroke:'#223b55'}),
    path('M201 212 Q263 192 325 212',{fill:'none',stroke:'#466386','stroke-width':1.2,opacity:.6}),
    path('M210 375 L207 398 M319 375 L322 398',{stroke:'#344359','stroke-width':9,'stroke-linecap':'round'}),
    // A separate shallow desk plane. The camera looks slightly down toward Morgan.
    path('M107 319 H419 L457 368 Q462 379 447 382 H74 Q60 382 67 369 L96 329 Q100 319 107 319Z',
      {fill:'url(#deskTop)',stroke:'#3b4e69','stroke-width':1.2}),
    path('M73 377 H448 V384 Q449 391 439 391 H83 Q71 391 71 383Z',{fill:'url(#deskEdge)',stroke:'#283a50'}),
    path('M111 327 H414',{stroke:'#607a962f','stroke-width':1.2}),
    path('M118 348 L392 348 L410 376 H100Z',{fill:'#0c1725',stroke:'#2b4058','stroke-width':.7}),
    // Modest desk legs, always part of the room/workstation.
    path('M92 392 V403 M429 392 V403',{stroke:'#142132','stroke-width':10,'stroke-linecap':'round'})
  ]);
}
function drawPlant() {
  return group('desk-plant',[
    ellipse(116,344,23,7,{fill:'#020b12',opacity:.45}),
    path('M102 322 H131 L127 342 Q116 348 105 342Z',{fill:'url(#pot)',stroke:'#3d5661','stroke-width':1}),
    ellipse(116.5,322,14,4,{fill:'#263c42',stroke:'#496265','stroke-width':.6}),
    path('M116 320 Q101 306 101 291 Q119 297 119 317Z',{fill:'#437a6d'}),
    path('M117 320 Q117 295 132 287 Q137 306 121 321Z',{fill:'#558e78'}),
    path('M114 320 Q92 316 90 303 Q109 303 118 321Z',{fill:'#35685e'}),
    path('M119 321 Q131 308 141 307 Q139 321 122 324Z',{fill:'#3f7365'}),
    path('M116 320 L104 297 M120 317 L132 292',{stroke:'#8cb397',opacity:.4,'stroke-width':.7})
  ]);
}
function drawMug() {
  return group('desk-mug',[
    ellipse(408,354,18,4,{fill:'#030b12',opacity:.4}),
    path('M419 331 Q434 328 432 340 Q432 348 420 346',{fill:'none',stroke:'#4a5c73','stroke-width':4}),
    rect(393,325,28,27,5,{fill:'#1c2a3c',stroke:'#425976','stroke-width':1}),
    ellipse(407,326,14,4,{fill:'#0e1724',stroke:'#5e7188','stroke-width':.8}),
    path('M401 344 V334 L407 340 L413 334 V344',{fill:'none',stroke:'#8aabd1','stroke-width':1.4,'stroke-linecap':'round','stroke-linejoin':'round'})
  ]);
}
function drawBody() {
  return group('body',[
    rect(244,212,37,22,10,{fill:'#1b2b40',stroke:'#415974','stroke-width':2}),
    path('M229 229 Q264 218 300 229 Q323 237 325 263 L319 315 Q318 327 304 330 H225 Q209 328 209 313 L206 264 Q205 240 229 229Z',
      {fill:'url(#pearl)',stroke:'#66819e','stroke-width':1.6}),
    path('M220 243 Q261 231 309 243',{fill:'none',stroke:'#f2f8ff','stroke-width':1.3,opacity:.8}),
    path('M220 288 Q224 316 239 322 M307 290 Q305 315 293 322',{fill:'none',stroke:'#7893b2','stroke-width':1.2}),
    rect(242,248,43,37,12,{fill:'#132339',stroke:'#698fb6','stroke-width':1.2}),
    rect(248,253,31,27,8,{fill:'#0c1c31'}),
    path('M252 273 V258 L263.5 267 L275 258 V273',{class:'chest-light',fill:'none',stroke:'var(--light)','stroke-width':3,'stroke-linecap':'round','stroke-linejoin':'round',filter:'url(#softGlow)'}),
    rect(246,307,34,4,2,{fill:'#718aa9',opacity:.8}),
    path('M207 264 Q197 272 204 286 M321 264 Q331 272 324 286',{fill:'none',stroke:'#18293e','stroke-width':9})
  ]);
}
function drawArms() {
  return group('arms',[
    group('left-arm',[
      ellipse(207,251,17,19,{fill:'#263c55',stroke:'#627e9d','stroke-width':1.6}),
      path('M206 237 Q182 244 184 270 L191 289 Q197 301 209 292 L217 283 Q201 269 215 251Z',
        {fill:'url(#pearl)',stroke:'#647f9d','stroke-width':1.5}),
      ellipse(200,287,13,13,{fill:'#273a4f',stroke:'#839ab5','stroke-width':2}),
      path('M188 291 Q174 312 197 322 L223 328 L232 313 L210 301Z',{fill:'url(#shell)',stroke:'#6c84a0','stroke-width':1.5}),
      // The hand is separate and moves over the keyboard behind the laptop lid.
      group('left-hand',[
        path('M220 311 Q232 303 242 316 L245 325 L224 329 L214 322Z',{fill:'#172a40',stroke:'#56728d','stroke-width':1.3}),
        path('M224 313 L230 321 M231 311 L237 319 M237 314 L242 321',{stroke:'#7594b3','stroke-width':1,'stroke-linecap':'round'})
      ])
    ],{class:'arm-left'}),
    group('right-arm',[
      ellipse(321,251,17,19,{fill:'#263c55',stroke:'#627e9d','stroke-width':1.6}),
      path('M322 237 Q346 244 344 270 L337 289 Q331 301 319 292 L311 283 Q327 269 313 251Z',
        {fill:'url(#pearl)',stroke:'#647f9d','stroke-width':1.5}),
      ellipse(328,287,13,13,{fill:'#273a4f',stroke:'#839ab5','stroke-width':2}),
      path('M341 291 Q355 312 332 322 L307 328 L298 313 L320 301Z',{fill:'url(#shell)',stroke:'#6c84a0','stroke-width':1.5}),
      group('right-hand',[
        path('M309 311 Q297 303 287 316 L284 325 L305 329 L315 322Z',{fill:'#172a40',stroke:'#56728d','stroke-width':1.3}),
        path('M305 313 L299 321 M298 311 L292 319 M292 314 L287 321',{stroke:'#7594b3','stroke-width':1,'stroke-linecap':'round'})
      ])
    ],{class:'arm-right'})
  ]);
}
function drawEar(side) {
  const cx=side==='left'?151:377;
  return group(side+'-ear',[
    ellipse(cx,153,21,39,{fill:'#263c54',stroke:'#718aa5','stroke-width':1.4}),
    ellipse(cx+(side==='left'?-2:2),153,15.7,31,{fill:'#0d1b2d',stroke:'#405d7c','stroke-width':2}),
    ellipse(cx+(side==='left'?-2:2),153,11.5,26,{class:'ear-light',fill:'none',stroke:'var(--light)','stroke-width':2.1}),
    path(`M${cx-3} 145 V161 M${cx+2} 145 V161`,{stroke:'#6388ad','stroke-width':1.5,opacity:.8})
  ]);
}
function drawFace() {
  return group('face',[
    rect(177,102,173,106,35,{fill:'url(#visor)',stroke:'#405774','stroke-width':2}),
    path('M193 135 Q194 115 214 114 H290 Q249 121 210 153 Q192 164 193 135Z',{fill:'url(#glass)'}),
    path('M193 184 Q195 194 207 196 H320',{fill:'none',stroke:'#75b8f425','stroke-width':1.4}),
    group('awake-eyes',[
      path('M207 160 C212 138 233 138 239 160',{fill:'none',stroke:'var(--face)','stroke-width':8,'stroke-linecap':'round',filter:'url(#softGlow)'}),
      path('M287 160 C292 138 313 138 319 160',{fill:'none',stroke:'var(--face)','stroke-width':8,'stroke-linecap':'round',filter:'url(#softGlow)'})
    ],{class:'awake-eyes eye-blink'}),
    group('sleep-eyes',[
      path('M207 159 Q223 174 240 159 M287 159 Q303 174 320 159',{fill:'none',stroke:'#9eb0c9','stroke-width':4,'stroke-linecap':'round'})
    ],{class:'sleep-eyes'}),
    group('waiting-eyes',[
      rect(207,153,32,5,2.5,{fill:'var(--face)'}),rect(287,153,32,5,2.5,{fill:'var(--face)'})
    ],{class:'waiting-eyes'}),
    path('M257 181 Q264 184 271 181',{fill:'none',stroke:'#749bbe','stroke-width':2.1,'stroke-linecap':'round',opacity:.6})
  ]);
}
function drawHead() {
  return group('head',[
    // Separate antennae and carry bar; neither carries a role label.
    group('antennae',[
      path('M186 92 L175 54 M341 92 L351 54',{stroke:'#0a192b','stroke-width':7,'stroke-linecap':'round'}),
      path('M184 91 L173 54 M339 91 L349 54',{stroke:'#adcae5','stroke-width':3,'stroke-linecap':'round'}),
      ellipse(173,51,5.3,5.3,{class:'lamp',fill:'var(--light)'}),ellipse(349,51,5.3,5.3,{class:'lamp',fill:'var(--light)'})
    ]),
    path('M235 83 V66 Q235 61 242 61 H284 Q291 61 291 66 V83',{fill:'none',stroke:'#7390b0','stroke-width':7,'stroke-linejoin':'round'}),
    path('M237 82 V66 Q237 64 243 64 H283 Q287 64 287 67 V82',{fill:'none',stroke:'#162438','stroke-width':3}),
    drawEar('left'),drawEar('right'),
    // Pearl shell: big rounded head, small neck, no monolithic image asset.
    path('M214 79 Q263 69 312 79 Q363 90 369 132 V168 Q365 213 318 225 Q263 236 210 225 Q161 214 158 171 V132 Q161 91 214 79Z',
      {fill:'url(#shell)',stroke:'#7894b1','stroke-width':1.8}),
    path('M177 112 Q183 92 215 86 Q263 77 310 86 Q339 92 349 108',{fill:'none',stroke:'#ffffff','stroke-width':2.5,opacity:.8}),
    path('M178 193 Q190 215 212 219 Q264 230 315 219 Q343 212 353 192',{fill:'none',stroke:'#647c98','stroke-width':1.7,opacity:.8}),
    // A quiet black cap like the selected reference, not a pointed/angular helmet.
    path('M236 80 Q263 76 291 80 L299 90 Q263 95 228 90Z',{fill:'#24374e',stroke:'#728aa5','stroke-width':.9}),
    drawFace(),
    path('M254 223 H274',{stroke:'var(--light)','stroke-width':2,'stroke-linecap':'round',opacity:.6,class:'lamp'})
  ],{class:'head-nod'});
}
function drawLaptop() {
  return group('laptop-facing-morgan',[
    // Keyboard is on the ROBOT side. The viewer sees the REAR of the open lid.
    // No terminal is painted on this rear surface; output lives in a separate UI.
    path('M205 324 H323 L346 359 H187Z',{fill:'#17243a',stroke:'#4b647f','stroke-width':1.1}),
    path('M214 328 H316 M209 333 H320 M204 338 H326',{stroke:'#8daac657','stroke-width':1.1}),
    path('M218 329 V336 M230 329 V336 M242 329 V336 M254 329 V336 M266 329 V336 M278 329 V336 M290 329 V336 M302 329 V336',
      {stroke:'#7190b042','stroke-width':.8}),
    path('M210 300 Q208 295 214 295 H332 Q338 295 336 302 L322 363 H225Z',
      {class:'laptop-outer',fill:'url(#laptopBack)',stroke:'#5a7798','stroke-width':1.6}),
    path('M215 298 H329',{class:'laptop-led',stroke:'var(--light)','stroke-width':1.9,'stroke-linecap':'round'}),
    path('M215 299 H330 L320 342Z',{fill:'url(#glass)',opacity:.35}),
    path('M255 341 L259 318 L270 331 L285 318 L281 341',{class:'laptop-mark',fill:'none',stroke:'#b0c6e3','stroke-width':3,'stroke-linejoin':'round','stroke-linecap':'round',opacity:.8}),
    path('M187 361 H346 L357 367 Q358 373 348 374 H185 Q175 373 177 368Z',
      {fill:'#2b3c52',stroke:'#56708d','stroke-width':1.1}),
    path('M249 366 H284',{stroke:'#182b42','stroke-width':3,'stroke-linecap':'round'}),
    ellipse(273,288,68,10,{class:'screen-spill',fill:'#69cfff',filter:'url(#groundBlur)'})
  ]);
}
function mountCharacter(host) {
  const svg=el('svg',{viewBox:'0 0 520 440',role:'img','aria-labelledby':'characterTitle characterDescription'});
  svg.append(el('title',{id:'characterTitle'},['Morgan — MuxBot companion']),
    el('desc',{id:'characterDescription'},['A pearl-white robot with blue eyes at a desk. Its laptop screen faces the robot. Use the white three-dot button beside it to inspect output.']),
    createDefinitions(),drawFurnitureBack(),drawPlant(),drawMug(),
    group('robot-rig',[drawBody(),drawArms(),drawHead()],{class:'robot-rig'}),drawLaptop());
  host.prepend(svg);
  return svg;
}

export { mountCharacter };
