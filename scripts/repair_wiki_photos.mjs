#!/usr/bin/env node
/**
 * 3-Tier Photo Recovery & Catalog Repair for SAGA Wiki articles:
 *   Tier 1: Refill missing photos strictly from the EXACT same Wikipedia source article.
 *   Tier 2: Co-shrink pages across A1-A2, B1-B2, C1-C2 down to validPhotos.length (>= 3) with balanced word density.
 *   Tier 3: Purge articles with < 3 valid real photos or failing CEFR/density/validation, and rebuild catalog.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {
 collectVerifiedArticlePhotos,
 fetchCommonsImageInfo,
 filterPhotosWithVision,
 formatCompleteCaption,
 searchCommonsRelevantPhotos,
 searchOpenverseRelevantPhotos,
 verifyRealPhoto,
} from './wiki/batch-media.mjs'
import {WIKI_TOPICS} from './wiki/discovery.mjs'
import {readWikiCatalog,rewriteWikiCatalog,validateWikiStory} from './wiki/catalog.mjs'
import {evaluateArticleCEFR} from './wiki/cefrProfiler.mjs'
import {fetchWikipediaRevision} from './wiki/source.mjs'
import {
 CONTRACT_LEVELS,
 CONTRACT_MIN_PAGES,
 CONTRACT_PAGE_WORD_BOUNDS,
 CONTRACT_PHOTO_BOUNDS,
 validateStoryContract,
} from './lib/storyContract.mjs'
import {createBrowserPixelDecoder,inspectImageUrlPixels} from './lib/pixelDiagramDetector.mjs'

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const DEFAULT_QUEUE_FILE=path.join(ROOT,'data','wiki_queue.json')
const LEVELS=CONTRACT_LEVELS
export const MIN_VALID_PHOTO_PAGES=CONTRACT_MIN_PAGES
export const DEFAULT_MIN_ASPECT=CONTRACT_PHOTO_BOUNDS.minAspect
export const DEFAULT_MAX_ASPECT=CONTRACT_PHOTO_BOUNDS.maxAspect

const wordsOf=text=>String(text||'').trim().split(/\s+/).filter(Boolean).length

async function isHttp200(url,{fetchImpl=fetch,timeoutMs=6000}={}){
 if(!url||typeof fetchImpl!=='function')return false
 try{
  const res=await fetchImpl(url,{method:'HEAD',signal:AbortSignal.timeout(timeoutMs)})
  if(res?.status===200)return true
  if(res?.status===405||res?.status===403){
   const getRes=await fetchImpl(url,{method:'GET',headers:{Range:'bytes=0-0'},signal:AbortSignal.timeout(timeoutMs)})
   return getRes?.status===200||getRes?.status===206
  }
  return false
 }catch{
  return false
 }
}

/** Partition `pages` (length n >= k) into k contiguous non-empty groups with balanced word counts. */
export function partitionPagesBalanced(pages,k){
 const n=pages.length
 if(k<=0||n<k)return null
 if(n===k)return pages.map(p=>[p])
 const counts=pages.map(p=>wordsOf(p?.text))
 const prefix=[0]
 for(const c of counts)prefix.push(prefix[prefix.length-1]+c)
 const target=prefix[n]/k
 const dp=Array.from({length:k+1},()=>Array(n+1).fill(Infinity))
 const prev=Array.from({length:k+1},()=>Array(n+1).fill(-1))
 dp[0][0]=0
 for(let g=1;g<=k;g++){
  for(let i=g;i<=n-(k-g);i++){
   for(let j=g-1;j<i;j++){
    const w=prefix[i]-prefix[j]
    const cost=dp[g-1][j]+(w-target)**2
    if(cost<dp[g][i]){dp[g][i]=cost;prev[g][i]=j}
   }
  }
 }
 const groups=[]
 let idx=n
 for(let g=k;g>=1;g--){
  const start=prev[g][idx]
  groups.unshift(pages.slice(start,idx))
  idx=start
 }
 return groups
}

