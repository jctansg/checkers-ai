/*
 * Checkers AI — game + application logic
 *
 * ES module. Imports { t, applyStaticI18n } from ./i18n.js and translates the
 * static markup on boot. All user-facing strings go through t(); AI prompt
 * strings intentionally remain English.
 *
 * Game: draughts rules engine covering both variants — standard checkers on
 * 8x8 and international draughts on 10x10. Move generation enforces
 * compulsory captures, multi-jump chains, flying kings and the longest-
 * capture rule; checkers moves forward only until crowned. Playable offline
 * against the built-in engine.
 *
 * Optional AI opponent via OpenAI-compatible endpoint; every AI move is
 * validated against the legal move list before being applied.
 * Storage: localStorage key 'checkers-ai'.
 */

import { t, applyStaticI18n } from './i18n.js';
const AI_LANG_NAME={en:'English',zh:'Chinese',hi:'Hindi',es:'Spanish',fr:'French',id:'Indonesian',pt:'Portuguese',ru:'Russian',ar:'Arabic',ja:'Japanese',ko:'Korean',vn:'Vietnamese'}[(document.documentElement.lang||'en').slice(0,2).toLowerCase()]||'English';
const AI_LANG_NOTE='\nWrite the "thought" field in '+AI_LANG_NAME+'.';


applyStaticI18n();

