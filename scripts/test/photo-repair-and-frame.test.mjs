import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {verifyRealPhoto} from '../wiki/batch-media.mjs'
import {makeWikiStory,readWikiCatalog,rewriteWikiCatalog,validateWikiStory} from '../wiki/catalog.mjs'
import {partitionPagesBalanced,recoverStoryPhotos,repairCatalogPhotos} from '../repair_wiki_photos.mjs'
import {analyzeRgbaPixels} from '../lib/pixelDiagramDetector.mjs'
import {validateStoryContract} from '../lib/storyContract.mjs'

const sha256=t=>createHash('sha256').update(t).digest('hex')

const makeInfo=(title,width=1200,height=800,desc='Clear historical photograph of the landmark.')=>({
 title,
 imageinfo:[{
  width,height,mime:'image/jpeg',
  thumburl:`https://upload.wikimedia.org/wikipedia/commons/a/ab/${encodeURIComponent(title.replace(/^File:/,''))}`,
  descriptionurl:`https://commons.wikimedia.org/wiki/File:${encodeURIComponent(title.replace(/^File:/,''))}`,
  extmetadata:{
   LicenseShortName:{value:'CC BY-SA 4.0'},
   LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/4.0/'},
   Artist:{value:'Test Photographer'},
   ImageDescription:{value:desc},
   ObjectName:{value:title.replace(/^File:/,'')},
   Categories:{value:'Photographs'}
  }
 }]
})

function makeTestStory(pageId,photoCount,totalPages=5){
 const source={
  pageId,sourceRevisionId:9000+pageId,sourceTitle:`Bridge ${pageId}`,
  sourceUrl:`https://en.wikipedia.org/wiki/Bridge_${pageId}`,
  sourceRevisionUrl:`https://en.wikipedia.org/w/index.php?oldid=${9000+pageId}`,
  sourceRetrievedAt:'2026-12-01T00:00:00.000Z'
 }
 const aText='The old stone bridge crossed the wide river near the busy market. Workers built strong arches from local grey stone in the warm summer. People walked across the bridge every morning with food and tools.'
 const bText='Engineers designed this stone bridge to carry heavy wagons across the river. Local masons shaped granite blocks from nearby quarries. They also strengthened the central piers against winter floods. Merchants used the crossing every week to reach regional markets.'
 const cText='Nineteenth-century municipal records demonstrate how the multi-arch masonry bridge stabilized regional commerce across unpredictable seasonal currents. Hydraulic engineers anchored deep granite caissons beneath the central piers to preserve navigable channels. Consequently, regional merchants expanded overland distribution networks throughout the surrounding province.'
 const ev=[{id:'P1',hash:sha256(bText),excerpt:bText.slice(0,200),heading:'Lead'}]
 const photos=Array.from({length:photoCount},(_,i)=>verifyRealPhoto(
  {fileTitle:`File:Bridge_${pageId}_photo_${i}.jpg`,caption:`Historical view ${i+1} of Bridge ${pageId}`,sectionIndex:i},
  makeInfo(`File:Bridge_${pageId}_photo_${i}.jpg`),
  {sourceUrl:source.sourceUrl,sourceRevisionUrl:source.sourceRevisionUrl}
 ).photo)
 const mkPages=txt=>Array.from({length:totalPages},(_,i)=>({
  text:txt,
  evidenceIds:['P1'],
  ...(photos[i]?{image:photos[i].url,caption:photos[i].caption,imageProvenance:{
   ...photos[i].provenance,
   evidence:{sourcePageId:source.pageId,sourceRevisionId:source.sourceRevisionId,fileTitle:photos[i].fileTitle,articleCaption:photos[i].caption,articleSection:'Lead',pageIndex:i}
  }}:{})
 }))
 return makeWikiStory({
  source,topic:'History & Geography',
  draft:{
   variants:{
    'A1-A2':{headline:`How Bridge ${pageId} Helped Local Trade`,pages:mkPages(aText)},
    'B1-B2':{headline:`Engineering and History of Bridge ${pageId}`,pages:mkPages(bText)},
    'C1-C2':{headline:`Structural Evolution of Historic Bridge ${pageId}`,pages:mkPages(cText)}
   }
  },
  photos:photos.map((p,i)=>({pageIndex:i,...p})),
  evidence:ev
 })
}