function mergePageGroup(group,photo,pageIndex,story){
 const text=group.map(p=>String(p?.text||'').trim()).filter(Boolean).join('\n\n')
 const evidenceIds=[...new Set(group.flatMap(p=>Array.isArray(p?.evidenceIds)?p.evidenceIds:[]))]
 const glossaryRows=group.flatMap(p=>Array.isArray(p?.glossary)?p.glossary:[])
 const seenTerm=new Set()
 const glossary=glossaryRows.filter(item=>{
  const key=String(item?.term||item?.word||'').toLowerCase()
  if(!key||seenTerm.has(key))return false
  seenTerm.add(key)
  return true
 })
 const originType=photo.originType||photo.provenance?.originType||'wikipedia-embedded'
 const provenance={
  ...photo.provenance,
  originType,
  sourceImageUrl:story.sourceUrl,
  sourceRevisionUrl:story.sourceRevisionUrl,
  evidence:{
   ...(photo.provenance?.evidence||{}),
   sourcePageId:story.sourcePageId,
   sourceRevisionId:story.sourceRevisionId,
   fileTitle:photo.fileTitle,
   articleCaption:photo.wikiCaption||photo.caption,
   articleSection:photo.sectionHeading||photo.section||photo.provenance?.evidence?.articleSection||(originType==='wikimedia-commons'?'Commons':'Lead'),
   pageIndex,
  },
 }
 return {
  text,
  evidenceIds,
  ...(glossary.length?{glossary}:{}),
  image:photo.url,
  caption:formatCompleteCaption(photo.caption||photo.wikiCaption,photo),
  imageProvenance:provenance,
 }
}

function attachPhotosToLevels(story,photos,shrink=false){
 const updated=structuredClone(story)
 const k=photos.length
 for(const level of LEVELS){
  const pages=updated.levelVariants?.[level]?.pages||[]
  const groups=shrink?partitionPagesBalanced(pages,k):pages.slice(0,k).map(p=>[p])
  if(!groups||groups.length!==k)return null
  updated.levelVariants[level].pages=groups.map((group,idx)=>mergePageGroup(group,photos[idx],idx,updated))
 }
 updated.pages=structuredClone(updated.levelVariants['B1-B2'].pages)
 if(shrink)updated.photoCoShrunk=true
 return updated
}

async function extractValidPhotos(story,{
 usedImages=new Set(),
 fetchImpl=fetch,
 infoMap=null,
 verifyHttp=true,
 pixelCheck=false,
 browserDecoder=null,
 minAspect=DEFAULT_MIN_ASPECT,
 maxAspect=DEFAULT_MAX_ASPECT,
}={}){
 const pages=story?.levelVariants?.['B1-B2']?.pages||story?.pages||[]
 const seen=new Set()
 const valid=[]
 const missingTitles=[]
 const candidates=[]
 for(const page of pages){
  const originType=page?.imageProvenance?.originType
  if(!page?.image||!['wikipedia-embedded','wikimedia-commons'].includes(originType))continue
  const fileTitle=String(page.imageProvenance?.evidence?.fileTitle||'').trim()
  if(!fileTitle||seen.has(fileTitle.toLowerCase())||usedImages.has(page.image))continue
  seen.add(fileTitle.toLowerCase())
  candidates.push({page,fileTitle,originType})
  if(!infoMap)missingTitles.push(fileTitle)
 }
 const resolvedInfo=infoMap||(missingTitles.length&&typeof fetchImpl==='function'
  ?await fetchCommonsImageInfo(missingTitles,{fetchImpl}).catch(()=>new Map())
  :new Map())
 for(const {page,fileTitle,originType} of candidates){
  const info=resolvedInfo?.get?.(fileTitle)
  if(info){
   const check=verifyRealPhoto({fileTitle,caption:page.caption,wikiCaption:page.imageProvenance?.evidence?.articleCaption},info,{
    sourceUrl:story.sourceUrl,sourceRevisionUrl:story.sourceRevisionUrl,originType,minAspect,maxAspect,
   })
   if(!check.ok)continue
   if(pixelCheck){
    const px=await inspectImageUrlPixels(check.photo.url,{fetchImpl,browserDecoder})
    if(!px.ok)continue
   }else if(verifyHttp&&!(await isHttp200(check.photo.url,{fetchImpl}))){
    continue
   }
   valid.push(check.photo)
  }else if(verifyHttp||pixelCheck){
   if(pixelCheck){
    const px=await inspectImageUrlPixels(page.image,{fetchImpl,browserDecoder})
    if(!px.ok)continue
   }else if(!(await isHttp200(page.image,{fetchImpl}))){
    continue
   }
   valid.push({
    url:page.image,fileTitle,caption:page.caption,wikiCaption:page.imageProvenance?.evidence?.articleCaption||page.caption,
    section:page.imageProvenance?.evidence?.articleSection||'Lead',originType,provenance:page.imageProvenance,
   })
  }
 }
 return valid
}

