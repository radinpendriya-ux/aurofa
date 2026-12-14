const $=id=>document.getElementById(id);
const main=document.querySelector('main');
let uid,files=[],content;
function node(tag,text){
    const element=document.createElement(tag);
    element.textContent=text;
    return element;
}
async function api(op,extra={}){
    const response=await fetch('/api/work?a=business',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({uid,op,...extra})});
    const data=await response.json();
    if(!response.ok) throw Error(response.status===401?'Masuk dengan akun Google melalui tautan layanan di atas.':response.status===403?'Periksa izin Google dan persetujuan API untuk layanan ini.':response.status===409?'Akun atau ulasan berubah. Muat ulang halaman.':'Permintaan gagal. Periksa koneksi dan format berkas sebelum mencoba lagi.');
    return data;
}
async function run(fn){
    if(main.inert)return;
    main.inert=true;
    $('status').textContent='Memuat…';
    try{$('status').textContent=await fn()||'Selesai.';}
    catch(e){$('status').textContent=e.message;$('status').scrollIntoView({block:'nearest'});}
    finally{main.inert=false;}
}
function select(id,items){
    $(id).replaceChildren(new Option('Pilih…',''),...items.map(([value,label])=>new Option(label,value)));
}
function selected(){
    const file=files.find(x=>x.id===$('files').value);
    $('open').hidden=!file;
    if(file)$('open').href='https://drive.google.com/open?id='+encodeURIComponent(file.id);
    $('results').hidden=true;
    $('rows').replaceChildren();
    content=null;
    $('search').value='';
}
async function library(id){
    files=(await api('files')).files||[];
    select('files',files.map(f=>[f.id,f.name]));
    $('files').value=id||'';
    selected();
}
function render(){
    const term=$('search').value.trim().toLowerCase();
    const matches=text=>text.toLowerCase().includes(term);
    const box=$('rows');
    box.replaceChildren();
    if(content.rows){
        const table=node('table','');
        const head=table.insertRow();
        for(const title of ['SKU','Produk','Ukuran','Harga','Stok'])head.append(node('th',title));
        for(const values of content.rows.filter(r=>matches(r.join(' ')))){
            const tr=table.insertRow();
            values.forEach((v,i)=>tr.insertCell().textContent=v==null?'—':i===3?'Rp'+v.toLocaleString('id-ID'):v);
        }
        box.append(table);
    }else box.append(node('pre',content.text.split('\n').filter(matches).join('\n')||'Belum ada teks yang sesuai.'));
}
const locationData=()=>({account:$('accounts').value,location:$('locations').value});
async function reviews(){
    const ids=locationData();
    if(!ids.location)return 'Pilih lokasi terlebih dahulu.';
    const name=$('locations').selectedOptions[0].text;
    const box=$('reviews');
    box.replaceChildren();
    const result=await api('reviews',ids);
    box.append(node('h3',name+' · '+(result.averageRating??'—')+' / 5 · '+(result.totalReviewCount||0)+' ulasan'));
    for(const review of result.reviews||[]){
        const card=node('article','');
        const author=review.reviewer?.displayName||'Anonim';
        card.append(node('strong',author+' · '+review.starRating),node('p',review.comment||''));
        if(review.reviewReply)card.append(node('p','Balasan · '+review.reviewReply.comment));
        else{
            const draft=node('textarea','');
            draft.maxLength=500;draft.placeholder='Balasan publik';
            draft.setAttribute('aria-label','Balasan untuk '+author);
            const send=node('button','Tinjau balasan');
            send.onclick=()=>run(async()=>{
                const text=draft.value.trim();
                if(!text||!confirm('Publikasikan sebagai '+name+' untuk '+author+'?\n\n'+text))return 'Belum dikirim.';
                send.disabled=true;
                await api('reply',{...ids,id:review.reviewId,updated:review.updateTime,text,confirm:true});
                await reviews();
                return 'Balasan dipublikasikan.';
            });
            card.append(draft,send);
        }
        box.append(card);
    }
}
async function action(op){
    if(op==='create'||op==='document'){
        if(!confirm('Buat berkas baru di Drive '+$('account').textContent+'?'))return 'Dibatalkan.';
        const {id}=await api(op);
        await library(id);
        return 'Berkas dibuat. Pilih Edit di Google untuk melengkapinya.';
    }
    if(op==='files')return library();
    if(op==='read'){
        const file=files.find(f=>f.id===$('files').value);
        if(!file)return 'Pilih berkas terlebih dahulu.';
        content=await api(file.mimeType.endsWith('spreadsheet')?'catalog':'read',{id:file.id});
        $('results').hidden=false;render();
        return content.truncated?'Menampilkan 50.000 karakter pertama.':'Data dimuat dari Google.';
    }
    if(op==='accounts'){
        $('reviews').replaceChildren();select('locations',[]);
        const r=await api(op);
        select('accounts',(r.accounts||[]).map(x=>[x.name,x.accountName]));
    }
    if(op==='reviews')return reviews();
}
$('files').onchange=selected;
$('search').oninput=render;
$('accounts').onchange=()=>run(async()=>{
    $('reviews').replaceChildren();select('locations',[]);
    if(!$('accounts').value)return;
    const r=await api('locations',locationData());
    select('locations',(r.locations||[]).map(x=>[x.name,[x.title,...(x.storefrontAddress?.addressLines||[])].join(' · ')]));
});
$('locations').onchange=()=>$('reviews').replaceChildren();
for(const button of document.querySelectorAll('[data-op]'))button.onclick=()=>run(()=>action(button.dataset.op));
run(async()=>{
    const status=await api('status');
    uid=status.uid;$('account').textContent=status.email;
    $('library').hidden=!status.files;$('connect').hidden=status.files;
    $('manage').hidden=!status.profile;$('profile').hidden=status.profile;
    if(status.files)await library();
    return 'Akun Google terhubung. Periksa alamat email sebelum memilih bisnis.';
});
