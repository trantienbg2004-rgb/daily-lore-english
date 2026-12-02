/**
 * Mathematical Pixel-Level Diagram & White-Background Detector.
 *
 * Inspects actual decoded RGBA pixels (via pure-Node PNG zlib decoder or shared
 * headless Chromium <canvas> decoder for JPEG/WebP/PNG) to reject:
 * - White-background diagrams, schematics, charts, and cutouts
 * - Transparent PNG graphics / icons
 * - Flat-color illustrations / monochrome line drawings
 */
import fs from 'node:fs'
import zlib from 'node:zlib'
import {chromium} from '@playwright/test'

function paeth(a,b,c){
 const p=a+b-c
 const pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c)
 return pa<=pb&&pa<=pc?a:(pb<=pc?b:c)
}

/** Pure-Node decoder for non-interlaced 8-bit PNG buffers -> { width, height, rgba }. */
export function decodePngRgba(buffer){
 const buf=Buffer.isBuffer(buffer)?buffer:Buffer.from(buffer)
 const sig=Buffer.from([137,80,78,71,13,10,26,10])
 if(buf.length<33||!buf.subarray(0,8).equals(sig))return null
 let offset=8,width=0,height=0,bitDepth=0,colorType=0,interlace=0
 const idatChunks=[]
 while(offset+8<=buf.length){
  const len=buf.readUInt32BE(offset)
  const type=buf.toString('ascii',offset+4,offset+8)
  const data=buf.subarray(offset+8,offset+8+len)
  offset+=12+len
  if(type==='IHDR'){
   width=data.readUInt32BE(0);height=data.readUInt32BE(4)
   bitDepth=data[8];colorType=data[9];interlace=data[12]
   if(bitDepth!==8||interlace!==0||![0,2,4,6].includes(colorType))return null
  }else if(type==='IDAT'){
   idatChunks.push(data)
  }else if(type==='IEND'){
   break
  }
 }
 if(!width||!height||!idatChunks.length)return null
 const bpp=colorType===6?4:colorType===2?3:colorType===4?2:1
 const stride=width*bpp
 const raw=zlib.inflateSync(Buffer.concat(idatChunks))
 if(raw.length<(stride+1)*height)return null
 const recon=Buffer.alloc(stride*height)
 for(let y=0;y<height;y++){
  const filter=raw[y*(stride+1)]
  const rowIn=y*(stride+1)+1
  const rowOut=y*stride
  for(let x=0;x<stride;x++){
   const val=raw[rowIn+x]
   const a=x>=bpp?recon[rowOut+x-bpp]:0
   const b=y>0?recon[rowOut-stride+x]:0
   const c=(y>0&&x>=bpp)?recon[rowOut-stride+x-bpp]:0
   let out=val
   if(filter===1)out=(val+a)&0xff
   else if(filter===2)out=(val+b)&0xff
   else if(filter===3)out=(val+((a+b)>>1))&0xff
   else if(filter===4)out=(val+paeth(a,b,c))&0xff
   recon[rowOut+x]=out
  }
 }
 const rgba=new Uint8Array(width*height*4)
 for(let i=0,p=0;i<width*height;i++,p+=bpp){
  const o=i*4
  if(colorType===6){rgba[o]=recon[p];rgba[o+1]=recon[p+1];rgba[o+2]=recon[p+2];rgba[o+3]=recon[p+3]}
  else if(colorType===2){rgba[o]=recon[p];rgba[o+1]=recon[p+1];rgba[o+2]=recon[p+2];rgba[o+3]=255}
  else if(colorType===4){rgba[o]=recon[p];rgba[o+1]=recon[p];rgba[o+2]=recon[p];rgba[o+3]=recon[p+1]}
  else{rgba[o]=recon[p];rgba[o+1]=recon[p];rgba[o+2]=recon[p];rgba[o+3]=255}
 }
 return {width,height,rgba}
}

/**
 * Mathematical pixel analysis on an RGBA buffer:
 * Computes white/transparent border ratio, white total ratio, dominant bucket ratio,
 * and Shannon color entropy across 4-bit quantized RGB buckets.
 */
