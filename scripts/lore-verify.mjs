import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {verifyWikiRelease} from './build-reader-index.mjs'
import {readWikiCatalog} from './wiki/catalog.mjs'
import {evaluateAbsoluteCEFRGate} from './wiki/cefrProfiler.mjs'
import {CAPTION_MAX_CHARS,HEADLINE_MAX_CHARS} from './lib/storyContract.mjs'

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const KNOWN_FAILURES_PATH=path.join(ROOT,'data','cefr_known_failures.json')
const MAX_LEGACY_44CHAR_VIOLATIONS=43

try{
 const result=await verifyWikiRelease(undefined,{requirePhotoPerPage:true})
 const {stories}=await readWikiCatalog(ROOT)
 const baseline=fs.existsSync(KNOWN_FAILURES_PATH)
  ?JSON.parse(fs.readFileSync(KNOWN_FAILURES_PATH,'utf8'))
  :[]
 const baselinedKeys=new Set(
  (Array.isArray(baseline)?baseline:[]).map(x=>`${x.storyId}::${x.level}`)
 )
 const unbaselined=[]
 for(const story of stories){
  const gate=evaluateAbsoluteCEFRGate(story)
  for(const lvl of gate.failingLevels){
   const key=`${story.id}::${lvl}`
   if(!baselinedKeys.has(key)){
    unbaselined.push(`${story.sourceTitle} [${lvl}]: ${(gate.levelErrors[lvl]||[]).slice(0,2).join('; ')}`)
   }
  }
 }
 if(unbaselined.length){
  throw Error(`CEFR gate failed for ${unbaselined.length} unbaselined (story, level) pair(s):\n- ${unbaselined.join('\n- ')}`)
 }
 const titleCaptionViolations=[]
 for(const story of stories){
  const bad=[]
  for(const [lvl,v] of Object.entries(story.levelVariants||{})){
   const h=String(v?.headline||'').trim()
   if(h.length>HEADLINE_MAX_CHARS)bad.push(`${lvl}:headline(${h.length})`)
   ;(v?.pages||[]).forEach((p,idx)=>{
    const c=String(p?.caption||'').trim()
    if(c.length>CAPTION_MAX_CHARS)bad.push(`${lvl}:p${idx+1}:caption(${c.length})`)
   })
  }
  if(bad.length)titleCaptionViolations.push(`${story.id} (${bad.slice(0,3).join(', ')})`)
 }
 if(titleCaptionViolations.length>MAX_LEGACY_44CHAR_VIOLATIONS){
  throw Error(`44-char title/caption ratchet exceeded (${titleCaptionViolations.length} > ${MAX_LEGACY_44CHAR_VIOLATIONS}):\n- ${titleCaptionViolations.join('\n- ')}`)
 }
 if(titleCaptionViolations.length){
  console.warn(`WARN: ${titleCaptionViolations.length} legacy article(s) exceed ${HEADLINE_MAX_CHARS}-char headline/caption limit (ratchet <= ${MAX_LEGACY_44CHAR_VIOLATIONS}, scheduled for PR 2).`)
 }
 console.log(`SAGA WIKIPEDIA VERIFIED: ${result.total} stories, ready=${result.ready}, ${result.images||0} distinct images, cefr_known_failures=${baselinedKeys.size}`)
}catch(error){console.error(error);process.exitCode=1}
