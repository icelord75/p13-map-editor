// Interface translation tool for index.html.
// Run: NODE_PATH=/usr/share/nodejs node tools/i18n.mjs <command>
//   wrap     wrap every Cyrillic string literal and template of the main script in _t(...)
//   extract  collect _t keys into i18n/en.json (keeps existing translations, drops unused ones)
//   build    embed i18n/en.json into index.html as <script id="i18n-en">
//   check    fail if a key has no translation, a translation breaks {N} or HTML tags,
//            or a Cyrillic literal is left outside _t
// Keys are the Russian strings themselves; templates become _t("…{0}…", expr).
import fs from "node:fs";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
const require=createRequire(import.meta.url);
const req=n=>{try{return require(n);}catch(e){return require("/usr/share/nodejs/"+n);}};
const acorn=req("acorn"), walk=req("acorn-walk");

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const HTML=path.join(ROOT,"index.html"), EN=path.join(ROOT,"i18n/en.json");
const CY=/[А-Яа-яЁё]/;
const OPEN="<script>\n", MARK="/* i18n runtime */";

function mainScript(s){
  const i=s.indexOf("<script>"); if(i<0) throw new Error("main <script> not found");
  const a=i+"<script>".length, b=s.indexOf("</script>",a);
  return {a,b,code:s.slice(a,b)};
}
const parse=code=>acorn.parse(code,{ecmaVersion:2023,sourceType:"script",locations:true});
const isT=n=>n&&n.type==="CallExpression"&&n.callee.type==="Identifier"&&n.callee.name==="_t";

// Collect nodes to wrap: Cyrillic string literals and templates with Cyrillic text parts.
const END="/* end i18n runtime */";
function targets(ast,code){
  const out=[], skipped=[], from=code.includes(END)?code.indexOf(END):0;
  walk.fullAncestor(ast,(n,anc)=>{
    const p=anc[anc.length-2];
    if(n.start<from) return;
    // a declaration marked /* no-i18n */ keeps its strings (file formats shared with OBD1MON)
    if(anc.some(x=>x.type==="VariableDeclaration"&&/\/\* no-i18n \*\/\s*$/.test(code.slice(Math.max(0,x.start-20),x.start)))) return;
    if(n.type==="Literal"&&typeof n.value==="string"&&CY.test(n.value)){
      if(isT(p)&&p.arguments[0]===n) return;
      if(p&&p.type==="Property"&&p.key===n&&!p.computed){skipped.push(["object key",n]);return;}
      if(p&&p.type==="ExpressionStatement"&&p.directive){return;}
      out.push({kind:"lit",n});
    } else if(n.type==="TemplateLiteral"&&n.quasis.some(q=>CY.test(q.value.cooked))){
      if(isT(p)&&p.arguments[0]===n&&!n.expressions.length) return;
      if(p&&p.type==="TaggedTemplateExpression"){skipped.push(["tagged template",n]);return;}
      if(n.quasis.some(q=>/\{\d+\}/.test(q.value.cooked))){skipped.push(["{N} inside template text",n]);return;}
      out.push({kind:"tpl",n});
    }
  });
  out.sort((x,y)=>x.n.start-y.n.start);
  return {out,skipped};
}

function wrapCode(code){
  const ast=parse(code);
  const {out,skipped}=targets(ast,code);
  // Render [start,end) applying the outermost targets inside it, recursively.
  function render(start,end){
    let res="", pos=start;
    for(let i=0;i<out.length;i++){
      const t=out[i]; if(t.n.start<pos||t.n.end>end||t.n.start<start) continue;
      res+=code.slice(pos,t.n.start);
      if(t.kind==="lit") res+="_t("+code.slice(t.n.start,t.n.end)+")";
      else{
        const q=t.n.quasis, ex=t.n.expressions;
        // keep the template's own raw text, so line breaks stay readable: `…${a}…` → _t(`…{0}…`,a)
        let key="`"; q.forEach((x,k)=>{key+=x.value.raw; if(k<ex.length) key+="{"+k+"}";});
        res+="_t("+key+"`";
        for(const e of ex) res+=","+render(e.start,e.end);
        res+=")";
      }
      pos=t.n.end;
    }
    return res+code.slice(pos,end);
  }
  return {code:render(0,code.length),count:out.length,skipped};
}

