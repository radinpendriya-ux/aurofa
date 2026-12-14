import products from './_syafaa.js';
export const scopes = {files:'https://www.googleapis.com/auth/drive.file',profile:'https://www.googleapis.com/auth/business.manage'};
const drive='https://www.googleapis.com/drive/v3/files';
const sheets='https://sheets.googleapis.com/v4/spreadsheets';
function check(ok,status=400){
    if(!ok)throw Object.assign(Error(status===403?'Connect the required Google service first.':'Check the selected Google account and resource.'),{status});
}
export async function business(user,body,google){
    const {op,id,account,location}=body;
    const has=s=>user.scopes?.includes(s)===true;
    if(op==='status')return {uid:user.id,email:user.email,files:has(scopes.files),profile:has(scopes.profile)};
    check(body.uid===user.id,409);
    const get=(url,query)=>google(user,url,{query});
    const post=(url,body)=>google(user,url,{method:'POST',body});
    if(['create','files','catalog','document','read'].includes(op)){
        check(has(scopes.files),403);
        if(op==='create'){
            const rows=[['SKU','Produk','Ukuran','Harga IDR','Stok'],...products];
            const result=await post(sheets,{properties:{title:'Syafaa Kurma · Katalog'},sheets:[{
                properties:{title:'Katalog',gridProperties:{frozenRowCount:1}},
                data:[{rowData:rows.map(row=>({values:row.map(stringValue=>({userEnteredValue:{stringValue}}))}))}]
            }]});
            return {id:result.spreadsheetId};
        }
        if(op==='document')return post(drive,{name:'Syafaa Kurma · Panduan layanan',mimeType:'application/vnd.google-apps.document'});
        if(op==='files')return get(drive,{q:"trashed=false and (mimeType='application/vnd.google-apps.spreadsheet' or mimeType='application/vnd.google-apps.document')",fields:'files(id,name,mimeType)',orderBy:'modifiedTime desc',pageSize:100});
        check(typeof id==='string'&&/^[\w-]{5,180}$/.test(id));
        if(op==='catalog'){
            const result=await get(sheets+'/'+id+'/values/Katalog!A1:E501',{valueRenderOption:'UNFORMATTED_VALUE'});
            const [header,...rows]=result.values||[];
            check(header?.join('|')==='SKU|Produk|Ukuran|Harga IDR|Stok');
            return {rows:rows.map(([sku,name,size,price,stock])=>[sku,name,size,...[price,stock].map(n=>Number.isSafeInteger(n)&&n>=0?n:null)])};
        }
        const text=await google(user,drive+'/'+id+'/export',{query:{mimeType:'text/plain'},plain:true});
        return {text:text.slice(0,50000),truncated:text.length>50000};
    }
    check(has(scopes.profile),403);
    if(op==='accounts')return get('https://mybusinessaccountmanagement.googleapis.com/v1/accounts',{pageSize:20});
    check(typeof account==='string'&&/^accounts\/\d+$/.test(account));
    if(op==='locations')return get('https://mybusinessbusinessinformation.googleapis.com/v1/'+account+'/locations',{readMask:'name,title,storefrontAddress',pageSize:100});
    check(typeof location==='string'&&/^locations\/\d+$/.test(location));
    const url='https://mybusiness.googleapis.com/v4/'+account+'/'+location+'/reviews';
    if(op==='reviews')return get(url,{pageSize:50,orderBy:'updateTime desc'});
    check(op==='reply'&&body.confirm===true&&typeof id==='string'&&/^[\w-]{1,250}$/.test(id));
    check(typeof body.text==='string'&&body.text.trim()&&body.text.length<=500);
    const review=await get(url+'/'+id);
    check(!review.reviewReply&&review.updateTime===body.updated&&!!body.updated,409);
    return google(user,url+'/'+id+'/reply',{method:'PUT',body:{comment:body.text.trim()}});
}