export async function recoverStoryPhotos(story,{
 usedImages=new Set(),
 fetchSource=fetchWikipediaRevision,
 fetchImpl=fetch,
 infoMap=null,
 callVision=null,
 verifyHttp=true,
 pixelCheck=false,
 browserDecoder=null,
 allowExternalFallback=false,
 minPages=MIN_VALID_PHOTO_PAGES,
 minAspect=DEFAULT_MIN_ASPECT,
 maxAspect=DEFAULT_MAX_ASPECT,
}={}){
 const targetPages=(story?.levelVariants?.['B1-B2']?.pages||story?.pages||[]).length
 const valid=await extractValidPhotos(story,{usedImages,fetchImpl,infoMap,verifyHttp,pixelCheck,browserDecoder,minAspect,maxAspect})
 const seenUrls=new Set(valid.map(p=>p.url))
 const seenTitles=new Set(valid.map(p=>p.fileTitle.toLowerCase()))
 let refilled=0
 let externalRefilled=0

 const tryAddPool=async(pool,sourceObj,isExternal=false)=>{
  let candidates=pool.filter(p=>!seenUrls.has(p.url)&&!seenTitles.has(p.fileTitle.toLowerCase()))
  if(candidates.length&&typeof callVision==='function'){
   const vis=await filterPhotosWithVision(candidates,{source:sourceObj,topic:story.category,callVision,fetchImpl})
   candidates=vis.photos
  }
  for(const photo of candidates){
   if(valid.length>=targetPages)break
   if(pixelCheck){
    const px=await inspectImageUrlPixels(photo.url,{fetchImpl,browserDecoder})
    if(!px.ok)continue
   }else if(verifyHttp&&!(await isHttp200(photo.url,{fetchImpl}))){
    continue
   }
   valid.push(photo);seenUrls.add(photo.url);seenTitles.add(photo.fileTitle.toLowerCase())
   refilled++
   if(isExternal)externalRefilled++
  }
 }

 // Tier 1: Refill strictly from the exact same Wikipedia source article
 let source=null
 if(valid.length<targetPages&&typeof fetchSource==='function'){
  source=await fetchSource({pageId:story.sourcePageId,title:story.sourceTitle,revisionId:story.sourceRevisionId}).catch(()=>null)
  if(source){
   const collected=await collectVerifiedArticlePhotos(source,{usedImages,fetchImpl,minAspect,maxAspect})
   await tryAddPool(collected.photos,source,false)
  }
 }

 // Tier 1b: User-approved free external real photography fallback (Wikimedia Commons + Openverse)
 if(allowExternalFallback&&valid.length<targetPages){
  const extSource=source||{
   sourceTitle:story.sourceTitle,
   sourceUrl:story.sourceUrl,
   sourceRevisionUrl:story.sourceRevisionUrl,
   leadText:story.pages?.[0]?.text||'',
   paragraphs:(story.pages||[]).map(p=>p.text),
   sections:[],
  }
  const ext=await searchCommonsRelevantPhotos(extSource,{
   existingPhotos:valid,usedImages,fetchImpl,targetCount:targetPages,minAspect,maxAspect,
  }).catch(()=>({photos:[]}))
  if(ext.photos.length)await tryAddPool(ext.photos,extSource,true)
  if(valid.length<targetPages){
   const ov=await searchOpenverseRelevantPhotos(extSource,{
    existingPhotos:valid,usedImages,fetchImpl,targetCount:targetPages,minAspect,maxAspect,
   }).catch(()=>({photos:[]}))
   if(ov.photos.length)await tryAddPool(ov.photos,extSource,true)
  }
 }

 // Tier 3 early exit: fewer than minimum valid real photos (3)
 if(valid.length<minPages){
  return {action:'purge',reason:`insufficient-valid-photos:${valid.length}<${minPages}`,validCount:valid.length,refilled,externalRefilled}
 }

 const needsShrink=valid.length<targetPages
 const updated=attachPhotosToLevels(story,valid.slice(0,needsShrink?valid.length:targetPages),needsShrink)
 if(!updated)return {action:'purge',reason:'reflow-failed',validCount:valid.length,refilled,externalRefilled}

 // Verify unified contract (1:1 photo per page, per-page word density 35..200 across A/B/C), catalog, and CEFR
 const contract=validateStoryContract(updated,{requirePhotoPerPage:true})
 if(!contract.ok)return {action:'purge',reason:`contract-failed:${contract.errors.slice(0,3).join(',')}`,validCount:valid.length,refilled,externalRefilled}
 const gate=validateWikiStory(updated)
 if(!gate.accepted)return {action:'purge',reason:`validation-failed:${gate.errors.join(',')}`,validCount:valid.length,refilled,externalRefilled}
 const cefr=evaluateArticleCEFR(updated.levelVariants,{sourceTitle:updated.sourceTitle})
 if(!cefr.ok)return {action:'purge',reason:`cefr-failed:${(cefr.errors||[]).slice(0,2).join(';')}`,validCount:valid.length,refilled,externalRefilled}

 for(const pg of updated.pages)if(pg.image)usedImages.add(pg.image)
 return {
  action:needsShrink?'shrink':(refilled>0?'refill':'keep'),
  story:updated,
  validCount:valid.length,
  refilled,
  externalRefilled,
  pageCount:updated.pages.length,
 }
}