(function(){
'use strict';

/* ===== RULES START ===== */
const DIRS=[[1,1],[1,-1],[-1,1],[-1,-1]];
const MATE=100000;
const MAN=100;

/* These flags switch the two rule variants; defaults would silently produce standard checkers. */
const VARIANTS={
  checkers:{
    key:'checkers', n:8, men:12, files:'abcdefgh',
    flying:false, menCaptureBack:false, majority:false,
    delayedRemoval:false, promoteMidChain:false,
    drawPlies:80,
    label:'Standard checkers', short:'Standard', sub:'8×8 · 12 a side',
    rules:[
      'Men step one square diagonally forward and capture forward only — never backwards.',
      'Captures are compulsory, and a chain must be jumped to its end.',
      'Kings step and capture one square in every diagonal direction. A man crowned on the far row ends its move there.'
    ]
  },
  intl:{
    key:'intl', n:10, men:20, files:'abcdefghij',
    flying:true, menCaptureBack:true, majority:true,
    delayedRemoval:true, promoteMidChain:true,
    drawPlies:50,
    label:'International draughts', short:'International', sub:'10×10 · 20 a side',
    rules:[
      'Men capture forwards and backwards; kings fly the whole diagonal and strike from a distance.',
      'The capture taking the most pieces must be played — and captures are compulsory.',
      'Captured pieces stay on the board until the move ends, and a man only crowns when its move ends on the far row.'
    ]
  }
};

let pieceSeq=0;
/** Generate a unique piece id from a monotonic counter.
 * @returns {string} id like 'c7' */
function nid(){ return 'c'+(++pieceSeq); }
/** @param {string} c - 'white' or 'black'
 * @returns {string} the opposite color */
function other(c){ return c==='white'?'black':'white'; }
/** @param {string} c - piece color
 * @returns {number} row step direction: -1 for White (toward rank 1), +1 for Black */
function fwd(c){ return c==='white' ? -1 : 1; }
/** @param {string} c - piece color
 * @param {object} V - variant definition
 * @returns {number} board row index where a man of color c promotes */
function crownRow(c,V){ return c==='white' ? 0 : V.n-1; }
/** @param {number} x
 * @param {number} y
 * @param {number} n - board size
 * @returns {boolean} true if (x,y) is inside the n x n board */
function inB(x,y,n){ return x>=0 && x<n && y>=0 && y<n; }
/** @param {number} i - board index
 * @param {object} V - variant definition
 * @returns {string} coordinate like 'e4' */
function squareName(i,V){ const n=V.n; return V.files[i%n]+(n-((i/n)|0)); }
/* Playable squares are the dark parity cells in both 8x8 and 10x10 setups. */
/** @param {number} i - board index
 * @param {object} V - variant definition
 * @returns {boolean} true if the square is a dark parity (playable) cell */
function playable(i,V){ const n=V.n; return (((i%n)+((i/n)|0))%2)===1; }

/** Build a fresh game state for the given variant: men on the dark rows, White to move.
 * @param {object} V - variant definition (VARIANTS entry)
 * @returns {object} state {cells, turn, half, V}; cells is a flat array of piece objects or null */
function initialState(V){
  const n=V.n;
  const cells=new Array(n*n).fill(null);
  const rows=V.men/(n/2);
  for(let y=0;y<n;y++){
    for(let x=0;x<n;x++){
      const i=y*n+x;
      if(((x+y)%2)!==1) continue;
      if(y<rows) cells[i]={k:false,c:'black',id:nid()};
      else if(y>=n-rows) cells[i]={k:false,c:'white',id:nid()};
    }
  }
  return {cells:cells,turn:'white',half:0,V:V};
}

/* landings reachable by one capture from square i on the given board */
/** Compute every landing square reachable by a single capture from square i.
 * @param {Array} board - flat piece array (may be a working copy with victims marked dead)
 * @param {number} i - origin square index
 * @param {object} mover - piece {k,c,id} to move
 * @param {object} V - variant definition (flying kings can land on any empty square past the victim)
 * @returns {Array<{to:number,cap:number}>} capture landings; empty array if none */
function jumpList(board,i,mover,V){
  const n=V.n, out=[];
  const x0=i%n, y0=(i/n)|0;
  for(let d=0;d<4;d++){
    const dx=DIRS[d][0], dy=DIRS[d][1];
    if(!mover.k){
      if(!V.menCaptureBack && dy!==fwd(mover.c)) continue;
      const vx=x0+dx, vy=y0+dy, lx=x0+2*dx, ly=y0+2*dy;
      if(!inB(vx,vy,n) || !inB(lx,ly,n)) continue;
      const v=board[vy*n+vx];
      if(!v || v.dead || v.c===mover.c) continue;
      if(board[ly*n+lx]) continue;
      out.push({to:ly*n+lx,cap:vy*n+vx});
      continue;
    }
    if(!V.flying){
      /* Non-flying kings still jump exactly two squares, like ordinary checkers. */
      const vx=x0+dx, vy=y0+dy, lx=x0+2*dx, ly=y0+2*dy;
      if(!inB(vx,vy,n) || !inB(lx,ly,n)) continue;
      const v=board[vy*n+vx];
      if(!v || v.dead || v.c===mover.c) continue;
      if(board[ly*n+lx]) continue;
      out.push({to:ly*n+lx,cap:vy*n+vx});
      continue;
    }
    let x=x0+dx, y=y0+dy, victim=-1;
    while(inB(x,y,n)){
      const b=board[y*n+x];
      if(b){
        if(b.c!==mover.c && !b.dead) victim=y*n+x;
        break;
      }
      x+=dx; y+=dy;
    }
    if(victim<0) continue;
    let lx=x+dx, ly=y+dy;
    while(inB(lx,ly,n)){
      if(board[ly*n+lx]) break;
      out.push({to:ly*n+lx,cap:victim});
      lx+=dx; ly+=dy;
    }
  }
  return out;
}

/** Depth-first search over multi-jump capture chains. Mutates `board` while exploring
 * and restores it after each branch; pushes completed captures (with crown flag) into `out`.
 * @param {object} st - game state (read for variant + original cells)
 * @param {Array} board - working board copy
 * @param {number} i - current square
 * @param {object} mover - moving piece
 * @param {number} start - origin square index
 * @param {number[]} caps - captured square indexes so far
 * @param {number[]} path - landing square indexes so far
 * @param {Array} out - accumulator for finished capture moves */
function chainFrom(st,board,i,mover,start,caps,path,out){
  const V=st.V;
  const jumps=jumpList(board,i,mover,V);
  if(!jumps.length){
    if(caps.length){
      const toRow=(i/V.n)|0;
      const crowned=!st.cells[start].k && toRow===crownRow(mover.c,V);
      out.push({from:start,to:i,path:path.slice(),caps:caps.slice(),crown:crowned});
    }
    return;
  }
  for(let k=0;k<jumps.length;k++){
    const j=jumps[k];
    const victim=board[j.cap];
    /* delayedRemoval marks victims dead instead of clearing them, blocking repeat jumps. */
    board[j.cap]=V.delayedRemoval ? {dead:true} : null;
    board[j.to]=mover;

    const landsOnCrown = !mover.k && ((j.to/V.n)|0)===crownRow(mover.c,V);
    if(landsOnCrown && !V.promoteMidChain){
      out.push({from:start,to:j.to,path:path.concat([j.to]),caps:caps.concat([j.cap]),crown:true});
      board[j.to]=null;
      board[j.cap]=victim;
      continue;
    }

    chainFrom(st,board,j.to,mover,start,caps.concat([j.cap]),path.concat([j.to]),out);
    board[j.to]=null;
    board[j.cap]=victim;
  }
}

/** All complete capture chains starting at square i; empty unless i holds a piece of the side to move.
 * @param {object} st - game state
 * @param {number} i - origin square index
 * @returns {Array} capture move objects (from/to/path/caps/crown) */
function capturesFor(st,i){
  const p=st.cells[i];
  if(!p || p.c!==st.turn) return [];
  const board=st.cells.slice();
  board[i]=null;
  const out=[];
  chainFrom(st,board,i,p,i,[],[],out);
  return out;
}

/** Capture moves for every piece of the side to move.
 * @returns {Array} all capture move objects */
function allCaptures(st){
  const out=[];
  const n=st.V.n;
  for(let i=0;i<n*n;i++){
    if(!st.cells[i]) continue;
    out.push.apply(out,capturesFor(st,i));
  }
  return out;
}

/** Non-capture moves from square i: men step one square forward; kings step one square
 * (or fly the whole diagonal when the variant allows).
 * @param {object} st - game state
 * @param {number} i - origin square index
 * @returns {Array} quiet move objects (from/to/path/caps/crown) */
function quietFor(st,i){
  const p=st.cells[i];
  if(!p || p.c!==st.turn) return [];
  const V=st.V, n=V.n, cells=st.cells, out=[];
  const x0=i%n, y0=(i/n)|0;
  if(!p.k){
    const y=y0+fwd(p.c);
    for(let s=-1;s<=1;s+=2){
      const x=x0+s;
      if(!inB(x,y,n)) continue;
      const j=y*n+x;
      if(cells[j]) continue;
      out.push({from:i,to:j,path:[j],caps:[],crown:y===crownRow(p.c,V)});
    }
    return out;
  }
  const span=V.flying ? n : 1;
  for(let d=0;d<4;d++){
    const dx=DIRS[d][0], dy=DIRS[d][1];
    let x=x0+dx, y=y0+dy;
    for(let step=0;step<span;step++){
      if(!inB(x,y,n)) break;
      const j=y*n+x;
      if(cells[j]) break;
      out.push({from:i,to:j,path:[j],caps:[],crown:false});
      x+=dx; y+=dy;
    }
  }
  return out;
}

/** Quiet moves for every piece of the side to move.
 * @returns {Array} all quiet move objects */
function allQuiet(st){
  const out=[];
  const n=st.V.n;
  for(let i=0;i<n*n;i++){
    if(!st.cells[i]) continue;
    out.push.apply(out,quietFor(st,i));
  }
  return out;
}

/** Legal moves for the side to move. Captures are compulsory; the international variant
 * keeps only the longest capture and identical paths are deduplicated.
 * @param {object} st - game state
 * @returns {Array} legal move objects; empty array means the side is mated */
function legalMoves(st){
  /* Captures are compulsory; international rules then keep only the longest chain. */
  let caps=allCaptures(st);
  if(caps.length){
    if(st.V.majority){
      let most=0;
      for(let k=0;k<caps.length;k++) if(caps[k].caps.length>most) most=caps[k].caps.length;
      caps=caps.filter(function(m){ return m.caps.length===most; });
    }
    /* Different jump orders can reach the same capture set; dedupe on the full path. */
    const seen={}, out=[];
    for(let k=0;k<caps.length;k++){
      const m=caps[k];
      const key=m.from+'>'+m.to+':'+m.caps.join(',');
      if(seen[key]) continue;
      seen[key]=1;
      out.push(m);
    }
    return out;
  }
  return allQuiet(st);
}

/* applyMove returns an undo closure so alpha-beta can restore captures and turn. */
/** Apply a move to the state: removes captured pieces, moves (and crowns) the piece,
 * flips the turn and resets/increments the half-move counter.
 * @param {object} st - game state (mutated)
 * @param {object} mv - move object from legalMoves
 * @returns {function} undo closure that restores cells, turn and half counter */
function applyMove(st,mv){
  const cells=st.cells;
  const p=cells[mv.from];
  const prevTurn=st.turn, prevHalf=st.half;
  const taken=[];
  for(let k=0;k<mv.caps.length;k++){
    taken.push({i:mv.caps[k],p:cells[mv.caps[k]]});
    cells[mv.caps[k]]=null;
  }
  cells[mv.from]=null;
  const mover = mv.crown ? {k:true,c:p.c,id:p.id} : p;
  cells[mv.to]=mover;
  st.turn=other(prevTurn);
  st.half=(mv.caps.length||mv.crown)?0:prevHalf+1;

  /** Restore the board and turn saved by applyMove.
   * @returns {void} */
  return function undo(){
    cells[mv.to]=null;
    cells[mv.from]=p;
    for(let k=0;k<taken.length;k++) cells[taken[k].i]=taken[k].p;
    st.turn=prevTurn;
    st.half=prevHalf;
  };
}

/** @param {object} st - game state
 * @param {string} color - 'white' or 'black'
 * @returns {number} number of live pieces of that color */
function moveCount(st,color){
  let n=0;
  const cells=st.cells, size=st.V.n*st.V.n;
  for(let i=0;i<size;i++){ const p=cells[i]; if(p && p.c===color) n++; }
  return n;
}

/** Coordinate notation for a move, e.g. 'c3-e5' or chain 'c3xd4xe5' with '=K' on promotion.
 * @param {object} mv - move object
 * @param {object} st - game state (for variant files/rank)
 * @returns {string} display/AI notation */
function moveText(mv,st){
  const V=st.V;
  const sep=mv.caps.length?'×':'–';
  return squareName(mv.from,V)+sep+mv.path.map(function(s){ return squareName(s,V); }).join(sep)+(mv.crown?'=K':'');
}

/* Display strings for the variant picker. VARIANTS.label/sub/rules stay in
 * English on purpose — the AI prompt (aiSystem/aiPrompt) uses them verbatim —
 * so the UI reads its own translated copies via these helpers. */
/** Translated variant display string; English VARIANTS fields stay untranslated for the AI prompt.
 * @param {object} v - variant definition
 * @param {string} field - 'label', 'short' or 'sub'
 * @returns {string} localized string */
function vT(v,field){ return t('var.'+v.key+'.'+field); }
/** @param {object} v - variant definition
 * @returns {string[]} the three localized rule lines */
function vRules(v){ return [vT(v,'rule1'),vT(v,'rule2'),vT(v,'rule3')]; }

/* ---- evaluation & search (built-in engine) ---- */
/** Static evaluation: material + small advancement bonus, kings weighted far above men.
 * @param {object} st - game state
 * @returns {number} score relative to the side to move (positive = good for them) */
function evaluate(st){
  const V=st.V, n=V.n, cells=st.cells;
  let score=0;
  for(let i=0;i<n*n;i++){
    const p=cells[i];
    if(!p || p.dead) continue;
    let v;
    if(p.k) v = V.flying ? 205 : 180;
    /* Small positional bonus keeps men advancing; crowns are valued far above them. */
    else v = MAN + (p.c==='white' ? (n-1-((i/n)|0)) : ((i/n)|0)) * 4;
    score += p.c==='white' ? v : -v;
  }
  return st.turn==='white' ? score : -score;
}

/** Alpha-beta move ordering: most captures first, then promotions. Sorts in place.
 * @param {Array} moves - move objects
 * @returns {Array} the same array, sorted */
function orderMoves(moves){
  moves.sort(function(a,b){
    if(a.caps.length!==b.caps.length) return b.caps.length-a.caps.length;
    if(a.crown!==b.crown) return a.crown?-1:1;
    return 0;
  });
  return moves;
}

/** Negamax alpha-beta search with a node/time budget via ctx.deadline.
 * @param {object} st - game state
 * @param {number} depth - remaining plies
 * @param {number} alpha
 * @param {number} beta - alpha-beta window
 * @param {object} ctx - {nodes, stop, deadline}; sets ctx.stop when out of time
 * @param {number} ply - current ply (mate scores prefer faster wins)
 * @returns {number} score relative to side to move; -MATE+ply when mated */
function negamax(st,depth,alpha,beta,ctx,ply){
  ctx.nodes++;
  if((ctx.nodes&63)===0 && performance.now()>ctx.deadline){ ctx.stop=true; return evaluate(st); }
  /* Long capture-less sequences are drawn by variant rule, not by search. */
  if(st.half>=st.V.drawPlies) return 0;
  if(depth<=0) return evaluate(st);
  const moves=legalMoves(st);
  /* No legal move means the side to move lost, not a normal game end. */
  if(!moves.length) return -MATE+ply;
  orderMoves(moves);
  let best=-Infinity;
  for(let k=0;k<moves.length;k++){
    const undo=applyMove(st,moves[k]);
    const sc=-negamax(st,depth-1,-beta,-alpha,ctx,ply+1);
    undo();
    if(ctx.stop) break;
    if(sc>best) best=sc;
    if(best>alpha) alpha=best;
    if(alpha>=beta) break;
  }
  return best;
}

/* Iterative deepening returns the last completed depth, never a partial one. */
/** Iterative-deepening search; returns the best root move found by the last
 * completed depth (never a partial iteration).
 * @param {object} st - game state
 * @param {number} [budgetMs=800] - wall-clock budget
 * @returns {object|null} best legal move, or null when no moves exist */
function searchMove(st,budgetMs){
  const rootMoves=legalMoves(st);
  if(!rootMoves.length) return null;
  orderMoves(rootMoves);
  const ctx={nodes:0,stop:false,deadline:performance.now()+(budgetMs||800)};
  let best=rootMoves[0];
  for(let depth=1;depth<=10;depth++){
    let iterBest=null, iterScore=-Infinity, alpha=-Infinity;
    for(let k=0;k<rootMoves.length;k++){
      const undo=applyMove(st,rootMoves[k]);
      const sc=-negamax(st,depth-1,-Infinity,-alpha,ctx,1);
      undo();
      if(ctx.stop) break;
      if(sc>iterScore){ iterScore=sc; iterBest=rootMoves[k]; }
      if(sc>alpha) alpha=sc;
    }
    if(iterBest && !ctx.stop) best=iterBest;
    if(ctx.stop || performance.now()>ctx.deadline) break;
  }
  return best;
}
/* ===== RULES END ===== */

/* ------------------------------------------------------------------ *
 * Config (same conventions as the other aikit tools)
 * ------------------------------------------------------------------ */
/** @param {string} s - CSS selector
 * @param {Element} [r=document] - root
 * @returns {Element|null} first match */
const $=(s,r)=>(r||document).querySelector(s);
/** @param {string} s - CSS selector
 * @param {Element|Document} [r=document] - root
 * @returns {Element[]} all matches */
const $$=(s,r)=>Array.from((r||document).querySelectorAll(s));
/** HTML-escape a value for safe interpolation into markup.
 * @param {*} s - value to escape (null/undefined become empty string)
 * @returns {string} escaped string */
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
/** @param {number} ms - milliseconds
 * @returns {Promise} resolves after the delay */
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

const LS_KEY='checkers-ai';
const DEFAULT_CFG={baseUrl:'',apiKey:'',model:'',temperature:0.3,undoAi:false};
const S={cfg:Object.assign({},DEFAULT_CFG)};

/** Persist settings + chosen variant to localStorage. Silently ignores quota/security errors. */
function saveCfg(){ try{ localStorage.setItem(LS_KEY,JSON.stringify({cfg:S.cfg,variant:G.variant})); }catch(e){} }
/** Restore settings + variant from localStorage into S.cfg / S.variant, merging over defaults. */
function loadCfg(){
  let d=null;
  try{ d=JSON.parse(localStorage.getItem(LS_KEY)||'null'); }catch(e){ d=null; }
  if(d && d.cfg) S.cfg=Object.assign({},DEFAULT_CFG,d.cfg);
  if(d && d.variant && VARIANTS[d.variant]) S.variant=d.variant;
}
/** Whether an AI endpoint is configured well enough to call: needs baseUrl+model,
 * an apiKey, or a non-OpenAI baseUrl (keyless local endpoints).
 * @returns {boolean} true when requestModelMove may attempt a model call */
function modelReady(){
  /* Custom endpoints may omit a key; OpenAI's hosted endpoint may not. */
  const c=S.cfg;
  if(!String(c.baseUrl||'').trim() || !String(c.model||'').trim()) return false;
  if(c.apiKey && c.apiKey.trim()) return true;
  return !/api\.openai\.com/i.test(c.baseUrl);
}
/** Normalize a user-entered base URL into a full /chat/completions endpoint.
 * Accepts bare hosts, /v1-style prefixes, or an already-complete endpoint.
 * @param {string} raw - user input
 * @returns {string} resolved URL, or empty string for empty input */
function resolveEndpoint(raw){
  let u=String(raw||'').trim().replace(/\s+/g,'');
  if(!u) return '';
  u=u.replace(/\/+$/,'');
  if(/\/chat\/completions$/i.test(u)) return u;
  if(/\/v\d+[a-z0-9]*$/i.test(u)) return u+'/chat/completions';
  return u+'/v1/chat/completions';
}
/** @returns {string} the /models listing URL derived from the configured baseUrl */
function modelsEndpoint(){ return resolveEndpoint(S.cfg.baseUrl).replace(/\/chat\/completions$/i,'')+'/models'; }
/** @param {object} cfg - config with optional apiKey
 * @returns {object} fetch headers incl. Authorization when an apiKey is set */
function authHeaders(cfg){
  const h={'Content-Type':'application/json'};
  if(cfg.apiKey && cfg.apiKey.trim()) h.Authorization='Bearer '+cfg.apiKey.trim();
  return h;
}
/** Map a fetch/network failure to a localized, user-facing message.
 * @param {*} err - thrown error (may carry .status/.name)
 * @returns {string} translated description */
function describeFetchError(err){
  if(err && err.name==='AbortError') return t('err.timeout');
  if(err && err.status) return err.message;
  if(err instanceof TypeError) return t('err.cors');
  return (err && err.message) || t('err.generic');
}

/** POST a chat-completions request to the configured OpenAI-compatible endpoint.
 * @param {Array} messages - {role,content} chat messages
 * @param {object} [opts] - optional {temperature, maxTokens} overrides
 * @returns {Promise<string>} assistant message content
 * @throws {Error} localized error on missing endpoint, HTTP failure, non-JSON or empty reply */
async function chat(messages,opts){
  opts=opts||{};
  const url=resolveEndpoint(S.cfg.baseUrl);
  if(!url) throw new Error(t('err.noEndpoint'));
  const body={
    model:S.cfg.model,
    messages:messages,
    temperature: opts.temperature!=null ? opts.temperature : Number(S.cfg.temperature),
    max_tokens: opts.maxTokens || 220,
    stream:false
  };
  const ctrl=typeof AbortController!=='undefined' ? new AbortController() : null;
  const timer=ctrl ? setTimeout(function(){ ctrl.abort(); },25000) : null;
  let res;
  try{
    res=await fetch(url,{method:'POST',headers:authHeaders(S.cfg),body:JSON.stringify(body),signal:ctrl?ctrl.signal:undefined});
  }catch(err){
    if(timer) clearTimeout(timer);
    throw new Error(describeFetchError(err));
  }
  if(timer) clearTimeout(timer);
  if(!res.ok){
    let detail='';
    try{
      const txt=await res.text();
      try{
        const j=JSON.parse(txt);
        detail=(j && j.error && (j.error.message||j.error)) || j.message || '';
      }catch(e2){ detail=txt; }
    }catch(e3){}
    const err=new Error(t('err.requestFailed',{status:res.status})+(detail?': '+String(detail).slice(0,240):''));
    err.status=res.status;
    throw err;
  }
  let data;
  try{ data=await res.json(); }
  catch(e4){ throw new Error(t('err.notJson')); }
  const msg=data && data.choices && data.choices[0] && data.choices[0].message;
  let content=msg ? msg.content : '';
  if(Array.isArray(content)) content=content.map(c=>(c && (c.text||c.content)) || '').join('');
  content=String(content||'').trim();
  if(!content) throw new Error(t('err.empty'));
  return content;
}

/* ------------------------------------------------------------------ *
 * Game state
 * ------------------------------------------------------------------ */
const G={
  variant: VARIANTS.checkers,
  st: initialState(VARIANTS.checkers),
  player:'white',
  started:false,
  over:false,
  winner:null,
  result:'',
  selected:-1,
  last:null,
  moves:[],
  thinking:false,
  note:'',
  thought:''
};

const pieceEls=new Map();
let aiTimer=null;

/** @returns {object} the variant definition of the current game */
function V(){ return G.st.V; }
/** @returns {boolean} true when the human plays Black (board is displayed mirrored) */
function flipped(){ return G.player==='black'; }
/* Canonical board indexes stay fixed; Black only sees a mirrored display. */
/** Map a canonical board index to display coordinates, mirroring for a Black player.
 * @param {number} i - board index
 * @returns {{x:number,y:number}} display column/row */
function disp(i){
  const n=V().n, x=i%n, y=(i/n)|0;
  return flipped() ? {x:n-1-x,y:n-1-y} : {x:x,y:y};
}

/* ------------------------------------------------------------------ *
 * Board furniture
 * ------------------------------------------------------------------ */
/** (Re)build the board square grid, coordinates and CSS grid size for the current variant. */
function drawSquares(){
  const v=V(), n=v.n;
  $('#board').style.setProperty('--n',String(n));
  const host=$('#squares');
  const parts=[];
  for(let y=0;y<n;y++){
    for(let x=0;x<n;x++){
      const light=(x+y)%2===0;
      const dx=flipped()?n-1-x:x, dy=flipped()?n-1-y:y;
      let coords='';
      if(dy===n-1) coords+='<span class="coord file">'+v.files[dx]+'</span>';
      if(dx===0) coords+='<span class="coord rank">'+(n-dy)+'</span>';
      parts.push('<div class="sq '+(light?'light':'dark')+'">'+coords+'</div>');
    }
  }
  host.innerHTML=parts.join('');
  $('#board').setAttribute('aria-label',t('board.aria',{label:vT(v,'label')}));
}

const CROWN='<svg class="crown" viewBox="0 0 20 20" aria-hidden="true"><path d="M2.6 6.2 6.5 9.8 10 3.8 13.5 9.8 17.4 6.2 15.9 15.3H4.1z"/></svg>';

/** Reconcile DOM piece elements with the board: create missing, move existing,
 * animate removal of captured pieces. Pieces persist across renders keyed by id. */
function renderPieces(){
  const layer=$('#pieces');
  const n=V().n;
  const seen={};
  for(let i=0;i<n*n;i++){
    const p=G.st.cells[i];
    if(!p) continue;
    seen[p.id]=1;
    let el=pieceEls.get(p.id);
    if(!el){
      el=document.createElement('div');
      el.className='pc '+p.c+(p.k?' king':'')+' enter';
      el.innerHTML='<span class="body"></span>'+CROWN;
      layer.appendChild(el);
      pieceEls.set(p.id,el);
      (function(node){ setTimeout(function(){ node.classList.remove('enter'); },330); })(el);
    }
    el.classList.toggle('king',!!p.k);
    const d=disp(i);
    el.style.setProperty('--x',d.x);
    el.style.setProperty('--y',d.y);
    el.classList.toggle('sel',G.selected===i);
  }
  const dead=[];
  pieceEls.forEach(function(el,id){ if(!seen[id]) dead.push([id,el]); });
  dead.forEach(function(pair){
    const el=pair[1];
    el.classList.remove('sel');
    el.classList.add('dead');
    setTimeout(function(){ if(el.parentNode) el.parentNode.removeChild(el); pieceEls.delete(pair[0]); },320);
  });
}

/** Draw move hints/last-move markers as overlay elements. Capture targets show the chain length. */
function renderHints(){
  const hints=[];
  const shade=[];
  if(G.started && G.last){
    const spots=[G.last.from].concat(G.last.path||[G.last.to]);
    for(let k=0;k<spots.length;k++){
      const d=disp(spots[k]);
      shade.push('<i class="mk last" style="--x:'+d.x+';--y:'+d.y+'"></i>');
    }
  }
  if(G.started && !G.over && G.selected>=0 && G.st.turn===G.player){
    const moves=legalMoves(G.st);
    for(let k=0;k<moves.length;k++){
      if(moves[k].from!==G.selected) continue;
      const d=disp(moves[k].to);
      const cap=moves[k].caps.length;
      hints.push('<i class="mk '+(cap?'cap':'dot')+'" style="--x:'+d.x+';--y:'+d.y+'">'+(cap>1?'<b>'+cap+'</b>':'')+'</i>');
    }
  }
  $('#shade').innerHTML=shade.join('');
  $('#hints').innerHTML=hints.join('');
}

/** Update turn chip, score line, jump badge and the AI thought/note panel from game state. */
function renderStatus(){
  const dot=$('#turnDot'), chip=$('#turnChip'), sub=$('#turnSub');
  const v=V();
  const w=moveCount(G.st,'white'), b=moveCount(G.st,'black');
  const mustJump=G.started && !G.over && allCaptures(G.st).length>0;

  if(!G.started){
    chip.textContent=t('turn.ready');
    sub.textContent=t('turn.choose');
    dot.className='turnDot';
  }else if(G.over){
    chip.textContent = G.winner ? (G.winner===G.player?t('status.youWin'):t('status.aiWin')) : t('status.draw');
    sub.textContent = G.winner ? t('status.colorWins',{color:t(G.winner==='white'?'color.white':'color.black')}) : t('status.drawn');
    dot.className='turnDot done';
  }else{
    chip.textContent=(G.st.turn===G.player ? t('status.yourMove') : (G.thinking?t('status.aiThinking'):t('status.aiToMove')));
    sub.textContent=t('status.score',{white:t('color.white'),w:w,black:t('color.black'),b:b});
    dot.className='turnDot '+(G.st.turn==='white'?'white':'black')+(G.thinking?' thinking':'');
  }

  const badge=$('#jumpBadge');
  badge.hidden=!(mustJump && G.st.turn===G.player && !G.thinking);
  badge.textContent = v.majority ? t('jump.longest') : t('jump.compulsory');

  $('#hintLine').textContent = !G.started
    ? t('var.line',{label:vT(v,'label'),sub:vT(v,'sub')})
    : (G.over ? t('hint.newGame')
      : (G.thinking ? t('hint.validating')
        : (G.st.turn===G.player
          ? (mustJump ? t('hint.jump') : t('hint.drag'))
          : t('hint.aiChoosing'))));

  const thought=$('#thought');
  if(G.note){
    thought.hidden=false;
    thought.innerHTML='<b>AI</b>'+esc(G.note);
  }else if(G.thought && G.started && !G.over){
    thought.hidden=false;
    thought.innerHTML='<b>AI</b>'+esc(G.thought);
  }else{
    thought.hidden=true;
    thought.textContent='';
  }

  $('#undoBtn').disabled=!G.moves.length || G.thinking;
}

/** @param {object} p - piece snapshot {k,c}
 * @returns {string} move-log glyph (man / king) */
function glyph(p){ return p.k?'◉':'●'; }

/** Render the move list as two-column rows (number, White move, Black move) and autoscroll. */
function renderLog(){
  const list=$('#moveList');
  if(!G.moves.length){
    list.innerHTML='<li class="mvEmpty">'+esc(t('moves.empty',{sub:vT(V(),'sub')}))+'</li>';
  }else{
    const rows=[];
    for(let k=0;k<G.moves.length;k+=2){
      const a=G.moves[k], b=G.moves[k+1];
      rows.push('<li class="mv"><span class="mvNo">'+(k/2+1)+'.</span>'
        +'<span class="mvGlyph white">'+glyph(a.piece)+'</span>'
        +'<span class="mvTxt">'+esc(a.text)+'</span>'
        +(b ? '<span class="mvGlyph black">'+glyph(b.piece)+'</span><span class="mvTxt">'+esc(b.text)+'</span>' : '<span class="mvTxt"></span>')
        +'</li>');
    }
    list.innerHTML=rows.join('');
    list.scrollTop=list.scrollHeight;
  }
  $('#moveCount').textContent=G.moves.length;
}

/** Re-render every board UI layer (pieces, hints, status, move log). */
function renderAll(){
  renderPieces();
  renderHints();
  renderStatus();
  renderLog();
}

/* ------------------------------------------------------------------ *
 * Moves
 * ------------------------------------------------------------------ */
/** Convert a pointer event position to a canonical board index (un-mirrors for Black).
 * @param {PointerEvent} ev - pointer event with clientX/clientY
 * @returns {number} board index */
function pointFromEvent(ev){
  const n=V().n;
  const r=$('#board').getBoundingClientRect();
  let x=Math.floor((ev.clientX-r.left)/r.width*n);
  let y=Math.floor((ev.clientY-r.top)/r.height*n);
  x=Math.max(0,Math.min(n-1,x));
  y=Math.max(0,Math.min(n-1,y));
  if(flipped()){ x=n-1-x; y=n-1-y; }
  return y*n+x;
}

/** Animate the dragged piece to the target square then back, with a shake, to signal an illegal move.
 * @param {number} from - origin board index
 * @param {number} to - attempted target board index */
function rejectBounce(from,to){
  const p=G.st.cells[from];
  if(!p) return;
  const el=pieceEls.get(p.id);
  if(!el) return;
  const a=disp(from), b=disp(to);
  el.style.setProperty('--x',b.x);
  el.style.setProperty('--y',b.y);
  setTimeout(function(){
    el.style.setProperty('--x',a.x);
    el.style.setProperty('--y',a.y);
    el.classList.add('shake');
    setTimeout(function(){ el.classList.remove('shake'); },360);
  },140);
}

/** Explain why moving from->to is not legal, as a localized reason string.
 * @param {number} from - origin board index
 * @param {number} to - target board index
 * @returns {string} translated reason for the toast */
function illegalReason(from,to){
  const st=G.st, v=st.V, p=st.cells[from];
  if(!p) return t('illegal.none');
  if(p.c!==st.turn) return t('illegal.notYours');
  const q=st.cells[to];
  if(q && q.c===p.c) return t('illegal.ownPiece');
  const caps=allCaptures(st);
  if(caps.length){
    if(v.majority){
      let most=0, mine=false;
      for(let k=0;k<caps.length;k++){
        if(caps[k].caps.length>most) most=caps[k].caps.length;
        if(caps[k].from===from) mine=true;
      }
      if(!mine || most===1) return t('illegal.compulsory');
      return t('illegal.notLongest',{n:most});
    }
    return t('illegal.compulsory');
  }
  if(!p.k){
    const dy=((to/v.n)|0)-((from/v.n)|0);
    if(dy===-fwd(p.c)) return t('illegal.backwards');
    return t('illegal.manStep');
  }
  if(v.flying) return t('illegal.kingFly');
  return t('illegal.kingStep');
}

/** Try to play a move: selects own pieces, validates against legalMoves,
 * rejects with a bounce + reason toast, or commits the chosen move.
 * @param {number} from - origin board index (-1 = none)
 * @param {number} to - target board index */
function attemptMove(from,to){
  if(from===to) return;
  const target=G.st.cells[to];
  if(target && target.c===G.st.turn){ G.selected=to; renderPieces(); renderHints(); renderStatus(); return; }
  const options=legalMoves(G.st).filter(function(m){ return m.from===from && m.to===to; });
  if(!options.length){
    const reason=illegalReason(from,to);
    rejectBounce(from,to);
    toast(t('illegal.toast',{reason:reason}));
    G.selected=-1;
    renderPieces(); renderHints(); renderStatus();
    return;
  }
  /* Capture chains can share endpoints but take different victims; first option wins. */
  commitMove(options[0]);
}

/** Apply a validated move to the game state, record it (with undo closure) in the
 * move log, refresh the UI and hand off to finishTurn.
 * @param {object} mv - legal move object */
function commitMove(mv){
  const st=G.st;
  const piece=st.cells[mv.from];
  const text=moveText(mv,st);
  const undo=applyMove(st,mv);
  G.moves.push({
    text:text,
    piece:{k:!!(piece.k||mv.crown),c:piece.c},
    undo:undo,
    from:mv.from,
    to:mv.to,
    path:mv.path.slice()
  });
  G.last={from:mv.from,to:mv.to,path:mv.path.slice()};
  G.selected=-1;
  G.note='';
  renderAll();
  finishTurn();
}

/** After each move: check win/draw conditions (no pieces, no legal moves,
 * half-move draw) then trigger the AI reply if needed. */
function finishTurn(){
  const mover=other(G.st.turn);
  if(moveCount(G.st,G.st.turn)===0){ endGame('pieces',mover); return; }
  if(!legalMoves(G.st).length){ endGame('blocked',mover); return; }
  if(G.st.half>=G.st.V.drawPlies){ endGame('draw',null); return; }
  renderStatus();
  maybeAI();
}

/** End the game, update state and show the result dialog with localized copy.
 * @param {string} result - 'pieces' | 'blocked' | 'draw'
 * @param {string|null} winner - 'white' | 'black' | null */
function endGame(result,winner){
  G.over=true;
  G.thinking=false;
  G.result=result;
  G.selected=-1;
  G.winner=winner;
  renderAll();

  const winnerName=t(winner==='white'?'color.white':'color.black');
  const loser=t(winner==='white'?'color.black':'color.white');
  const moveNo=Math.ceil(G.moves.length/2);
  const v=V();
  let kicker=t('end.kicker.over'), headline=t('end.head.draw'), body='';

  if(result==='pieces'){
    kicker=t('end.kicker.pieces');
    headline=(winner===G.player?t('end.head.you'):t('end.head.ai'));
    body=t(moveNo===1?'end.body.piecesOne':'end.body.piecesMany',{loser:loser,n:moveNo});
  }else if(result==='blocked'){
    kicker=t('end.kicker.blocked');
    headline=(winner===G.player?t('end.head.you'):t('end.head.ai'));
    body=t('end.body.blocked',{loser:loser,winner:winnerName,n:moveNo});
  }else{
    kicker=t('end.kicker.drawn');
    headline=t('end.head.draw');
    body=t('end.body.draw',{n:v.drawPlies/2});
  }

  $('#endKicker').textContent=kicker;
  $('#endHeadline').textContent=headline;
  $('#endBody').textContent=body;
  $('#endDialog').hidden=false;
  $('#endClose').focus();
}

/* ------------------------------------------------------------------ *
 * Pointer input: drag or tap
 * ------------------------------------------------------------------ */
let dragState=null;

/** Pointer down on the board: begin a potential drag of the player's piece,
 * or toast when tapping an opponent piece / during the AI turn.
 * @param {PointerEvent} ev - pointer event */
function boardPointerDown(ev){
  if(!G.started || G.over) return;
  if(ev.button!=null && ev.button>0) return;
  if(G.thinking || G.st.turn!==G.player){
    toast(t('toast.waitAI'));
    return;
  }
  const i=pointFromEvent(ev);
  const p=G.st.cells[i];
  dragState={from:-1,id:null,x:ev.clientX,y:ev.clientY,moved:false,wasSelected:false};
  if(p && p.c===G.st.turn){
    dragState.from=i;
    dragState.id=p.id;
    dragState.wasSelected=(G.selected===i);
    if(!dragState.wasSelected){ G.selected=i; renderPieces(); renderHints(); renderStatus(); }
    const board=$('#board');
    if(board.setPointerCapture){ try{ board.setPointerCapture(ev.pointerId); }catch(e){} }
    if(ev.cancelable) ev.preventDefault();
  }else if(G.selected<0 && p){
    toast(t('toast.aiPiece'));
  }
}

/** Pointer move: past a small threshold, lift the dragged piece and follow the pointer.
 * @param {PointerEvent} ev - pointer event */
function boardPointerMove(ev){
  const d=dragState;
  if(!d || d.from<0) return;
  const dx=ev.clientX-d.x, dy=ev.clientY-d.y;
  if(!d.moved && Math.abs(dx)+Math.abs(dy)<6) return;
  d.moved=true;
  const el=pieceEls.get(d.id);
  if(!el) return;
  const r=$('#board').getBoundingClientRect();
  const n=V().n;
  const home=disp(d.from);
  const cx=r.left+(home.x+0.5)*r.width/n;
  const cy=r.top+(home.y+0.5)*r.height/n;
  el.classList.add('dragging');
  el.style.transform='translate(-50%,-50%) translate('+(ev.clientX-cx)+'px,'+(ev.clientY-cy)+'px) scale(1.09)';
  if(ev.cancelable) ev.preventDefault();
}

/** Pointer up: drop the dragged piece on the hovered square (attemptMove),
 * deselect on a tap, or run a tap-selected move.
 * @param {PointerEvent} ev - pointer event */
function boardPointerUp(ev){
  const d=dragState;
  dragState=null;
  if(!d) return;
  const el=d.id ? pieceEls.get(d.id) : null;
  if(el){ el.classList.remove('dragging'); el.style.transform=''; }
  if(!G.started || G.over || G.thinking || G.st.turn!==G.player) return;
  const to=pointFromEvent(ev);
  if(d.from>=0){
    if(d.moved){
      if(to!==d.from) attemptMove(d.from,to);
      return;
    }
    if(d.wasSelected){ G.selected=-1; renderPieces(); renderHints(); renderStatus(); }
    return;
  }
  if(G.selected>=0){ attemptMove(G.selected,to); return; }
}

/** Abort an in-progress drag (pointercancel): snap the piece back and clear selection. */
function boardPointerCancel(){
  const d=dragState;
  dragState=null;
  if(!d || !d.id) return;
  const el=pieceEls.get(d.id);
  if(el){ el.classList.remove('dragging'); el.style.transform=''; }
  G.selected=-1;
  renderPieces(); renderHints(); renderStatus();
}

/* ------------------------------------------------------------------ *
 * AI
 * ------------------------------------------------------------------ */
/** Schedule an AI move after a short delay when it is the AI's turn. */
function maybeAI(){
  if(!G.started || G.over || G.thinking) return;
  if(G.st.turn===G.player) return;
  clearTimeout(aiTimer);
  aiTimer=setTimeout(function(){ aiMove(); },420);
}

/** Produce and play the AI move: try the configured model (validated against the
 * legal list, with retries), fall back to the built-in engine, enforce a minimum
 * human-feeling delay, then commit. */
async function aiMove(){
  if(!G.started || G.over || G.thinking || G.st.turn===G.player) return;
  let legal=legalMoves(G.st);
  if(!legal.length){ endGame('blocked',other(G.st.turn)); return; }

  G.thinking=true;
  G.note='';
  renderStatus();

  const started=performance.now();
  let mv=null, note='';

  if(modelReady()){
    try{
      const reply=await requestModelMove(legal);
      if(reply){ mv=reply.mv; note=reply.thought||''; }
      else{
        G.note=t('note.noLegal');
        toast(t('toast.modelIllegal'));
      }
    }catch(err){
      G.note=t('note.endpoint',{err:describeFetchError(err)});
      toast(t('toast.endpointFail',{err:describeFetchError(err)}));
    }
  }

  if(!mv){
    G.note=G.note||t('note.engineChoosing');
    renderStatus();
    await sleep(50);
    mv=searchMove(G.st,900);
  }

  /* Pad fast engine replies so the opponent still has a human-feeling delay. */
  const wait=Math.max(0,560-(performance.now()-started));
  if(wait>0) await sleep(wait);

  legal=legalMoves(G.st);
  let chosen=null;
  for(let k=0;k<legal.length;k++){
    if(mv && legal[k].from===mv.from && legal[k].to===mv.to){ chosen=legal[k]; break; }
  }
  G.thinking=false;
  if(!chosen){
    G.note=t('note.rejected');
    renderStatus();
    chosen=searchMove(G.st,600) || legal[0];
    if(!chosen){ endGame('blocked',other(G.st.turn)); return; }
  }
  G.thought=note||G.thought;
  G.note='';
  commitMove(chosen);
}

/* ------------------------------------------------------------------ *
 * Asking the model
 * ------------------------------------------------------------------ */
/** @returns {string} system prompt describing the AI's strength, the variant rules
 * and the required JSON reply format */
function aiSystem(){
  const v=V();
  const rules = v.key==='checkers'
    ? 'Rules (standard checkers, 8x8): a man steps one square diagonally forward and captures forward only; a king steps and captures one square in any diagonal direction; reaching the far row crowns a man and ends its move; captures are compulsory and a chain must be jumped to its end; a side with no piece or no legal move loses.'
    : 'Rules (international draughts, 10x10): a man steps one square diagonally forward and captures forwards or backwards; a king slides any distance along a diagonal, captures an enemy piece from a distance and lands on any empty square beyond it; the capture taking the most pieces is compulsory; captured pieces stay on the board until the move ends and cannot be jumped twice; a man only crowns when its move ends on the far row; a side with no piece or no legal move loses.';
  return [
    'You are a strong '+v.label.toLowerCase()+' player.',
    rules,
    'You will be given the position, the recent moves and the complete list of legal moves in coordinate notation ('+squareName(0,v)+'-'+squareName(v.n+1,v)+' for a step, a-b-c style chains with x for jumps). Choose one move from that list and copy it verbatim.',
    'Reply with one JSON object and nothing else: {"move":"<move>","thought":"<12 words at most>"}'
  ].join('\n');
}

/** Render the position as an ASCII board for the model prompt.
 * @param {object} st - game state
 * @returns {string} multi-line board diagram */
function boardText(st){
  const v=st.V, n=v.n;
  const rows=['   +'+'-'.repeat(n*2+1)+'+'];
  for(let y=0;y<n;y++){
    let line=String(n-y).padStart(2,' ')+' | ';
    for(let x=0;x<n;x++){
      const p=st.cells[y*n+x];
      line += (p ? (p.c==='white' ? (p.k?'W':'w') : (p.k?'B':'b')) : ((x+y)%2?'·':' '))+' ';
    }
    rows.push(line+'|');
  }
  rows.push('   +'+'-'.repeat(n*2+1)+'+');
  rows.push('    '+v.files.split('').join(' '));
  return rows.join('\n');
}

/** Build the user prompt: variant, side to move, move number, board diagram,
 * piece counts, recent moves and the verbatim legal move list.
 * @param {Array} legal - legal move objects
 * @returns {string} prompt text */
function aiPrompt(legal){
  const v=V();
  const mine=G.st.turn==='white'?'White':'Black';
  const list=legal.map(function(m){ return moveText(m,G.st); }).join(' ');
  const recent=G.moves.slice(-8).map(function(m){ return m.text; }).join(' ');
  return [
    v.label+' ('+v.sub+'). You are playing '+mine+' and it is your turn. Move number '+(Math.floor(G.moves.length/2)+1)+'.',
    '',
    'POSITION — w/W are White men/kings, b/B are Black men/kings, · marks a playable square; rank '+(v.n)+' at the top.',
    boardText(G.st),
    '',
    'PIECES: White '+moveCount(G.st,'white')+' · Black '+moveCount(G.st,'black')+'.',
    'RECENT MOVES: '+(recent||'(none)'),
    '',
    'LEGAL MOVES (copy exactly one of these):',
    list,
    '',
    (v.majority
      ? 'Captures are compulsory and must be the longest available: if any move contains an x, play a capture, and prefer the one taking the most pieces.'
      : 'Captures are compulsory: if any move contains an x, you must play a capture.'),
    'Reply with JSON only: {"move":"<move>","thought":"<12 words>"}'
  ].join('\n');
}

/** Extract {move, thought} from a model reply: strips code fences, parses the first
 * JSON object, and falls back to a regex coordinate scan when no JSON is present.
 * @param {string} raw - raw model output
 * @returns {{move:string,thought:string}} parsed fields (thought truncated to 180 chars) */
function parseMoveReply(raw){
  const s=String(raw||'').replace(/```(?:json)?/gi,'');
  let obj=null;
  const start=s.indexOf('{');
  if(start>=0){
    let depth=0, end=-1;
    for(let i=start;i<s.length;i++){
      if(s[i]==='{') depth++;
      else if(s[i]==='}'){ depth--; if(!depth){ end=i; break; } }
    }
    if(end>start){ try{ obj=JSON.parse(s.slice(start,end+1)); }catch(e){ obj=null; } }
  }
  let move=obj && (obj.move||obj.bestmove||obj.best_move);
  const thought=obj && (obj.thought||obj.reason||obj.why||'');
  if(!move){
    const m=s.match(/([a-j])\s*(\d{1,2})\s*(?:-|–|—|>|to|→|x|×)?\s*([a-j])\s*(\d{1,2})/i);
    if(m) move=m[0];
  }
  return {move:String(move||''),thought:String(thought||'').slice(0,180)};
}

/** Match a reply string against the legal move list by its first and last
 * coordinate (capture chains list every jump; endpoints define the move).
 * @param {string} str - reply text
 * @param {Array} legal - legal move objects
 * @returns {object|null} matching legal move, or null */
function matchLegal(str,legal){
  const v=V();
  const s=String(str||'').toLowerCase().replace(/\s+/g,'');
  const re=new RegExp('([a-'+v.files[v.n-1]+'])(\\d{1,2})','g');
  /* Capture replies list every jump; endpoints are the first and last coordinates. */
  const pairs=[];
  let m;
  while((m=re.exec(s))){
    const f=v.files.indexOf(m[1]);
    const rank=Number(m[2]);
    if(f<0 || !(rank>=1 && rank<=v.n)) continue;
    pairs.push((v.n-rank)*v.n+f);
  }
  if(pairs.length<2) return null;
  const from=pairs[0];
  const to=pairs[pairs.length-1];
  const hit=legal.filter(function(mv){ return mv.from===from && mv.to===to; });
  return hit.length ? hit[0] : null;
}

/** Ask the model for a move, retrying up to 3 times with corrective feedback
 * when the reply is unparseable or not in the legal list.
 * @param {Array} legal - legal move objects
 * @returns {Promise<{mv:object,thought:string}|null>} validated move + note, or null */
async function requestModelMove(legal){
  const msgs=[
    {role:'system',content:aiSystem()+AI_LANG_NOTE},
    {role:'user',content:aiPrompt(legal)}
  ];
  const example=moveText(legal[0],G.st);
  for(let attempt=1;attempt<=3;attempt++){
    const raw=await chat(msgs,{temperature:Number(S.cfg.temperature),maxTokens:200});
    const parsed=parseMoveReply(raw);
    const mv=matchLegal(parsed.move,legal);
    if(mv) return {mv:mv,thought:parsed.thought};

    G.note=t('note.attempt',{n:attempt,move:String(parsed.move||'no move').slice(0,18)});
    renderStatus();
    msgs.push({role:'assistant',content:String(raw).slice(0,400)});
    msgs.push({role:'user',content:'That move is illegal in this position and has been reversed. You must reply with one move copied verbatim from the LEGAL MOVES list (for example "'+example+'"). Reply with JSON only.'});
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * New game / undo
 * ------------------------------------------------------------------ */
/** Remove every DOM piece element (e.g. when switching variant or resetting). */
function clearPieces(){
  pieceEls.forEach(function(el){ if(el.parentNode) el.parentNode.removeChild(el); });
  pieceEls.clear();
}

/** Reset the game state to a fresh board for the current variant and hide the end dialog. */
function resetBoardState(){
  clearTimeout(aiTimer);
  G.st=initialState(G.variant);
  G.over=false;
  G.winner=null;
  G.result='';
  G.selected=-1;
  G.last=null;
  G.moves=[];
  G.thinking=false;
  G.note='';
  G.thought='';
  $('#endDialog').hidden=true;
}

/** Switch the rules variant: updates chips + rule list, rebuilds the board when
 * no game is running, and persists the choice.
 * @param {string} key - VARIANTS key ('checkers' or 'intl') */
function setVariant(key){
  G.variant=VARIANTS[key] || VARIANTS.checkers;
  $$('.vChip').forEach(function(b){ b.classList.toggle('on', b.dataset.variant===G.variant.key); });
  $('#startRules').innerHTML=vRules(G.variant).map(function(rule){ return '<li>'+esc(rule)+'</li>'; }).join('');
  if(!G.started){
    G.st=initialState(G.variant);
    clearPieces();
    drawSquares();
    renderAll();
  }
  try{ localStorage.setItem(LS_KEY,JSON.stringify({cfg:S.cfg,variant:G.variant.key})); }catch(e){}
}

/** Return to the pre-game start overlay with a fresh board, human always White. */
function resetToStart(){
  resetBoardState();
  G.started=false;
  G.player='white';
  clearPieces();
  drawSquares();
  $('#startOverlay').hidden=false;
  renderAll();
}

/** Begin a game as the given side; kicks off the AI immediately if it moves first.
 * @param {string} playerSide - 'white' or 'black' ('black' = human plays Black) */
function startGame(playerSide){
  resetBoardState();
  G.player=playerSide;
  G.started=true;
  clearPieces();
  drawSquares();
  $('#startOverlay').hidden=true;
  renderAll();
  if(G.st.turn!==G.player) maybeAI();
  else toast(t('start.toast',{label:vT(G.variant,'label'),sub:vT(G.variant,'sub')}));
}

/** Take back moves: one ply when undoAi is enabled, otherwise back to the player's
 * previous turn (AI reply included). Re-triggers the AI if the turn passes to it. */
function undo(){
  if(!G.started || G.thinking || !G.moves.length) return;
  clearTimeout(aiTimer);
  let count=0;
  if(S.cfg.undoAi){
    G.moves.pop().undo();
    count=1;
  }else{
    do{
      G.moves.pop().undo();
      count++;
    } while(G.moves.length && G.st.turn!==G.player);
  }
  const last=G.moves[G.moves.length-1];
  G.last=last ? {from:last.from,to:last.to,path:last.path} : null;
  G.over=false;
  G.winner=null;
  G.result='';
  G.selected=-1;
  G.note='';
  G.thought='';
  $('#endDialog').hidden=true;
  renderAll();
  toast(count>1 ? t('toast.roundBack') : (G.st.turn===G.player ? t('toast.moveBack') : t('toast.aiBack')));
  if(G.st.turn!==G.player) maybeAI();
}

/* ------------------------------------------------------------------ *
 * Toast & settings
 * ------------------------------------------------------------------ */
let toastTimer=null;
/** Show a transient toast message.
 * @param {string} msg - message text
 * @param {number} [ms=2800] - display duration */
function toast(msg,ms){
  const el=$('#toast');
  el.textContent=msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer=setTimeout(function(){ el.classList.remove('show'); },ms||2800);
}

/** Refresh header/status labels and buttons to reflect whether a model endpoint is configured. */
function syncAiLabels(){
  const ready=modelReady();
  const name=ready ? String(S.cfg.model||'AI') : t('status.local');
  $('#statusText').textContent=name;
  $('#statusPill').classList.toggle('on',ready);
  $('#statusPill').hidden=!ready;
  $('#settingsBtn').hidden=!ready;
  $('#connectBtn').hidden=ready;
  $('#aiBadge').textContent=ready?t('ai.badgeModel'):t('ai.badgeLocal');
  $('#aiLine').textContent=ready
    ? t('ai.lineModel',{name:name})
    : t('ai.lineLocal');
}

/** Populate and show the AI settings sheet from current config. */
function openSettings(){
  $('#cfgUrl').value=S.cfg.baseUrl||'';
  $('#cfgKey').value=S.cfg.apiKey||'';
  $('#cfgModel').value=S.cfg.model||'';
  $('#cfgTemp').value=String(S.cfg.temperature);
  $('#cfgTempVal').textContent=Number(S.cfg.temperature).toFixed(2);
  $('#cfgResolved').textContent=resolveEndpoint(S.cfg.baseUrl)||'—';
  $('#cfgUndoAi').checked=!!S.cfg.undoAi;
  $('#testResult').textContent='';
  $('#testResult').className='testResult';
  $('#modelChips').hidden=true;
  $('#modelChips').innerHTML='';
  $('#cfgKey').type='password';
  $('#toggleKey').textContent=t('settings.show');
  $('#settingsSheet').hidden=false;
}
/** Hide the AI settings sheet. */
function closeSettings(){ $('#settingsSheet').hidden=true; }

/** Read the settings form into S.cfg, persist and refresh AI status labels. */
function saveSettings(){
  S.cfg={
    baseUrl:$('#cfgUrl').value.trim()||DEFAULT_CFG.baseUrl,
    apiKey:$('#cfgKey').value,
    model:$('#cfgModel').value.trim()||DEFAULT_CFG.model,
    temperature:Number($('#cfgTemp').value),
    undoAi:$('#cfgUndoAi').checked
  };
  saveCfg();
  syncAiLabels();
  closeSettings();
  toast(modelReady() ? t('toast.savedModel',{model:S.cfg.model}) : t('toast.savedLocal'));
}

/** Send a minimal chat request with the form values (without saving) and report success/failure. */
async function testConnection(){
  const btn=$('#testConn'), out=$('#testResult');
  const cfg={baseUrl:$('#cfgUrl').value.trim(),apiKey:$('#cfgKey').value,model:$('#cfgModel').value.trim(),temperature:0.2};
  if(!cfg.baseUrl || !cfg.model){
    out.textContent=t('test.needFields');
    out.className='testResult bad';
    return;
  }
  const prev=Object.assign({},S.cfg);
  S.cfg=cfg;
  btn.disabled=true;
  out.textContent=t('test.testing');
  out.className='testResult';
  try{
    await chat([{role:'user',content:'Reply with the single word: ready'}],{maxTokens:12,temperature:0});
    out.textContent=t('test.ok');
    out.className='testResult ok';
  }catch(err){
    out.textContent=describeFetchError(err);
    out.className='testResult bad';
  }finally{
    S.cfg=prev;
    btn.disabled=false;
  }
}

/** Query the endpoint's /models list and render clickable model-id chips into the settings sheet. */
async function fetchModels(){
  const btn=$('#fetchModels'), box=$('#modelChips');
  btn.disabled=true;
  try{
    const res=await fetch(modelsEndpoint(),{headers:authHeaders(S.cfg)});
    if(!res.ok) throw new Error(t('err.requestFailed',{status:res.status}));
    const data=await res.json();
    const ids=(data && data.data ? data.data : []).map(function(m){ return m && m.id; }).filter(Boolean).slice(0,60);
    if(!ids.length){ toast(t('toast.modelsEmpty')); return; }
    box.innerHTML=ids.map(function(id){ return '<button type="button" data-model="'+esc(id)+'">'+esc(id)+'</button>'; }).join('');
    box.hidden=false;
    $$('#modelChips button').forEach(function(b){ b.onclick=function(){ $('#cfgModel').value=b.dataset.model; }; });
  }catch(err){
    toast(describeFetchError(err));
  }finally{
    btn.disabled=false;
  }
}

/* ------------------------------------------------------------------ *
 * Wiring & boot
 * ------------------------------------------------------------------ */
/** Attach all DOM event handlers: board pointer input, buttons, settings form, dialogs, Escape key. */
function wire(){
  $('#settingsBtn').onclick=openSettings;
  $('#connectBtn').onclick=openSettings;
  $('#statusPill').onclick=openSettings;
  $('#aiSettingsBtn').onclick=openSettings;
  $('#newBtn').onclick=resetToStart;
  $('#undoBtn').onclick=undo;
  const board=$('#board');
  board.addEventListener('pointerdown',boardPointerDown);
  board.addEventListener('pointermove',boardPointerMove);
  board.addEventListener('pointerup',boardPointerUp);
  board.addEventListener('pointercancel',boardPointerCancel);
  $$('[data-close-settings]').forEach(function(b){ b.onclick=closeSettings; });
  $('#settingsForm').addEventListener('submit',function(ev){ ev.preventDefault(); saveSettings(); });
  $('#toggleKey').onclick=function(){
    const k=$('#cfgKey');
    k.type = k.type==='password' ? 'text' : 'password';
    $('#toggleKey').textContent = k.type==='password' ? t('settings.show') : t('settings.hide');
  };
  $('#cfgTemp').oninput=function(){ $('#cfgTempVal').textContent=Number($('#cfgTemp').value).toFixed(2); };
  $('#cfgUrl').oninput=function(){ $('#cfgResolved').textContent=resolveEndpoint($('#cfgUrl').value)||'—'; };
  $('#testConn').onclick=testConnection;
  $('#fetchModels').onclick=fetchModels;
  $$('.vChip').forEach(function(b){
    b.onclick=function(){ setVariant(b.dataset.variant); };
  });
  $$('.startBtns [data-first]').forEach(function(b){
    b.onclick=function(){ startGame(b.dataset.first==='ai' ? 'black' : 'white'); };
  });
  $('#endClose').onclick=function(){ $('#endDialog').hidden=true; };
  $('#endNew').onclick=function(){ $('#endDialog').hidden=true; resetToStart(); };
  $$('[data-close-end]').forEach(function(b){ b.onclick=function(){ $('#endDialog').hidden=true; }; });
  document.addEventListener('keydown',function(ev){
    if(ev.key!=='Escape') return;
    if(!$('#settingsSheet').hidden){ closeSettings(); return; }
    if(!$('#endDialog').hidden){ $('#endDialog').hidden=true; }
  });
}

loadCfg();
if(S.variant && VARIANTS[S.variant]) G.variant=VARIANTS[S.variant];
G.st=initialState(G.variant);
drawSquares();
syncAiLabels();
wire();
setVariant(G.variant.key);
resetToStart();

  /* ---------- Language selector ---------- */
  // Custom dropdown: the button face swaps to a short code on small screens
  // via CSS, while the menu always lists full names. Each language is a
  // separate HTML file, so picking one navigates to it.
  const langSelect = document.getElementById('langSelect');
  if (langSelect) {
    const langBtn = langSelect.querySelector('.lang-btn');
    const langMenu = langSelect.querySelector('.lang-menu');
    const langItems = [...langMenu.querySelectorAll('li')];
    const langFull = langBtn.querySelector('.lang-full');
    const langCode = langBtn.querySelector('.lang-code');
    const curFile = location.pathname.split('/').pop() || 'index.html';
    /** Highlight the menu item matching the current page file and mirror its name/code onto the button. */
    const markLang = () => {
      langItems.forEach(li => {
        const on = li.dataset.value === curFile;
        li.setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) { langFull.textContent = li.dataset.full; langCode.textContent = li.dataset.code; }
      });
    };
    /** Collapse the language menu and reset the button's aria-expanded state. */
    const closeLang = () => { langMenu.hidden = true; langBtn.setAttribute('aria-expanded', 'false'); };
    markLang();
    langBtn.addEventListener('click', e => {
      e.stopPropagation();
      const open = langMenu.hidden;
      langMenu.hidden = !open;
      langBtn.setAttribute('aria-expanded', String(open));
    });
    langItems.forEach(li => li.addEventListener('click', () => { location.href = li.dataset.value; }));
    document.addEventListener('click', e => { if (!langSelect.contains(e.target)) closeLang(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeLang(); });
  }

  /* ---------- Share ---------- */
  /** Share the page via navigator.share, falling back to copying the URL to the clipboard. */
  async function sharePage(){
    const data = { title: document.title, url: location.href };
    try {
      if (navigator.share) { await navigator.share(data); }
      else {
        await navigator.clipboard.writeText(location.href);
        toast(t('nav.copied'));
      }
    } catch (e) {}
  }
  const shareBtn = document.getElementById('shareBtn');
  if (shareBtn) shareBtn.addEventListener('click', sharePage);
  const footShare = document.getElementById('footShare');
  if (footShare) footShare.addEventListener('click', sharePage);

  /* ---------- Contact dialog ---------- */
  const contactSheet = document.getElementById('contactSheet');
  const contactForm = document.getElementById('contactForm');
  const contactStatus = document.getElementById('contactStatus');
  const cfSend = document.getElementById('cfSend');
  /** Hide the contact dialog. */
  function closeContact(){ if (contactSheet) contactSheet.hidden = true; }
  $$('[data-contact-open]').forEach(function(btn){
    btn.addEventListener('click', function(){
      if (!contactSheet) return;
      contactStatus.hidden = true; contactStatus.textContent = '';
      contactStatus.className = 'cStatus';
      contactSheet.hidden = false;
      const n = document.getElementById('cfName'); if (n) n.focus();
    });
  });
  $$('[data-close-contact]').forEach(function(el){ el.addEventListener('click', closeContact); });
  document.addEventListener('keydown', function(ev){
    if (ev.key === 'Escape' && contactSheet && !contactSheet.hidden) closeContact();
  });
  if (contactForm) contactForm.addEventListener('submit', async function(ev){
    ev.preventDefault();
    if (cfSend.disabled) return;
    /** Show a validation/success message inside the contact form.
     * @param {string} msg - message text
     * @param {boolean} ok - true for success styling, false for error */
    function status(msg, ok){
      contactStatus.hidden = false;
      contactStatus.textContent = msg;
      contactStatus.className = 'cStatus ' + (ok ? 'ok' : 'err');
    }
    const name = document.getElementById('cfName').value.trim();
    const email = document.getElementById('cfEmail').value.trim();
    const message = document.getElementById('cfMessage').value.trim();
    if (!name) { status(t('contact.errName'), false); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { status(t('contact.errEmail'), false); return; }
    if (message.length < 10) { status(t('contact.errMessage'), false); return; }
    cfSend.disabled = true;
    const sendLabel = cfSend.querySelector('span');
    const oldLabel = sendLabel ? sendLabel.textContent : '';
    if (sendLabel) sendLabel.textContent = t('contact.sending');
    try {
      const body = new URLSearchParams({
        name: name, email: email, message: message,
        website: contactForm.querySelector('[name="website"]').value || ''
      });
      const res = await fetch('https://jctansg.alwaysdata.net/contact/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: body
      });
      const data = await res.json().catch(function(){ return {}; });
      if (res.ok && data.ok) {
        contactForm.reset();
        status(t('contact.success'), true);
        setTimeout(closeContact, 2200);
      } else {
        status(t('contact.error'), false);
      }
    } catch (e) {
      status(t('contact.error'), false);
    } finally {
      cfSend.disabled = false;
      if (sendLabel) sendLabel.textContent = oldLabel;
    }
  });
})();
