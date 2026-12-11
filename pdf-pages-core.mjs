/*
 * PDF EDITOR – page manifest and lossless PDF page assembly.
 * Inspired by the page models of Stirling-PDF, BentoPDF and PDF Arranger;
 * the editor operates on references, never rasterizes original pages.
 */
export function parsePageRange(input,total){
  if(!Number.isSafeInteger(total)||total<0)throw Error('Tổng số trang không hợp lệ.');
  const selected=new Set();
  const text=String(input||'').trim();
  if(!text)return [];
  for(const part of text.split(/[,;]+/)){
    const value=part.trim();
    const match=/^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(value);
    if(!match)throw Error('Khoảng trang không hợp lệ: '+value+'. Ví dụ: 1-5, 8, 12-10.');
    const a=Number(match[1]),b=match[2]?Number(match[2]):a;
    if(a<1||b<1||a>total||b>total)throw Error('Trang phải nằm trong khoảng 1–'+total+'.');
    for(let i=a,step=a<=b?1:-1;step>0?i<=b:i>=b;i+=step)selected.add(i-1);
  }
  return [...selected].sort((a,b)=>a-b);
}
export function movePageIds(items,ids,target){
 const moving=new Set(ids);
 const movingItems=items.filter(p=>moving.has(p.id));
 if(!movingItems.length)return items.slice();
 const left=items.filter(p=>!moving.has(p.id));
 const targetIndex=left.findIndex(p=>p.id===target);
 if(target===null||target===undefined)return [...left,...movingItems];
 if(targetIndex<0)return items.slice();
 left.splice(targetIndex,0,...movingItems);
 return left;
}
export function cloneManifest(items){
 return items.map(p=>({...p}));
}
export function rotateDegrees(degrees){
 const angle=((Number(degrees)||0)%360+360)%360;
 if(!Number.isInteger(angle)||angle%90!==0)throw Error('Chỉ hỗ trợ xoay 90°, 180° hoặc 270°.');
 return angle;
}
export function containsSignature(bytes,doc,PDFLib){
 const {PDFDict,PDFName,PDFArray,PDFNull}=PDFLib;
 for(const [,obj] of doc.context.enumerateIndirectObjects()){
  if(!(obj instanceof PDFDict))continue;
  const type=obj.get(PDFName.of('Type'));
  const field=obj.get(PDFName.of('FT'));
  if(type?.toString()==='/Sig'||obj.get(PDFName.of('ByteRange')) instanceof PDFArray||
     (field?.toString()==='/Sig'&&obj.get(PDFName.of('V'))&&obj.get(PDFName.of('V'))!==PDFNull))return true;
 }
 const data=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
 // Plain ByteRange also catches signed-but-malformed dictionaries. False
 // positives are a conservative read-only outcome, never a broken signature.
 const decoder=new TextDecoder('latin1');
 for(let i=0;i<data.byteLength;i+=1024*1024){
  const end=Math.min(data.byteLength,i+1024*1024);
  if(decoder.decode(data.subarray(Math.max(0,i-40),end)).includes('/ByteRange'))return true;
 }
 return false;
}
export function splitAtIndices(items,cuts){
 const parts=[],marks=new Set(cuts),current=[];
 for(let i=0;i<items.length;i++){
  if(i>0&&marks.has(i)){if(current.length)parts.push(current.slice());current.length=0}
  current.push(items[i]);
 }
 if(current.length)parts.push(current.slice());
 return parts;
}
function safeSize(source){return source?.pageCount||0}
export function validateManifest(items,sources){
 if(!items.length)throw Error('Cần giữ lại ít nhất một trang.');
 for(const item of items){
  if(item.kind==='blank')continue;
  const src=sources[item.source];
  if(!src || !Number.isInteger(item.index)||item.index<0||item.index>=safeSize(src))
   throw Error('Tham chiếu trang không hợp lệ: '+item.id);
 }
 return true;
}
export const MAX_MANAGED_PAGES=2000;
export const MAX_SOURCE_FILES=128;
export const MAX_SPLIT_PARTS=256;
export const LIGHT_PREVIEW_BYTES=24*1024*1024;

export function pageWorkspaceBudget(deviceMemory,touchFirst){
 return (deviceMemory>0&&deviceMemory<=2?48:touchFirst?64:96)*1024*1024;
}

export function sourceBytes(source){
 return source.file?source.file.arrayBuffer().then(buffer=>new Uint8Array(buffer)):source.bytes;
}

const outputLimitError=()=>Error('Kết quả vượt giới hạn bộ nhớ. Hãy xuất từng nhóm trang nhỏ hơn.');

export async function assemblePages(items,sources,PDFLib,maxBytes=Infinity){
 if(!PDFLib?.PDFDocument)throw Error('Thư viện PDF chưa sẵn sàng.');
 validateManifest(items,sources);
 const groups=new Map();
 for(let position=0;position<items.length;position++){
  const page=items[position];
  if(page.kind==='blank')continue;
  if(sources[page.source].locked)
   throw Error('PDF được bảo vệ hoặc có chữ ký số: không thể tổ chức rồi ghi lại tệp này. Hãy tải bản gốc.');
  if(!groups.has(page.source))groups.set(page.source,[]);
  groups.get(page.source).push({page,position});
 }
 const merged=await PDFLib.PDFDocument.create();
 const outputPages=new Array(items.length);
 // A single object copier per source shares fonts/images across copied pages.
 // Parse each source only while it is being copied, including interleaved pages.
 for(const [sourceIndex,entries] of groups){
  const bytes=await sourceBytes(sources[sourceIndex]);
  const doc=await PDFLib.PDFDocument.load(bytes,{updateMetadata:false});
  if(containsSignature(bytes,doc,PDFLib))throw Error('PDF có chữ ký số: không được thay đổi thứ tự trang.');
  const copies=await merged.copyPages(doc,entries.map(({page})=>page.index));
  for(let i=0;i<entries.length;i++){
   const {page,position}=entries[i],copy=copies[i];
   const original=doc.getPage(page.index).getMediaBox(),box=copy.getMediaBox();
   if(Math.abs(original.width-box.width)>.1||Math.abs(original.height-box.height)>.1)
    throw Error('Khổ trang bị thay đổi trong quá trình xuất.');
   const rotation=rotateDegrees(copy.getRotation().angle+(page.rotation||0));
   if(rotation!==copy.getRotation().angle)copy.setRotation(PDFLib.degrees(rotation));
   outputPages[position]=copy;
  }
 }
 for(let position=0;position<items.length;position++){
  const page=items[position];
  if(page.kind==='blank')merged.addPage(page.size||[595.28,841.89]);
  else merged.addPage(outputPages[position]);
 }
 if(merged.getPageCount()!==items.length)throw Error('Số trang đầu ra không chính xác; đã chặn xuất.');
 // Catch document streams that already exceed the budget before serializing.
 // Recheck the actual output, including PDF object headers and cross references.
 let streamBytes=0;
 for(const [,obj] of merged.context.enumerateIndirectObjects()){
  if(obj instanceof PDFLib.PDFRawStream)streamBytes+=obj.getContentsSize();
  if(streamBytes>maxBytes)throw outputLimitError();
 }
 const bytes=await merged.save({useObjectStreams:true});
 if(bytes.byteLength>maxBytes)throw outputLimitError();
 return bytes;
}