async function requeueStoriesFront(queueFile,purgedStories,now=new Date()){
 if(!purgedStories.length)return 0
 let queue
 try{queue=JSON.parse(await fs.readFile(queueFile,'utf8'))}catch{return 0}
 const items=Array.isArray(queue?.items)?queue.items:[]
 const byId=new Map()
 for(const s of purgedStories){
  if(s?.sourcePageId)byId.set(s.sourcePageId,s)
 }
 const seen=new Set()
 const front=[]
 for(const s of purgedStories){
  if(!s?.sourceTitle||seen.has(s.sourceTitle.toLowerCase()))continue
  seen.add(s.sourceTitle.toLowerCase())
  const existing=items.find(it=>it.pageId===s.sourcePageId||String(it.title||'').toLowerCase()===s.sourceTitle.toLowerCase())
  front.push({
   ...(existing||{}),
   title:s.sourceTitle,
   topic:s.category||existing?.topic||'History & Geography',
   pageId:s.sourcePageId,
   status:'pending',
   priority:0,
   requeuedAt:now.toISOString(),
  })
 }
 const rest=items.filter(it=>!byId.has(it.pageId)&&!seen.has(String(it.title||'').toLowerCase()))
 const all=[...front,...rest]
 const counts={pending:0,published:0,skipped_no_image:0,skipped_no_lead_image:0,skipped_quality:0}
 const byTopic=Object.fromEntries(WIKI_TOPICS.map(t=>[t,{pending:0,published:0,skipped_no_image:0,skipped_no_lead_image:0,skipped_quality:0,total:0}]))
 for(const it of all){
  const st=it.status||'pending'
  counts[st]=(counts[st]||0)+1
  if(byTopic[it.topic]){byTopic[it.topic][st]=(byTopic[it.topic][st]||0)+1;byTopic[it.topic].total++}
 }
 await fs.writeFile(queueFile,JSON.stringify({...queue,updatedAt:now.toISOString(),total:all.length,counts,byTopic,items:all},null,2)+'\n')
 return front.length
}

export async function repairCatalogPhotos({
 root=ROOT,
 apply=false,
 requeue=false,
 queueFile=DEFAULT_QUEUE_FILE,
 fetchSource=fetchWikipediaRevision,
 fetchImpl=fetch,
 callVision=null,
 verifyHttp=true,
 pixelCheck=false,
 allowExternalFallback=false,
}={}){
 const catalog=await readWikiCatalog(root)
 const usedImages=new Set()
 const kept=[]
 const purgedStories=[]
 const stats={total:(catalog.stories||[]).length,kept:0,refilled:0,externalRefilled:0,shrunk:0,purged:0,requeued:0,purgedIds:[]}
 const browserDecoder=pixelCheck?await createBrowserPixelDecoder().catch(()=>null):null
 try{
  const stories=catalog.stories||[]
  for(let i=0;i<stories.length;i++){
   const story=stories[i]
   const res=await recoverStoryPhotos(story,{
    usedImages,fetchSource,fetchImpl,callVision,verifyHttp,pixelCheck,browserDecoder,allowExternalFallback,
   })
   if(res.action==='purge'){
    stats.purged++
    purgedStories.push(story)
    stats.purgedIds.push({id:story.sourcePageId,title:story.title,reason:res.reason})
   }else{
    kept.push(res.story)
    if(res.externalRefilled>0)stats.externalRefilled++
    if(res.action==='refill')stats.refilled++
    else if(res.action==='shrink')stats.shrunk++
    else stats.kept++
   }
   if((i+1)%10===0||i+1===stories.length){
    console.error(`[repair] ${i+1}/${stories.length} kept=${stats.kept} refill=${stats.refilled} ext=${stats.externalRefilled} shrink=${stats.shrunk} purge=${stats.purged}`)
   }
  }
  if(apply){
   await rewriteWikiCatalog(root,kept)
   if(requeue&&purgedStories.length)stats.requeued=await requeueStoriesFront(queueFile,purgedStories)
  }
  return stats
 }finally{
  if(browserDecoder)await browserDecoder.close().catch(()=>{})
 }
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const apply=process.argv.includes('--apply')
 const requeue=process.argv.includes('--requeue')
 const pixelCheck=process.argv.includes('--pixel-check')
 const allowExternalFallback=process.argv.includes('--external-fallback')
 repairCatalogPhotos({apply,requeue,pixelCheck,allowExternalFallback})
  .then(stats=>console.log(JSON.stringify({apply,requeue,pixelCheck,allowExternalFallback,...stats},null,2)))
  .catch(err=>{console.error(err);process.exitCode=1})
}