test('verifyRealPhoto rejects extreme aspect ratios and white-background diagrams by default',()=>{
 assert.equal(verifyRealPhoto({fileTitle:'File:Tall_strip.jpg',caption:'Tall'},makeInfo('File:Tall_strip.jpg',640,1400)).ok,false)
 assert.equal(verifyRealPhoto({fileTitle:'File:Wide_banner.jpg',caption:'Wide'},makeInfo('File:Wide_banner.jpg',2400,800)).ok,false)
 const whiteBg=verifyRealPhoto({fileTitle:'File:Cutout.jpg',caption:'Object'},makeInfo('File:Cutout.jpg',1200,800,'Product isolated on white background.'))
 assert.equal(whiteBg.ok,false)
 assert.equal(whiteBg.reason,'blocked-graphic-description')
 assert.equal(verifyRealPhoto({fileTitle:'File:Portrait.jpg',caption:'Portrait'},makeInfo('File:Portrait.jpg',800,1000)).ok,true)
})

test('Tier 1 refills missing photos strictly from the exact same Wikipedia source',async()=>{
 const story=makeTestStory(101,3,5)
 const extra=[3,4].map(i=>`File:Bridge_101_extra_${i}.jpg`)
 const fetchSource=async()=>({
  pageId:101,sourceRevisionId:9101,sourceTitle:'Bridge 101',
  sourceUrl:story.sourceUrl,sourceRevisionUrl:story.sourceRevisionUrl,
  sections:[{sectionIndex:1,heading:'History',embeddedImages:extra.map((fileTitle,i)=>({fileTitle,caption:`Extra view ${i+1}`,position:i+5}))}]
 })
 const fetchImpl=async url=>{
  const u=String(url)
  if(u.includes('commons.wikimedia.org/w/api.php')){
   const titleMatch=extra.find(t=>u.includes(encodeURIComponent(t))||u.includes('Bridge_101_extra'))
   return {ok:true,status:200,json:async()=>({query:{pages:extra.map(t=>makeInfo(t))}})}
  }
  return {ok:true,status:200}
 }
 const res=await recoverStoryPhotos(story,{fetchSource,fetchImpl,verifyHttp:true})
 assert.equal(res.action,'refill',res.reason)
 assert.equal(res.refilled,2)
 assert.equal(res.pageCount,5)
 for(const lvl of ['A1-A2','B1-B2','C1-C2']){
  const imgs=res.story.levelVariants[lvl].pages.map(p=>p.image)
  assert.equal(imgs.length,5)
  assert.equal(new Set(imgs.filter(Boolean)).size,5)
 }
})

test('Tier 2 co-shrinks pages across A/B/C to match validPhotos.length (>=3) with balanced density',async()=>{
 const story=makeTestStory(202,3,5)
 const fetchSource=async()=>({pageId:202,sourceRevisionId:9202,sourceTitle:'Bridge 202',sourceUrl:story.sourceUrl,sourceRevisionUrl:story.sourceRevisionUrl,sections:[]})
 const fetchImpl=async()=>({ok:true,status:200})
 const res=await recoverStoryPhotos(story,{fetchSource,fetchImpl,verifyHttp:true})
 assert.equal(res.action,'shrink',res.reason)
 assert.equal(res.pageCount,3)
 assert.equal(res.story.photoCoShrunk,true)
 assert.equal(validateWikiStory(res.story).accepted,true)
 for(const lvl of ['A1-A2','B1-B2','C1-C2']){
  const pages=res.story.levelVariants[lvl].pages
  assert.equal(pages.length,3)
  assert.equal(new Set(pages.map(p=>p.image).filter(Boolean)).size,3)
 }
 const groups=partitionPagesBalanced([{text:'a '.repeat(40)},{text:'b '.repeat(40)},{text:'c '.repeat(40)},{text:'d '.repeat(40)},{text:'e '.repeat(40)}],3)
 assert.deepEqual(groups.map(g=>g.length),[1,2,2])
})