const RUNTIME=`${MARK}
const LANGS={ru:"Русский",en:"English"};
const LANG=(()=>{ try{ const q=new URLSearchParams(location.search).get("lang"); if(q&&LANGS[q]) return q; const s=localStorage.getItem("p13-lang"); if(s&&LANGS[s]) return s; }catch(e){} return /^(ru|uk|be|kk)\\b/i.test(navigator.language||"")?"ru":"en"; })();
const I18N_DICT=LANG==="en"&&typeof I18N_EN==="object"?I18N_EN:null;
function _t(s,...a){
  let r=I18N_DICT&&Object.prototype.hasOwnProperty.call(I18N_DICT,s)&&I18N_DICT[s]?I18N_DICT[s]:s;
  if(r===s){ const c=s.indexOf("::"); if(c>0) r=s.slice(c+2); } // "context::text" separates equal Russian words
  return a.length?r.replace(/\\{(\\d+)\\}/g,(m,i)=>i<a.length?String(a[i]):m):r;
}
document.documentElement.lang=LANG;
// Static markup above this script: text nodes and a few attributes.
(function translateStatic(root){
  if(!I18N_DICT) return;
  const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  for(let n;(n=w.nextNode());){ const v=n.nodeValue, k=v.trim(); if(k&&/[А-Яа-яЁё]/.test(k)) n.nodeValue=v.replace(k,_t(k)); }
  for(const el of root.querySelectorAll("[placeholder],[title],[aria-label]"))
    for(const a of ["placeholder","title","aria-label"]){ const v=el.getAttribute(a); if(v&&/[А-Яа-яЁё]/.test(v)) el.setAttribute(a,_t(v)); }
  document.title=_t(document.title);
})(document.body);
// Switching language reloads the page; the open ROM, reference and undo history survive in sessionStorage.
const I18N_STASH="p13-lang-stash"; let langSwitching=false;
function setLang(l){
  if(!LANGS[l]||l===LANG) return;
  let saved=true;
  try{ localStorage.setItem("p13-lang",l); }catch(e){}
  try{
    if(typeof S==="object"&&S.cur){
      const b64=u=>{ if(!u) return null; let s=""; for(let i=0;i<u.length;i+=8192) s+=String.fromCharCode(...u.subarray(i,i+8192)); return btoa(s); };
      sessionStorage.setItem(I18N_STASH,JSON.stringify({orig:b64(S.orig),cur:b64(S.cur),ref:b64(S.ref),name:S.name,refName:S.refName||"",sel:S.sel,undo:S.undo,redo:S.redo}));
    }
  }catch(e){ saved=false; }
  // if the ROM could not be kept, the usual "unsaved changes" warning stays on
  langSwitching=saved;
  const u=new URL(location.href); u.searchParams.delete("lang"); location.replace(u.href);
}
function restoreLangStash(){
  let x; try{ x=JSON.parse(sessionStorage.getItem(I18N_STASH)||"null"); sessionStorage.removeItem(I18N_STASH); }catch(e){ return; }
  if(!x||!x.cur) return;
  const u8=s=>s?Uint8Array.from(atob(s),c=>c.charCodeAt(0)):null;
  S.orig=u8(x.orig); S.cur=u8(x.cur); S.ref=u8(x.ref); S.name=x.name; S.refName=x.refName; S.sel=x.sel||S.sel; S.undo=x.undo||[]; S.redo=x.redo||[];
  refresh();
}
(function langSelect(){
  const sel=document.getElementById("langSel"); if(!sel) return;
  for(const [k,v] of Object.entries(LANGS)){ const o=document.createElement("option"); o.value=k; o.textContent=v; sel.append(o); }
  sel.value=LANG; sel.onchange=()=>setLang(sel.value);
})();
${END}
`;

function cmdWrap(){
  let s=fs.readFileSync(HTML,"utf8");
  let {a,b,code}=mainScript(s);
  const fresh=!code.includes(MARK);
  const r=wrapCode(code);
  let out=r.code;
  if(fresh) out="\n"+RUNTIME+out.replace(/^\n/,"");
  s=s.slice(0,a)+out+s.slice(b);
  if(!s.includes('id="langSel"'))
    s=s.replace('<div class="actions">','<div class="actions">\n    <select class="btn" id="langSel" aria-label="Язык / Language" title="Язык / Language"></select>');
  if(fresh&&!s.includes("restoreLangStash();"))
    s=s.replace(/\n<\/script>\s*<\/body>/,"\nrestoreLangStash();\n</script>\n</body>");
  fs.writeFileSync(HTML,s);
  parse(mainScript(s).code);
  console.log(`wrapped ${r.count}`+(fresh?" + runtime":""));
  for(const [why,n] of r.skipped) console.log(`skipped (${why}) line ${n.loc.start.line}: ${(n.value??n.quasis[0].value.cooked).slice(0,60)}`);
}

