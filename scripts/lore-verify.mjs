import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {verifyWikiRelease} from './build-reader-index.mjs'
import {readWikiCatalog} from './wiki/catalog.mjs'
import {evaluateAbsoluteCEFRGate} from './wiki/cefrProfiler.mjs'

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const KNOWN_FAILURES_PATH=path.join(ROOT,'data','cefr_known_failures.json')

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
 console.log(`SAGA WIKIPEDIA VERIFIED: ${result.total} stories, ready=${result.ready}, ${result.images||0} distinct images, cefr_known_failures=${baselinedKeys.size}`)
}catch(error){console.error(error);process.exitCode=1}