test('Tier 3 purges articles with <3 valid photos and rebuilds shards, manifest, and catalog-index',async()=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'saga-repair-'))
 try{
  const good=makeTestStory(301,5,5)
  const bad=makeTestStory(302,2,5)
  await rewriteWikiCatalog(tmp,[good,bad])
  const fetchSource=async({pageId})=>({pageId,sourceRevisionId:9000+pageId,sourceTitle:`Bridge ${pageId}`,sourceUrl:`https://en.wikipedia.org/wiki/Bridge_${pageId}`,sourceRevisionUrl:`https://en.wikipedia.org/w/index.php?oldid=${9000+pageId}`,sections:[]})
  const fetchImpl=async()=>({ok:true,status:200})
  const stats=await repairCatalogPhotos({root:tmp,apply:true,fetchSource,fetchImpl,verifyHttp:true})
  assert.equal(stats.total,2)
  assert.equal(stats.purged,1)
  assert.equal(stats.kept,1)
  const after=await readWikiCatalog(tmp)
  assert.equal(after.stories.length,1)
  assert.equal(after.stories[0].sourcePageId,301)
  assert.equal(after.manifest.total,1)
  assert.ok(after.manifest.catalogIndex.startsWith('catalog-index-'))
 }finally{
  await fs.rm(tmp,{recursive:true,force:true})
 }
})

test('src/ full-width photo frames use 16/10, 0px corners, object-cover, and portrait-safe 50% 25% focal positioning',async()=>{
 const [appCss,frameCss,appJsx,frameJsx]=await Promise.all([
  fs.readFile(path.resolve('src/App.css'),'utf8'),
  fs.readFile(path.resolve('src/styles/page-frame.css'),'utf8'),
  fs.readFile(path.resolve('src/App.jsx'),'utf8'),
  fs.readFile(path.resolve('src/components/PageFrame.jsx'),'utf8'),
 ])
 assert.match(appCss,/data-editorial-layout="lore-cards-v2"[\s\S]*\.lore-photo-tight-wrap[\s\S]*width:\s*100%;[\s\S]*aspect-ratio:\s*16\s*\/\s*10;[\s\S]*border-radius:\s*0;/)
 assert.match(appCss,/data-editorial-layout="lore-cards-v2"[\s\S]*object-fit:\s*cover;[\s\S]*object-position:\s*50%\s*50%;/)
 assert.match(appCss,/img\.hero-photo\[data-portrait="true"\]\s*\{\s*object-position:\s*50%\s*25%;\s*\}/)
 assert.match(frameCss,/\.saga-frame__media\s*>\s*img\.saga-photo[\s\S]*width:\s*100%;[\s\S]*aspect-ratio:\s*16\s*\/\s*10;[\s\S]*border-radius:\s*0;[\s\S]*object-fit:\s*cover;/)
 assert.match(frameCss,/img\.saga-photo\[data-portrait="true"\]\s*\{\s*object-position:\s*50%\s*25%;\s*\}/)
 assert.match(appJsx,/dataset\.portrait/)
 assert.match(frameJsx,/dataset\.portrait/)
})

test('pixelDiagramDetector rejects white-background diagrams and accepts rich photographic pixels',()=>{
 const w=40,h=40
 const whiteBg=new Uint8Array(w*h*4).fill(255)
 // Draw a small dark line in the center (classic diagram on white background)
 for(let x=10;x<30;x++){const i=(20*w+x)*4;whiteBg[i]=20;whiteBg[i+1]=20;whiteBg[i+2]=20}
 const diagRes=analyzeRgbaPixels(whiteBg,w,h)
 assert.equal(diagRes.ok,false)
 assert.match(diagRes.reason,/white-bg-diagram|low-entropy/)

 // High-entropy varied photographic gradient/noise
 const photo=new Uint8Array(w*h*4)
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const i=(y*w+x)*4
  photo[i]=(x*17+y*31)%210
  photo[i+1]=(x*29+y*13)%210
  photo[i+2]=(x*11+y*23)%210
  photo[i+3]=255
 }
 const photoRes=analyzeRgbaPixels(photo,w,h)
 assert.equal(photoRes.ok,true)
})

test('validateStoryContract enforces 1:1 photo per page and per-page word density across A/B/C',()=>{
 const valid=makeTestStory(401,5,5)
 assert.equal(validateStoryContract(valid,{requirePhotoPerPage:true}).ok,true)
 const missingPhoto=makeTestStory(402,4,5)
 const res1=validateStoryContract(missingPhoto,{requirePhotoPerPage:true})
 assert.equal(res1.ok,false)
 assert.ok(res1.errors.some(e=>e.includes('missing-photo')))
 const sparse=structuredClone(valid)
 sparse.levelVariants['A1-A2'].pages[0].text='Too short.'
 const res2=validateStoryContract(sparse,{requirePhotoPerPage:true})
 assert.equal(res2.ok,false)
 assert.ok(res2.errors.some(e=>e.includes('word-density')))
})