function keysOf(s){
  const ast=parse(mainScript(s).code), keys=new Map();
  walk.full(ast,n=>{
    if(!isT(n)||!n.arguments[0]) return;
    const a=n.arguments[0];
    const k=a.type==="Literal"&&typeof a.value==="string"?a.value:a.type==="TemplateLiteral"&&!a.expressions.length?a.quasis[0].value.cooked:null;
    if(k!=null) keys.set(k,(keys.get(k)||0)+1);
  });
  // static markup outside the main script
  const head=s.slice(0,s.indexOf("<script>")).replace(/<style>[\s\S]*?<\/style>/,"").replace(/<script id="i18n-en">[\s\S]*?<\/script>/,"");
  for(const m of head.matchAll(/>([^<>]*[А-Яа-яЁё][^<>]*)</g)) keys.set(m[1].trim(),1);
  for(const m of head.matchAll(/(?:placeholder|title|aria-label)="([^"]*[А-Яа-яЁё][^"]*)"/g)) keys.set(m[1],1);
  return keys;
}
const readEn=()=>fs.existsSync(EN)?JSON.parse(fs.readFileSync(EN,"utf8")):{};
function cmdExtract(){
  const s=fs.readFileSync(HTML,"utf8"), keys=keysOf(s), old=readEn(), out={};
  for(const k of keys.keys()) out[k]=old[k]??"";
  fs.mkdirSync(path.dirname(EN),{recursive:true});
  fs.writeFileSync(EN,JSON.stringify(out,null,1)+"\n");
  const dropped=Object.keys(old).filter(k=>!keys.has(k));
  console.log(`keys ${keys.size}, translated ${Object.values(out).filter(Boolean).length}, dropped ${dropped.length}`);
}
function cmdBuild(){
  let s=fs.readFileSync(HTML,"utf8");
  const en=readEn(), keep={};
  for(const [k,v] of Object.entries(en)) if(v) keep[k]=v;
  // one key per line: a changed translation is a one-line diff
  const json=("{\n"+Object.entries(keep).map(([k,v])=>JSON.stringify(k)+":"+JSON.stringify(v)).join(",\n")+"\n}").replace(/<\/(script)/gi,"<\\/$1").replace(/<!--/g,"<\\!--").replace(/\u2028/g,"\\u2028").replace(/\u2029/g,"\\u2029");
  const block=`<script id="i18n-en">const I18N_EN=${json};</script>\n`;
  const re=/<script id="i18n-en">[\s\S]*?<\/script>\n/;
  s=re.test(s)?s.replace(re,()=>block):s.replace("<script>\n",()=>block+"<script>\n");
  fs.writeFileSync(HTML,s);
  console.log(`embedded ${Object.keys(keep).length} translations, ${(Buffer.byteLength(block)/1024).toFixed(0)} KB`);
}
const tags=x=>(x.match(/<\/?[a-zA-Z][^>]*>/g)||[]).map(t=>t.replace(/\s(title|aria-label|placeholder|alt)="[^"]*"/g,"").replace(/\s+/g," ")).sort().join("\n");
const ph=x=>(x.match(/\{\d+\}/g)||[]).sort().join(",");
function cmdCheck(){
  const s=fs.readFileSync(HTML,"utf8"), keys=keysOf(s), en=readEn();
  const errs=[];
  for(const k of keys.keys()){
    const v=en[k];
    if(!v){errs.push("no translation: "+k.slice(0,80));continue;}
    if(ph(k)!==ph(v)) errs.push(`placeholders differ: ${k.slice(0,60)} → ${v.slice(0,60)}`);
    if(tags(k)!==tags(v)) errs.push(`tags differ: ${k.slice(0,60)} → ${v.slice(0,60)}`);
    if(CY.test(v)) errs.push(`Cyrillic in translation: ${v.slice(0,80)}`);
  }
  const mc=mainScript(s).code, left=targets(parse(mc),mc);
  for(const t of left.out) errs.push(`not wrapped, line ${t.n.loc.start.line}`);
  const missing=errs.filter(e=>e.startsWith("no translation")).length;
  console.log(`keys ${keys.size}, missing ${missing}, other problems ${errs.length-missing}`);
  for(const e of errs.slice(0,process.env.ALL?1e9:40)) console.log("  "+e);
  process.exitCode=errs.length?1:0;
}
({wrap:cmdWrap,extract:cmdExtract,build:cmdBuild,check:cmdCheck}[process.argv[2]]||(()=>{console.log("commands: wrap extract build check");process.exitCode=2;}))();
