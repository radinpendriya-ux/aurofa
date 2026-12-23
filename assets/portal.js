import {services,plans} from './catalog.js?v=4';
const admin=location.pathname.replace(/\/$/,'')==='/admin';
const root=document.querySelector('#panel'), alertBox=document.querySelector('#message');
const money=n=>'Rp'+n.toLocaleString('id-ID');
const date=t=>new Date(t).toLocaleDateString('id-ID',{dateStyle:'long',timeZone:'Asia/Jakarta'});
const productName=p=>(services[p]||plans[p])[0];
let offset=0,busy=false,payMode=null;
function add(parent,tag,text,cls){
    const el=document.createElement(tag);
    if(text!=null) el.textContent=text;
    if(cls) el.className=cls;
    parent.append(el);
    return el;
}
function link(parent,text,url){add(parent,'a',text).href=url}
function button(parent,text,run){
    const btn=add(parent,'button',text);
    btn.type='button';
    btn.onclick=run;
}
async function api(body){
    const res=await fetch('/api/'+(admin?'aurora':'work')+'?a=orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if([401,403].includes(res.status)&&body.op==='list'){
        root.replaceChildren();
        add(root,'h2',admin?'Akses khusus pemilik':'Masuk untuk melihat pesanan');
        link(root,admin?'Masuk dengan Facebook untuk Bisnis':'Masuk dengan Google',admin?'/app':'/login');
        if(!admin){
            link(root,'Daftar','/signup');
            const choice=new URLSearchParams(location.search).get('produk');
            if(Object.hasOwn(services,choice)||Object.hasOwn(plans,choice))sessionStorage.setItem('product',choice);
        }
        return;
    }
    const data=await res.json();
    if(!res.ok) throw Error(data.error||'Coba lagi.');
    return data;
}
async function run(action){
    if(busy)return;
    busy=true;
    alertBox.textContent='Memproses…';
    try{
        if(action){
            await api(action);
            if(action.op==='new')offset=0;
        }
        const data=await api({op:'list',offset});
        if(data) render(data);
        alertBox.textContent=action?'Perubahan disimpan.':'';
    }catch(e){alertBox.textContent=e.message}
    finally{busy=false;alertBox.scrollIntoView({block:'nearest'})}
}
function input(parent,title,max=1200){
    const el=add(add(parent,'label',title),'textarea');
    el.required=true;el.maxLength=max;el.rows=3;
    return el;
}
function submit(form,text,body){
    add(form,'button',text,'cta').type='submit';
    form.onsubmit=e=>{e.preventDefault();run(body())};
}
function orderForm(){
    const box=add(root,'details');
    const requested=new URLSearchParams(location.search).get('produk')||sessionStorage.getItem('product');
    sessionStorage.removeItem('product');
    box.open=!!requested;
    add(box,'summary','Ajukan proyek atau daftar minat');
    const form=add(box,'form');
    const select=add(add(form,'label','Layanan atau produk'),'select');
    for(const [key,[title,amount]] of Object.entries({...services,...plans})){
        select.add(new Option(title+' · '+(services[key]?(services[key][2]?'':'mulai ')+money(amount):'daftar minat'),key,false,key===requested));
    }
    const brief=input(form,'Jelaskan kebutuhan dan waktu yang Anda inginkan');
    const draft='orderDraft:'+select.value;
    brief.value=sessionStorage.getItem(draft)||'';
    sessionStorage.removeItem(draft);
    add(form,'p','Jangan sertakan sandi atau data pribadi pihak lain. Layanan berharga tetap (sesi daring, landing page, publikasi Google Play) langsung mendapat tagihan dan dapat dibayar di portal; jadwalnya kami konfirmasi lewat email. Proyek aplikasi, website, otomasi dan AI Agent gratis diajukan: kami kirim penawaran tertulis dulu, lalu tagihan terbit setelah Anda menyetujuinya.');
    link(form,'Ketentuan layanan','/terms');
    link(form,'Privasi','/privacy');
    submit(form,'Kirim pengajuan',()=>({op:'new',product:select.value,brief:brief.value}));
}
function receipt(row){
    const area=document.querySelector('#invoice');
    area.replaceChildren();
    add(area,'h1','Tagihan jasa');
    add(area,'p','PT Aurora Teknologi Nusantara · admin@aurofa.com');
    add(area,'p','INV-'+row.id+' · '+date(row.invoiceAt));
    add(area,'p','Pelanggan '+row.email);
    add(area,'h2',productName(row.product));
    add(area,'p',row.scope);
    add(area,'h2','Total '+money(row.amount));
    add(area,'p',row.paidAt?'Lunas '+date(row.paidAt)+' melalui Midtrans · '+row.paidRef:'Belum dibayar. Bayar melalui tombol Bayar di portal Aurora (Midtrans). Tagihan ini bukan bukti pembayaran.');
    window.print();
}
function detail(parent,row){
    const box=add(parent,'details');
    const change=(op,extra={})=>({op,id:row.id,version:row.version,...extra});
    add(box,'summary',productName(row.product)+' · '+(row.paidAt&&row.state==='Disepakati'?'Lunas':row.state)+' · '+date(row.created));
    add(box,'small',row.id+' · '+row.email);
    add(box,'p',row.brief);
    if(row.amount){
        add(box,'h3',money(row.amount));
        add(box,'p',row.scope);
    }
    for(const h of row.history)add(box,'p',date(h.time)+' · '+h.by+' · '+h.state+' '+h.note,'sub');
    if(admin){
        link(box,'Hubungi pelanggan','mailto:'+encodeURIComponent(row.email)+'?subject='+encodeURIComponent('Aurora '+row.id));
        if(row.state==='Diajukan'){
            const form=add(box,'form');
            const n=add(add(form,'label','Harga final dalam rupiah'),'input');
            n.type='number';n.min=n.value=services[row.product][1];n.required=true;n.readOnly=!!services[row.product][2];
            const scope=input(form,'Hasil pekerjaan, jadwal dan ketentuan');
            submit(form,'Terbitkan penawaran',()=>change('quote',{amount:Number(n.value),scope:scope.value}));
        }
        if(['Disepakati','Dikerjakan'].includes(row.state)){
            const form=add(box,'form'),note=input(form,'Perkembangan proyek',500);
            const done=add(add(form,'label','Tandai selesai '),'input');done.type='checkbox';
            submit(form,'Perbarui proyek',()=>change('progress',{note:note.value,done:done.checked}));
        }
    }else if(row.state==='Penawaran'){
        button(box,'Setujui penawaran',()=>{if(confirm('Setujui biaya '+money(row.amount)+' dan lingkup pekerjaan di atas? Tidak ada pemotongan otomatis.'))run(change('accept'))});
    }
    if(row.invoiceAt){
        if(row.paidAt)add(box,'p','Lunas '+date(row.paidAt)+' melalui Midtrans.');
        else if(admin)add(box,'p','Belum dibayar.');
        else if(['Disepakati','Dikerjakan'].includes(row.state)&&payMode){
            add(box,'p','Bayar melalui halaman aman Midtrans: virtual account bank atau GoPay; metode yang tersedia tampil di sana.'+(payMode==='sandbox'?' Mode uji (sandbox): tidak ada uang sungguhan yang ditarik.':''));
            button(box,'Bayar '+money(row.amount),async()=>{
                alertBox.textContent='Membuka Midtrans…';
                try{const {url}=await api({op:'pay',id:row.id});location.assign(url)}
                catch(e){alertBox.textContent=e.message}
            });
            if(row.payment)button(box,'Periksa status pembayaran',()=>run({op:'check',id:row.id}));
        }
        button(box,row.paidAt?'Cetak / simpan kuitansi PDF':'Cetak / simpan tagihan PDF',()=>receipt(row));
    }
    if(['Diajukan','Penawaran','Minat'].includes(row.state)||(!admin&&row.state==='Disepakati'&&!row.paidAt&&!!services[row.product]?.[2]))button(box,'Batalkan',()=>{if(confirm('Batalkan permintaan ini?'))run(change('cancel'))});
}
function render({rows,email,more,payMode:mode}){
    payMode=mode;
    root.replaceChildren();
    const userMenu=document.querySelector('.user');
    userMenu.replaceChildren();
    if(!admin){
        link(userMenu,'Aurora Work','/work');
        add(root,'p',email);
        button(userMenu,'Keluar',async()=>{
            const res=await fetch('/api/work?a=logout',{method:'POST'});
            if(res.ok) location.replace('/login');
            else alertBox.textContent='Gagal keluar. Coba kembali.';
        });
        orderForm();
    }else{
        link(userMenu,'Inbox','/app');
        add(root,'p',new Set(rows.map(r=>r.uid)).size+' pelanggan di halaman ini · Nilai disepakati '+money(rows.reduce((sum,r)=>sum+(r.invoiceAt?r.amount:0),0))+' · Midtrans '+(mode||'belum aktif'));
        link(root,'Statistik situs','/traffic');link(root,'Uji Midtrans','/sandbox');
    }
    add(root,'h2',admin?'Permintaan pelanggan':'Pesanan dan proyek');
    const filter=add(root,'input');filter.type='search';filter.placeholder='Cari layanan, status, nomor atau email';filter.setAttribute('aria-label','Cari di halaman ini');
    const items=add(root,'div','', 'records');
    rows.forEach(row=>detail(items,row));
    filter.oninput=()=>[...items.children].forEach(el=>el.hidden=!el.textContent.toLowerCase().includes(filter.value.toLowerCase()));
    if(!rows.length)add(root,'p','Belum ada pengajuan. Pesanan, penawaran dan perkembangan proyek akan tampil di sini.');
    if(offset)button(root,'Sebelumnya',()=>{offset-=25;run()});
    if(more)button(root,'Berikutnya',()=>{offset+=25;run()});
    if(!admin){
        add(root,'h2','Langganan dan integrasi');
        add(root,'p','Paket bulanan masih dalam tahap penjajakan. Tidak ada tagihan berulang.');
        for(const [label,url] of [['Produk','/produk-aurora'],['Aurora Work','/work'],['Google Business','/business'],['Media sosial','/app'],['WhatsApp','/whatsapp']])link(root,label,url);
    }
}
window.addEventListener("pageshow",e=>{if(e.persisted)run()});
window.addEventListener("pagehide",()=>{root.replaceChildren();document.querySelector("#invoice").replaceChildren()});
// Back from Midtrans (?order_id=<order>-<attempt>): ask the server, which asks Midtrans, before showing the status.
const back=/^([a-f0-9-]{36})-\d{1,2}$/.exec(new URLSearchParams(location.search).get('order_id')||'');
if(back&&!admin){history.replaceState(null,'','/portal');run({op:'check',id:back[1]})}else run();
