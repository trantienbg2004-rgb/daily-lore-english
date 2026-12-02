import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {CURATED_TOPICS,TOPIC_CATEGORIES,scheduledTopics} from '../lore/topics.mjs'
import {paragraphsFromExtract,selectNarrative,makeStory,editorialGate,wordCount} from '../lore/editorial.mjs'
import {approvedCommonsImage,collectWikipediaTopic} from '../lore/wiki.mjs'
import {publishLibrary,readExisting,collectLore} from '../lore-collect.mjs'
import {readableStory,fetchManifest,scanFeed} from '../../src/lib/feedQueue.js'
import {PUBLISHED_POOLS,eligibleManifest,refreshCatalog} from '../../src/lib/continuousReader.js'
const sentence='Across many centuries, historians examined how ordinary people shaped the history of their communities through trade, invention, education, and cultural exchange.'
const paragraph=Array(5).fill(sentence).join(' ')
const extract=Array.from({length:10},(_,i)=>paragraph+' Scholars recorded the unique events of chapter '+(i+1)+', describing the lives of communities and institutions.').join('\n\n')
const goodImage={title:'File:Silk_Road_trade.jpg',imageinfo:[{width:1100,height:730,url:'https://upload.wikimedia.org/wikipedia/commons/a/ab/Silk_Road_trade.jpg',thumburl:'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Silk_Road_trade.jpg/900px-Silk_Road_trade.jpg',descriptionurl:'https://commons.wikimedia.org/wiki/File:Silk_Road_trade.jpg',extmetadata:{LicenseShortName:{value:'CC BY-SA 4.0'},LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/4.0/'},Artist:{value:'<a>Historical Photographer</a>'}}}]}
const page={pageid:123,title:'Silk Road',fullurl:'https://en.wikipedia.org/wiki/Silk_Road',revisions:[{revid:5}]}
const topic={title:'Silk Road',category:'History'}
const make=()=>makeStory({page,topic,paragraphs:selectNarrative(extract),images:[approvedCommonsImage(goodImage)],now:new Date('2026-10-14')})
test('Eight intentionally curated knowledge topics, not random pages',()=>{
 assert.equal(TOPIC_CATEGORIES.length,8)
 assert.ok(CURATED_TOPICS.length>=220)
 assert.equal(scheduledTopics({count:25}).length,25)
 assert.ok(CURATED_TOPICS.some(t=>t.title==='Silk Road'))
})
test('Article is real excerpt, no fabricated text, no nav/short summaries',()=>{
 assert.equal(paragraphsFromExtract('References\n\nSee also\n\nShort note.').length,0)
 const selected=selectNarrative(extract)
 assert.ok(selected.length>2)
 assert.ok(wordCount(selected.join(' '))>=400)
 assert.equal(selected.join(' ').includes('historians examined'),true)
 assert.equal(selectNarrative('This is a short definition.' ).length,0)
 assert.equal(paragraphsFromExtract(paragraph+'\n\n'+paragraph).length,1)
})
test('Only Wikimedia media embedded in page and explicitly reusable are eligible',()=>{
 assert.ok(approvedCommonsImage(goodImage))
 assert.equal(approvedCommonsImage({...goodImage,title:'File:Flag_of_Example.png'}),null)
 assert.equal(approvedCommonsImage({...goodImage,imageinfo:[{...goodImage.imageinfo[0],extmetadata:{LicenseShortName:{value:'CC BY-NC 4.0'}}}]}),null)
 assert.equal(approvedCommonsImage({...goodImage,imageinfo:[{...goodImage.imageinfo[0],descriptionurl:'https://evil.example/file'}]}),null)
})
test('Curated real Wikipedia story passes hard gates and read-queue checks',()=>{
 const story=make(),audit=editorialGate(story)
 assert.equal(audit.accepted,true,JSON.stringify(audit))
 assert.equal(readableStory(story),true)
 assert.ok(story.pages[0].imageProvenance.sourceImageUrl)
 assert.equal(story.license.includes('CC BY-SA'),true)
 assert.equal(story.pages.some(p=>p.text.includes('sources & credits')),false)
 assert.ok(story.pages.length>=3)
})
test('No semantic score is deceptively presented as an AI-fact-check',()=>{
 const audit=editorialGate(make());assert.equal(audit.needsHumanEditorialReview,true)
 const weak={...make(),pages:[{text:'Short',image:''}]}
 assert.equal(editorialGate(weak).accepted,false)
})
test('API lookup, redirect and Commons legal metadata are required',async()=>{
 const mock=async url=>({ok:true,json:async()=>String(url).includes('commons.wikimedia.org')
  ?{query:{pages:[goodImage]}}:{query:{pages:[{...page,ns:0,extract,images:[{title:goodImage.title}],pageimage:'Silk_Road_trade.jpg'}]}}})
 const result=await collectWikipediaTopic(topic,{fetchImpl:mock,now:new Date('2026-10-14')})
 assert.equal(result.audit.accepted,true,JSON.stringify(result))
 assert.equal(result.story.pages[0].imageProvenance.license,'CC BY-SA 4.0')
})
test('Missing rights never published',async()=>{
 const mock=async url=>({ok:true,json:async()=>String(url).includes('commons.wikimedia.org')?{query:{pages:[]}}:{query:{pages:[{...page,ns:0,extract,images:[{title:goodImage.title}]}]}}})
 const result=await collectWikipediaTopic(topic,{fetchImpl:mock})
 assert.equal(result.reason,'no-reusable-embedded-images')
})
test('Atomic publisher blocks underfilled releases, preserves good data, idempotent',async()=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'daily-lore-test-'))
 try{
  const story=make()
  const blocked=await publishLibrary({base,stories:[story],minStories:15})
  assert.equal(blocked.published,false)
  const accepted=await publishLibrary({base,stories:[story],minStories:1,now:new Date('2026-10-14')})
  assert.equal(accepted.published,true)
  assert.deepEqual(await readExisting(base),[story])
  const repeat=await publishLibrary({base,stories:[story],minStories:1,now:new Date('2026-10-15')})
  assert.equal(repeat.unchanged,true)
  const bad=await publishLibrary({base,stories:[{...story,pages:[{text:'hi',image:''}]}],minStories:1})
  assert.equal(bad.published,false)
  assert.deepEqual(await readExisting(base),[story])
 }finally{await fs.rm(base,{recursive:true,force:true})}
})
test('Library appears only in curated pool; old news pools not loaded',async()=>{
 assert.deepEqual(PUBLISHED_POOLS,['wiki-reader'])
 const m={feedType:'lore',ready:true,editorialVersion:1,count:1,total:22,withVerifiedPhoto:20,sourcePhotosOnly:true}
 assert.equal(eligibleManifest(m,'lore-reader'),false)
 assert.equal(eligibleManifest({...m,feedType:'news'},'lore-reader'),false)
 const catalog=await refreshCatalog({fetchImpl:()=>{},baseUrl:'/',fetchManifestImpl:async()=>m})
 assert.equal(catalog.hasAvailable,false)
 assert.deepEqual(catalog.pools,[])
})
test('Reader text is intact and vocabulary UI remains in app',async()=>{
 const app=await fs.readFile(new URL('../../src/App.jsx',import.meta.url),'utf8')
 assert.match(app,/DAILY LORE/)
 assert.match(app,/Saved words/)
 assert.match(app,/Daily review/)
 assert.doesNotMatch(app,/caption\.className/)
 assert.match(app,/initializeSeenHistory/)
})
test('Saved words list displays borderless tonal context cards directly without filter chrome',async()=>{
 const app=await fs.readFile(new URL('../../src/App.jsx',import.meta.url),'utf8')
 const css=await fs.readFile(new URL('../../src/App.css',import.meta.url),'utf8')
 const start=app.indexOf("{tab === 'words' &&")
 const end=app.indexOf("{tab === 'review' &&",start)
 const wordsTab=app.slice(start,end)
 assert.ok(start>=0 && end>start,'Words tab markup is present')
 assert.match(wordsTab,/className="saved-word-title"/)
 assert.doesNotMatch(wordsTab,/words-filter-bar|words-search-wrap|saga-tab-meta|saved-item-provenance/)
 assert.match(wordsTab,/item\.partOfSpeech/)
 assert.match(wordsTab,/item\.phonetic/)
 assert.match(wordsTab,/item\.cefr/)
 assert.match(wordsTab,/item\.definition/)
 assert.match(wordsTab,/item\.sentence/)
 assert.doesNotMatch(wordsTab,/saved-item-master/)
 assert.doesNotMatch(wordsTab,/YOUR PERSONAL COLLECTION|Small discoveries|COLLECTED/)
 assert.match(css,/\.saved-list \.saved-item\s*\{[\s\S]*?border-bottom:\s*1px solid var\(--border-hairline\);/)
})
test('Review cards show editorial contextual cloze flashcards with audio, shuffle, and FSRS ratings',async()=>{
 const app=await fs.readFile(new URL('../../src/App.jsx',import.meta.url),'utf8')
 const css=await fs.readFile(new URL('../../src/App.css',import.meta.url),'utf8')
 const start=app.indexOf("{tab === 'review' &&")
 const end=app.indexOf("{tab === 'profile' &&",start)
 const reviewTab=app.slice(start,end)
 assert.ok(start>=0 && end>start,'Review tab markup is present')
 assert.doesNotMatch(reviewTab,/A MOMENT TO REMEMBER|Learn a little\. Remember a lot\.|className="review-count"|DO YOU REMEMBER|THE MEANING/)
 assert.doesNotMatch(app,/className="dict-saved-count"/)
 assert.match(reviewTab,/className="cloze-card editorial-flashcard"/)
 assert.match(reviewTab,/className="cloze-face cloze-face--front"/)
 assert.match(reviewTab,/className="cloze-face cloze-face--back"/)
 assert.match(reviewTab,/className="editorial-card-monogram"/)
 assert.doesNotMatch(reviewTab,/Show answer|Tap card to reveal|cloze-rating-row|review-shuffle-btn|Shuffle|Practice ahead|Daily Review|editorial-card-source/)
 assert.match(reviewTab,/className="review-word"/)
 assert.match(reviewTab,/className="review-meaning cloze-answer-def"/)
 assert.match(reviewTab,/review-card-speak/)
 assert.match(reviewTab,/review-progress-bar/)
 assert.match(reviewTab,/className="review-back-link"/)
 assert.match(reviewTab,/Don&apos;t remember/)
 assert.match(reviewTab,/Remember →/)
 const frontFace=reviewTab.slice(reviewTab.indexOf('cloze-face--front'),reviewTab.indexOf('cloze-face--back'))
 assert.match(frontFace,/className="cloze-prompt"/)
 assert.match(frontFace,/className="cloze-blank"/)
 assert.doesNotMatch(frontFace,/className="review-word"|cloze-answer-def/)
 assert.match(css,/\.cloze-face\s*\{[\s\S]*?background:\s*var\(--bg-surface\);[\s\S]*?border-radius:\s*0;/)
 assert.match(css,/\.cloze-card-scene \.cloze-card\[data-revealed="true"\]\s*\{\s*transform:\s*rotateY\(180deg\);/)
})
test('Profile tab renders 5-tier Editorial Reading Ledger, continuous 12w/7d rhythm, and pill/circular preferences',async()=>{
 const app=await fs.readFile(new URL('../../src/App.jsx',import.meta.url),'utf8')
 const { buildActivityHeatmap, computeLongestStreak }=await import('../../src/lib/vocabDb.js')
 const start=app.indexOf("{tab === 'profile' &&")
 const end=app.indexOf('<nav className="bottom-nav"',start)
 const profileTab=app.slice(start,end)
 assert.ok(start>=0 && end>start,'Profile tab markup is present')
 assert.doesNotMatch(profileTab,/className="section-header profile-header"|<h1>Profile/)
 assert.match(profileTab,/className="profile-guest-card"/)
 assert.match(profileTab,/className="profile-google-pill"/)
 assert.match(profileTab,/Continue with Google/)
 assert.match(profileTab,/className="profile-account-bar"/)
 assert.match(profileTab,/handleGoogleSignIn/)
 assert.match(profileTab,/className="profile-signout-pill"/)
 assert.doesNotMatch(profileTab,/profile-flame-icon|type="range"/)
 assert.match(profileTab,/className="profile-ledger-grid"/)
 assert.match(profileTab,/Active streak/)
 assert.match(profileTab,/Articles read/)
 assert.match(profileTab,/Words saved/)
 assert.match(profileTab,/profile-heatmap-12w-grid/)
 assert.match(profileTab,/profile-week-strip/)
 assert.match(profileTab,/Default reading level/)
 assert.match(profileTab,/profile-level-pill/)
 assert.match(profileTab,/Audio playback speed/)
 assert.match(profileTab,/profile-speed-stops/)
 assert.match(profileTab,/Paper tone/)
 assert.match(profileTab,/profile-tone-swatches/)
 assert.doesNotMatch(profileTab,/CEFR reading profile|Neural vocabulary atlas|Reading archive|Data backup|Export JSON|Anki CSV|profile-summary-strip/)
 const now=new Date(2026,10,30,12,0,0).getTime()
 assert.equal(computeLongestStreak(['2026-11-10','2026-11-11','2026-11-12','2026-11-29','2026-11-30']),3)
 const hm=buildActivityHeatmap({
  readingProgress:{ completed:{ s1:{ completedAt:now } }, streakDates:['2026-11-29','2026-11-30'] },
  senses:[{ savedAt:now, fsrs:{ last_review:now } }],
  months:5,
  now,
 })
 assert.equal(hm.monthBlocks.length,5)
 assert.equal(hm.weeks12.length,12)
 assert.equal(hm.currentWeek7.length,7)
 assert.equal(hm.currentStreak,2)
 assert.equal(hm.bestStreak,2)
 const todayCell=hm.weeks12.flat().find(d=>d.isToday)
 assert.ok(todayCell && todayCell.count>=4 && todayCell.level>=3)
})