export function analyzeRgbaPixels(rgba,width,height){
 if(!rgba||width<=0||height<=0)return {ok:false,reason:'pixel:empty-image'}
 const total=width*height
 const borderBandX=Math.max(1,Math.floor(width*0.06))
 const borderBandY=Math.max(1,Math.floor(height*0.06))
 let borderCount=0,whiteBorderCount=0,whiteTotalCount=0,transparentCount=0
 const buckets=new Map()

 for(let y=0;y<height;y++){
  const isBorderY=y<borderBandY||y>=height-borderBandY
  for(let x=0;x<width;x++){
   const i=(y*width+x)*4
   const r=rgba[i],g=rgba[i+1],b=rgba[i+2],a=rgba[i+3]
   const isTransparent=a<32
   const isWhite=isTransparent||(r>=240&&g>=240&&b>=240)
   if(isTransparent)transparentCount++
   if(isWhite)whiteTotalCount++
   if(isBorderY||x<borderBandX||x>=width-borderBandX){
    borderCount++
    if(isWhite)whiteBorderCount++
   }
   const key=((r>>4)<<8)|((g>>4)<<4)|(b>>4)
   buckets.set(key,(buckets.get(key)||0)+1)
  }
 }

 const whiteBorderRatio=borderCount?whiteBorderCount/borderCount:0
 const whiteTotalRatio=whiteTotalCount/total
 const transparentRatio=transparentCount/total
 let maxBucket=0
 let entropy=0
 for(const count of buckets.values()){
  if(count>maxBucket)maxBucket=count
  const p=count/total
  entropy-=p*Math.log2(p)
 }
 const dominantColorRatio=maxBucket/total

 let reason='ok'
 let ok=true
 if(transparentRatio>=0.12){
  ok=false;reason=`pixel:transparent-graphic(${transparentRatio.toFixed(2)})`
 }else if(whiteBorderRatio>=0.72&&whiteTotalRatio>=0.42){
  ok=false;reason=`pixel:white-bg-diagram(border=${whiteBorderRatio.toFixed(2)},total=${whiteTotalRatio.toFixed(2)})`
 }else if(dominantColorRatio>=0.58&&entropy<2.8){
  ok=false;reason=`pixel:flat-illustration(dom=${dominantColorRatio.toFixed(2)},ent=${entropy.toFixed(2)})`
 }else if(entropy<2.0){
  ok=false;reason=`pixel:low-entropy-graphic(ent=${entropy.toFixed(2)})`
 }

 return {
  ok,
  reason,
  metrics:{
   whiteBorderRatio:Number(whiteBorderRatio.toFixed(3)),
   whiteTotalRatio:Number(whiteTotalRatio.toFixed(3)),
   transparentRatio:Number(transparentRatio.toFixed(3)),
   dominantColorRatio:Number(dominantColorRatio.toFixed(3)),
   colorEntropy:Number(entropy.toFixed(3)),
  },
 }
}

function resolveChromeExec(){
 const p=chromium.executablePath()
 if(p&&fs.existsSync(p))return p
 for(const c of ['/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell','/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome']){
  if(fs.existsSync(c))return c
 }
 return undefined
}

/** Shared headless Chromium <canvas> decoder for JPEG/WebP/PNG buffers (max 128x128 sample). */
export async function createBrowserPixelDecoder(){
 const executablePath=resolveChromeExec()
 const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})})
 const page=await browser.newPage()
 await page.setContent('<!doctype html><canvas id="c"></canvas>')
 return {
  async decode(buffer,mime='image/jpeg'){
   const dataUrl=`data:${mime};base64,${Buffer.from(buffer).toString('base64')}`
   const res=await page.evaluate(async url=>{
    const img=new Image()
    img.src=url
    await img.decode()
    const maxDim=128
    const scale=Math.min(1,maxDim/Math.max(img.naturalWidth,img.naturalHeight))
    const w=Math.max(1,Math.round(img.naturalWidth*scale))
    const h=Math.max(1,Math.round(img.naturalHeight*scale))
    const c=document.getElementById('c')
    c.width=w;c.height=h
    const ctx=c.getContext('2d',{willReadFrequently:true})
    ctx.clearRect(0,0,w,h)
    ctx.drawImage(img,0,0,w,h)
    return {width:w,height:h,rgba:Array.from(ctx.getImageData(0,0,w,h).data)}
   },dataUrl)
   return {width:res.width,height:res.height,rgba:new Uint8Array(res.rgba)}
  },
  async close(){await browser.close()},
 }
}

export async function inspectImageUrlPixels(url,{fetchImpl=fetch,browserDecoder=null,timeoutMs=8000}={}){
 if(!url||typeof fetchImpl!=='function')return {ok:false,reason:'pixel:missing-url'}
 try{
  const res=await fetchImpl(url,{signal:AbortSignal.timeout(timeoutMs)})
  if(!res?.ok)return {ok:false,reason:`pixel:http-${res?.status||0}`}
  const mime=String(res.headers?.get?.('content-type')||'').split(';')[0].trim().toLowerCase()||'image/jpeg'
  if(mime.includes('svg'))return {ok:false,reason:'pixel:svg-disallowed'}
  const buf=Buffer.from(await res.arrayBuffer())
  if(!buf.byteLength)return {ok:false,reason:'pixel:empty-buffer'}
  const png=mime==='image/png'?decodePngRgba(buf):null
  if(png)return analyzeRgbaPixels(png.rgba,png.width,png.height)
  if(browserDecoder){
   const decoded=await browserDecoder.decode(buf,mime)
   return analyzeRgbaPixels(decoded.rgba,decoded.width,decoded.height)
  }
  return {ok:true,reason:'pixel:skipped-no-decoder'}
 }catch(err){
  return {ok:false,reason:`pixel:error:${err?.message||'unknown'}`}
 }
}
