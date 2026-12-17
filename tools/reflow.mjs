// Line breaks for readable diffs: a one-character change must not replace a block of a thousand characters.
// Run: NODE_PATH=/usr/share/nodejs node tools/reflow.mjs [--check] [file]
//   Works on the main <script> of index.html and changes white space only:
//   - a block written on one line longer than LIMIT is opened: one statement per line;
//   - statements that share such a line are put on lines of their own;
//   - the CATALOG array gets one table per line, and a long table gets its long fields (texts) on lines of their own.
//   In <style> a line longer than LIMIT that holds several rules gets one rule per line.
//   Strings and templates are never touched. The syntax tree before and after is compared; --check only reports.
// The translations (<script id="i18n-en">) are written one key per line by tools/i18n.mjs build.
import fs from "node:fs";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
const require=createRequire(import.meta.url);
const req=n=>{try{return require(n);}catch(e){return require("/usr/share/nodejs/"+n);}};
const acorn=req("acorn"), walk=req("acorn-walk");

const LIMIT=120, WIDE=40;
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const args=process.argv.slice(2), check=args.includes("--check");
const HTML=args.find(a=>!a.startsWith("--"))||path.join(ROOT,"index.html");

const parse=code=>acorn.parse(code,{ecmaVersion:2023,sourceType:"script",locations:true});
// the tree without positions
const shape=code=>JSON.stringify(parse(code),(k,v)=>k==="start"||k==="end"||k==="loc"?undefined:v);

function pass(code){
  const ast=parse(code), lines=code.split("\n"), edits=[];
  const long=n=>lines[n-1].length>LIMIT, indent=n=>/^[ \t]*/.exec(lines[n-1])[0];
  const gap=(a,b,after)=>{ const g=code.slice(a,b).trim(); return (g?" "+g:"")+"\n"+after; };
  const add=(a,b,text)=>edits.push({a,b,text});
  walk.full(ast,n=>{
    // one table per line
    if(n.type==="VariableDeclarator"&&n.id.name==="CATALOG"){
      let arr=n.init; while(arr&&arr.type!=="ArrayExpression") arr=arr.callee?.object;
      if(arr&&arr.elements.length>1&&arr.loc.start.line===arr.loc.end.line){
        const e=arr.elements;
        add(arr.start+1,e[0].start,"\n");
        for(let i=1;i<e.length;i++) add(e[i-1].end,e[i].start,",\n");
        add(e.at(-1).end,arr.end-1,"\n");
      }
      else if(arr) for(const o of arr.elements){
        if(o.type!=="ObjectExpression") continue;
        let any=false; for(let l=o.loc.start.line;l<=o.loc.end.line;l++) any=any||long(l);
        if(!any) continue;
        const p=o.properties, wide=x=>x.end-x.start>WIDE;
        for(let i=1;i<p.length;i++)
          if(p[i-1].loc.end.line===p[i].loc.start.line&&(wide(p[i])||wide(p[i-1]))) add(p[i-1].end,p[i].start,",\n  ");
      }
      return;
    }
    const list=n.type==="Program"||n.type==="BlockStatement"?n.body:n.type==="SwitchCase"?n.consequent:null;
    if(!list||!list.length) return;
    const first=n.loc.start.line;
    if(n.type==="BlockStatement"&&first===n.loc.end.line){
      if(!long(first)) return;
      const I=indent(first), J=I+"  ";
      add(n.start+1,list[0].start,gap(n.start+1,list[0].start,J).replace(/^ /,"")||"\n"+J);
      for(let i=1;i<list.length;i++) add(list[i-1].end,list[i].start,gap(list[i-1].end,list[i].start,J));
      add(list.at(-1).end,n.end-1,gap(list.at(-1).end,n.end-1,I));
      return;
    }
    // statements sharing a long line in a list that already spans lines
    for(let i=1;i<list.length;i++){
      const l=list[i].loc.start.line;
      if(list[i-1].loc.end.line===l&&long(l)){
        const J=indent(l)+(n.type==="SwitchCase"&&n.loc.start.line===l?"  ":"");
        add(list[i-1].end,list[i].start,gap(list[i-1].end,list[i].start,J));
      }
    }
  });
  // outer edits first; an edit inside the span of a kept block waits for the next pass
  edits.sort((x,y)=>x.a-y.a||y.b-x.b);
  let out="", pos=0, used=0;
  for(const e of edits){
    if(e.a<pos) continue;
    out+=code.slice(pos,e.a)+e.text; pos=e.b; used++;
  }
  return {code:out+code.slice(pos),used};
}

// one CSS rule per line on long lines; strings, comments and brackets are stepped over
function css(text){
  let out="", line=0, q="", depth=0, n=0;
  const longLine=p=>{ const e=text.indexOf("\n",p); return (e<0?text.length:e)-(text.lastIndexOf("\n",p-1)+1)>LIMIT; };
  for(let p=0;p<text.length;p++){
    const c=text[p]; out+=c;
    if(q){ if(c==="\\"){ out+=text[++p]??""; } else if(c===q) q=""; continue; }
    if(c==="/"&&text[p+1]==="*"){ const e=text.indexOf("*/",p+2); out+=text.slice(p+1,e+2); p=e+1; continue; }
    if(c==='"'||c==="'"){ q=c; continue; }
    if(c==="("||c==="[") depth++; else if(c===")"||c==="]") depth--;
    else if(c==="}"&&!depth&&!/[\n}]/.test(text[p+1]??"\n")&&longLine(p)){
      let k=p+1; while(text[k]===" ") k++;
      if(text[k]==="\n") continue;
      out+="\n"; p=k-1; n++;
    }
  }
  if(out.replace(/\s+/g,"")!==text.replace(/\s+/g,"")) throw new Error("the style sheet changed: nothing written");
  return {text:out,n};
}

let html=fs.readFileSync(HTML,"utf8"), rules=0;
{ const s=html.indexOf("<style>")+7, e=html.indexOf("</style>",s);
  if(s>=7&&e>s){ const r=css(html.slice(s,e)); rules=r.n; if(rules) html=html.slice(0,s)+r.text+html.slice(e); } }
const i=html.indexOf("<script>"); if(i<0) throw new Error("main <script> not found");
const a=i+"<script>".length, b=html.indexOf("</script>",a), before=html.slice(a,b);
let code=before, total=0;
for(let n=0;n<40;n++){ const r=pass(code); if(!r.used) break; code=r.code; total+=r.used; }
if(shape(code)!==shape(before)) throw new Error("the syntax tree changed: nothing written");
const count=s=>s.split("\n").filter(l=>l.length>LIMIT).length;
console.log(`${total} breaks, ${rules} in the style sheet; lines over ${LIMIT}: ${count(before)} → ${count(code)}; lines: ${before.split("\n").length} → ${code.split("\n").length}`);
if(check){ if(total||rules) process.exitCode=1; }
else if(total||rules) fs.writeFileSync(HTML,html.slice(0,a)+code+html.slice(b));
